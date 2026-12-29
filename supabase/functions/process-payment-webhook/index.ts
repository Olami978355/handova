import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { logDealAction, notifyDealParties, sendEmail, corsHeaders } from '../_shared/utils.ts';

async function verifySignature(rawBody: string, signature: string | null, secret: string): Promise<boolean> {
  if (!signature) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  );

  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  const computedHex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return computedHex === signature;
}

const jsonResponse = (payload: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(payload), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  });

async function handleRefundEvent(body: any, supabase: ReturnType<typeof createAdminClient>) {
  const reference = body.data?.transaction_reference ?? body.data?.transaction?.reference;
  if (!reference) {
    return jsonResponse({ message: 'Refund event without a transaction reference ignored' });
  }

  // Installment refunds require manual reconciliation because the original
  // payment was split between the property recipient and Handova.
  const { data: installmentPayment, error: installmentLookupError } = await supabase
    .from('deal_installment_payments')
    .select('id, installment_id, amount, status, provider_reference, metadata')
    .eq('provider_reference', reference)
    .maybeSingle();

  if (installmentLookupError) throw installmentLookupError;

  if (installmentPayment) {
    if (body.event === 'refund.processed') {
      const { error: attentionError } = await supabase
        .from('deal_installment_payments')
        .update({
          metadata: {
            ...(installmentPayment.metadata ?? {}),
            refund_reconciliation: 'paystack_processed_manual_review_required',
            refund_event: body.event,
            refund_event_received_at: new Date().toISOString(),
            refund_event_data: body.data ?? {},
          },
        })
        .eq('id', installmentPayment.id)
        .eq('provider_reference', reference)
        .eq('status', 'successful');

      if (attentionError) throw attentionError;

      return jsonResponse({
        success: true,
        refund: 'installment',
        reconciliation_required: true,
      });
    }

    if (body.event === 'refund.failed' || body.event === 'refund.needs-attention') {
      const { error: attentionError } = await supabase
        .from('deal_installment_payments')
        .update({
          metadata: {
            ...(installmentPayment.metadata ?? {}),
            refund_reconciliation: 'failed_manual_review_required',
            refund_event: body.event,
            refund_event_received_at: new Date().toISOString(),
            refund_failure_reason: body.data?.reason ?? body.event,
          },
        })
        .eq('id', installmentPayment.id)
        .eq('provider_reference', reference)
        .eq('status', 'successful');

      if (attentionError) throw attentionError;

      return jsonResponse({
        success: true,
        refund: 'installment',
        reconciliation_required: true,
      });
    }

    return jsonResponse({
      message: 'Installment refund event recorded; manual reconciliation remains required',
    });
  }

  const { data: deal } = await supabase
    .from('deals')
    .select('*, properties(*)')
    .eq('paystack_reference', reference)
    .maybeSingle();

  if (!deal) {
    const { data: booking, error: bookingError } = await supabase
      .from('lawyer_review_bookings')
      .select('id, deal_id, requested_by, status')
      .eq('paystack_reference', reference)
      .maybeSingle();

    if (bookingError) throw bookingError;
    if (!booking) {
      return jsonResponse({ message: 'No matching deal or lawyer booking for this refund reference' });
    }

    if (body.event === 'refund.processed') {
      if (booking.status === 'refunded') {
        return jsonResponse({ message: 'Lawyer refund already processed' });
      }

      const { error: updateError } = await supabase
        .from('lawyer_review_bookings')
        .update({ status: 'refunded', updated_at: new Date().toISOString() })
        .eq('id', booking.id)
        .neq('status', 'refunded');

      if (updateError) throw updateError;

      const { error: notificationError } = await supabase.from('notifications').insert({
        user_id: booking.requested_by,
        title: 'Lawyer Review Refund Processed',
        body: 'Paystack has processed your lawyer review fee refund. It may take up to 10 business days to appear in your account.',
        type: 'refund_processed',
        link: '/deals/' + booking.deal_id,
      });

      if (notificationError) throw notificationError;
      return jsonResponse({ success: true, refund: 'lawyer_review' });
    }

    if (body.event === 'refund.failed' || body.event === 'refund.needs-attention') {
      const { error: notificationError } = await supabase.from('notifications').insert({
        user_id: booking.requested_by,
        title: 'Lawyer Review Refund Needs Attention',
        body: 'Paystack could not complete your lawyer review fee refund yet. Handova is checking the issue.',
        type: 'refund_attention',
        link: '/deals/' + booking.deal_id,
      });

      if (notificationError) throw notificationError;
      return jsonResponse({ success: true, refund: 'lawyer_review', attention: true });
    }

    return jsonResponse({ message: 'Lawyer-review refund event noted' });
  }

  const now = new Date().toISOString();

  if (body.event === 'refund.processed') {
    if (deal.refund_status === 'completed') return jsonResponse({ message: 'Already processed' });

    const { data: completedRefund, error: updateError } = await supabase
      .from('deals')
      .update({
        refund_status: 'completed',
        refund_failure_reason: null,
        status: ['cancelled', 'disputed'].includes(deal.status) ? 'refunded' : deal.status,
        updated_at: now,
      })
      .eq('id', deal.id)
      .in('refund_status', ['pending', 'failed'])
      .select('id')
      .maybeSingle();

    if (updateError) throw updateError;
    if (!completedRefund) {
      return jsonResponse({ message: 'Refund is already processed or is not awaiting completion' });
    }

    await logDealAction(supabase, deal.id, 'refund_completed', null as any, {
      paystack_event: body.event,
      transaction_reference: reference,
    });
    await notifyDealParties(
      supabase,
      deal,
      "Refund Processed",
      "The refund for " + (deal.properties?.title ?? "your deal") + " has been processed. It can take up to 10 business days to reach the bank account.",
      `/deals/${deal.id}`,
      "refund_processed"
    );
    return jsonResponse({ success: true });
  }

  if (body.event === 'refund.failed' || body.event === 'refund.needs-attention') {
    if (deal.refund_status === 'failed') return jsonResponse({ message: 'Already processed' });

    const reason =
      body.event === 'refund.needs-attention'
        ? 'Paystack needs the customer bank account details to complete this refund'
        : body.data?.reason || 'Paystack could not process the refund';

    const { data: failedRefund, error: updateError } = await supabase
      .from('deals')
      .update({ refund_status: 'failed', refund_failure_reason: reason, updated_at: now })
      .eq('id', deal.id)
      .eq('refund_status', 'pending')
      .select('id')
      .maybeSingle();

    if (updateError) throw updateError;
    if (!failedRefund) {
      return jsonResponse({ message: 'Refund is no longer pending; failure event ignored' });
    }

    await logDealAction(supabase, deal.id, 'refund_failed', null as any, {
      paystack_event: body.event,
      transaction_reference: reference,
      reason,
    });
    await notifyDealParties(
      supabase,
      deal,
      "Refund Needs Attention",
      "The refund for " + (deal.properties?.title ?? "your deal") + " could not be completed yet. Our team is looking into it.",
      `/deals/${deal.id}`,
      "refund_attention"
    );
    return jsonResponse({ success: true });
  }

  // refund.pending / refund.processing: nothing to change, the request is already recorded.
  return jsonResponse({ message: 'Refund event noted' });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const paystackSecret = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!paystackSecret) throw new Error('PAYSTACK_SECRET_KEY not set');

    const rawBody = await req.text();
    const signature = req.headers.get('x-paystack-signature');

    const validSignature = await verifySignature(rawBody, signature, paystackSecret);
    if (!validSignature) {
      console.error('Invalid Paystack webhook signature - rejecting request');
      return new Response(JSON.stringify({ error: 'Invalid signature' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 401,
      });
    }

    const body = JSON.parse(rawBody);
    const supabase = createAdminClient();

    if (typeof body.event === 'string' && body.event.startsWith('refund.')) {
      return await handleRefundEvent(body, supabase);
    }

    if (body.event !== 'charge.success') {
      return new Response(JSON.stringify({ message: 'Event ignored' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    // Installment payments have their own ledger completion path.
    // They must never enter the full-deal payment completion RPC.
    if (body.data?.metadata?.payment_type === 'deal_installment_payment') {
      const incomingReference = body.data?.reference;
      const metadata = body.data?.metadata ?? {};
      const secretKey = Deno.env.get('PAYSTACK_SECRET_KEY');

      if (!incomingReference || !secretKey) {
        throw new Error('Installment webhook is missing its reference or Paystack secret');
      }

      const verificationResponse = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(incomingReference)}`,
        { headers: { Authorization: `Bearer ${secretKey}` } },
      );

      const verificationResult = await verificationResponse.json();
      const transaction = verificationResult?.data;

      if (
        !verificationResponse.ok ||
        verificationResult?.status !== true ||
        transaction?.status !== 'success'
      ) {
        throw new Error('Paystack could not verify the installment transaction as successful');
      }

      const paymentReference = transaction.reference;
      const transactionMetadata = transaction.metadata ?? {};
      const split = transaction.fees_split ?? {};
      const subaccountCode = transaction.subaccount?.subaccount_code;

      const amountKobo = Number(transaction.amount);
      const transactionId = Number(transaction.id);
      const splitSubaccountKobo = Number(split.subaccount);
      const splitIntegrationKobo = Number(split.integration);
      const splitPaystackKobo = Number(split.paystack);
      const paystackFeeKobo = Number(transaction.fees);

      if (
        paymentReference !== incomingReference ||
        transaction.currency !== 'NGN' ||
        transactionMetadata.payment_type !== 'deal_installment_payment' ||
        transactionMetadata.deal_id !== metadata.deal_id ||
        transactionMetadata.installment_id !== metadata.installment_id ||
        transactionMetadata.installment_payment_id !== metadata.installment_payment_id ||
        Number(transactionMetadata.fee_model_version) !== 2 ||
        !Number.isSafeInteger(amountKobo) ||
        amountKobo <= 0 ||
        !Number.isSafeInteger(transactionId) ||
        transactionId <= 0 ||
        typeof subaccountCode !== 'string' ||
        !subaccountCode.trim() ||
        !Number.isSafeInteger(splitSubaccountKobo) ||
        !Number.isSafeInteger(splitIntegrationKobo) ||
        !Number.isSafeInteger(splitPaystackKobo) ||
        !Number.isSafeInteger(paystackFeeKobo) ||
        splitSubaccountKobo < 0 ||
        splitIntegrationKobo < 0 ||
        splitPaystackKobo < 0 ||
        paystackFeeKobo !== splitPaystackKobo ||
        splitSubaccountKobo + splitIntegrationKobo +
          splitPaystackKobo !== amountKobo
      ) {
        throw new Error('Verified installment transaction metadata or split is invalid');
      }

      const { data: reservedPayment, error: paymentLookupError } = await supabase
        .from('deal_installment_payments')
        .select('id,installment_id,amount_kobo,payout_kobo,handova_charge_kobo,subaccount_code,status')
        .eq('provider_reference', incomingReference)
        .maybeSingle();

      if (paymentLookupError) throw paymentLookupError;

      if (
        !reservedPayment ||
        reservedPayment.id !== transactionMetadata.installment_payment_id ||
        reservedPayment.installment_id !== transactionMetadata.installment_id ||
        Number(reservedPayment.amount_kobo) !== amountKobo ||
        Number(reservedPayment.payout_kobo) !== splitSubaccountKobo ||
        Number(reservedPayment.handova_charge_kobo) !==
          splitIntegrationKobo + splitPaystackKobo ||
        reservedPayment.subaccount_code !== subaccountCode
      ) {
        throw new Error('Installment payment reservation does not match webhook metadata');
      }

      const { data: completion, error: completionError } = await supabase.rpc(
        'handova_complete_deal_installment_payment',
        {
          p_reference: incomingReference,
          p_amount_kobo: amountKobo,
          p_transaction_id: transactionId,
          p_subaccount_code: subaccountCode,
          p_split_subaccount_kobo: splitSubaccountKobo,
          p_split_integration_kobo: splitIntegrationKobo,
          p_split_paystack_kobo: splitPaystackKobo,
          p_paystack_fee_kobo: paystackFeeKobo,
        },
      );

      if (completionError) throw completionError;
      if (!completion?.completed) {
        throw new Error('Atomic installment payment completion did not confirm success');
      }

      if (completion.already_processed) {
        return jsonResponse({
          success: true,
          installment_payment: true,
          already_processed: true,
        });
      }

      const { data: installmentDeal, error: installmentDealError } = await supabase
        .from('deals')
        .select('*,properties(*)')
        .eq('id', transactionMetadata.deal_id)
        .single();

      if (installmentDealError || !installmentDeal) {
        throw installmentDealError || new Error('Installment deal not found after payment completion');
      }

      await logDealAction(
        supabase,
        installmentDeal.id,
        'installment_payment_received',
        null as any,
        {
          paystack_reference: incomingReference,
          paystack_transaction_id: transactionId,
          installment_id: reservedPayment.installment_id,
          installment_payment_id: reservedPayment.id,
          amount_received: amountKobo / 100,
          payment_model: 'paystack_installment_split_v2',
          subaccount_code: subaccountCode,
        },
      );

      await notifyDealParties(
        supabase,
        installmentDeal,
        'Installment Payment Received',
        `An installment payment of ₦${(amountKobo / 100).toLocaleString()} for ${installmentDeal.properties?.title ?? 'your deal'} has been confirmed and split settlement was verified.`,
        `/deals/${installmentDeal.id}`,
        'deal_state_change',
      );

      return jsonResponse({
        success: true,
        installment_payment: true,
        already_processed: false,
        payment_id: reservedPayment.id,
      });
    }

    const dealId = body.data?.metadata?.deal_id;
    const reference = body.data?.reference;

    if (!dealId || !reference) {
      throw new Error(`Missing deal_id or reference in webhook payload (dealId=${dealId}, reference=${reference})`);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const secretKeys = Deno.env.get('SUPABASE_SECRET_KEYS');
    let adminKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (secretKeys) {
      try {
        const parsed = JSON.parse(secretKeys);
        const k = parsed['default'] ?? Object.values(parsed)[0];
        if (k) adminKey = k as string;
      } catch { /* use legacy */ }
    }

    const dealRes = await fetch(
      `${supabaseUrl}/rest/v1/deals?id=eq.${dealId}&select=*,properties(*)`,
      {
        headers: {
          'apikey': adminKey,
          'Authorization': `Bearer ${adminKey}`,
          'Accept': 'application/json',
        },
      }
    );
    const dealArr = await dealRes.json();
    const deal = Array.isArray(dealArr) && dealArr.length > 0 ? dealArr[0] : null;

    if (!deal) {
      throw new Error(`Deal not found: ${dealId} (status: ${dealRes.status})`);
    }

    const { data: tenantProfile } = await supabase
      .from('profiles')
      .select('full_name, email')
      .eq('id', deal.tenant_id)
      .single();

    if (
      deal.paystack_reference === reference &&
      Number(deal.fee_model_version) !== 2
    ) {
      return new Response(JSON.stringify({ message: 'This exact transaction reference was already processed' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (
      deal.status !== 'pending_payment' &&
      !(Number(deal.fee_model_version) === 2 && deal.status === 'payment_received')
    ) {
      return new Response(JSON.stringify({ message: `Deal already processed (current status: ${deal.status})` }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    const verifyResponse = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${paystackSecret}` },
    });
    const verifyData = await verifyResponse.json();

    if (!verifyData.status || verifyData.data?.status !== 'success') {
      throw new Error(`Paystack verification failed for reference ${reference}: ${JSON.stringify(verifyData)}`);
    }

    if (Number(deal.fee_model_version) === 2) {
      const transaction = verifyData.data;
      const metadata = transaction.metadata;
      const split = transaction.fees_split;
      const subaccountCode = transaction.subaccount?.subaccount_code;
      const splitSubaccountKobo = Number(split?.subaccount);
      const splitIntegrationKobo = Number(split?.integration);
      const splitPaystackKobo = Number(split?.paystack);
      const verifiedPaystackFeeKobo = Number(transaction.fees);
      const verifiedAmountKobo = Number(transaction.amount);
      const transactionId = Number(transaction.id);
      const expectedAmountKobo = Math.round(Number(deal.total_payable) * 100);
      const expectedPayoutKobo = Math.round(Number(deal.payout_amount) * 100);
      const expectedHandovaChargeKobo = expectedAmountKobo - expectedPayoutKobo;

      if (
        transaction.reference !== reference ||
        transaction.currency !== 'NGN' ||
        metadata?.deal_id !== dealId ||
        metadata?.payment_type !== 'deal_payment' ||
        Number(metadata?.fee_model_version) !== 2 ||
        !Number.isSafeInteger(verifiedAmountKobo) ||
        verifiedAmountKobo !== expectedAmountKobo ||
        !Number.isSafeInteger(transactionId) ||
        transactionId <= 0 ||
        typeof subaccountCode !== 'string' ||
        !subaccountCode.trim() ||
        !Number.isSafeInteger(splitSubaccountKobo) ||
        !Number.isSafeInteger(splitIntegrationKobo) ||
        !Number.isSafeInteger(splitPaystackKobo) ||
        !Number.isSafeInteger(verifiedPaystackFeeKobo) ||
        splitSubaccountKobo < 0 ||
        splitIntegrationKobo < 0 ||
        splitPaystackKobo < 0 ||
        verifiedPaystackFeeKobo !== splitPaystackKobo ||
        splitSubaccountKobo !== expectedPayoutKobo ||
        splitIntegrationKobo + splitPaystackKobo !== expectedHandovaChargeKobo ||
        splitSubaccountKobo + splitIntegrationKobo + splitPaystackKobo !== verifiedAmountKobo
      ) {
        throw new Error('Paystack verification did not match the expected v2 split-payment details');
      }

      const { data: completion, error: completionError } = await supabase.rpc(
        'complete_split_deal_payment',
        {
          p_deal_id: dealId,
          p_reference: reference,
          p_amount_kobo: verifiedAmountKobo,
          p_transaction_id: transactionId,
          p_subaccount_code: subaccountCode,
          p_split_subaccount_kobo: splitSubaccountKobo,
          p_split_integration_kobo: splitIntegrationKobo,
          p_split_paystack_kobo: splitPaystackKobo,
        },
      );

      if (completionError) throw completionError;
      if (!completion?.completed) {
        throw new Error('Atomic split-payment completion did not confirm success');
      }

      if (completion.already_processed || completion.repaired_attempt) {
        return jsonResponse({
          success: true,
          already_processed: Boolean(completion.already_processed),
          repaired_attempt: Boolean(completion.repaired_attempt),
        });
      }

      const amountNaira = verifiedAmountKobo / 100;
      await logDealAction(supabase, dealId, 'payment_received', null as any, {
        paystack_reference: reference,
        paystack_transaction_id: transactionId,
        amount_received: amountNaira,
        payment_model: 'paystack_split_v2',
        subaccount_code: subaccountCode,
      });

      await notifyDealParties(
        supabase,
        deal,
        'Payment Received',
        `Payment of ₦${amountNaira.toLocaleString()} for ${deal.properties.title} has been confirmed and split settlement was verified.`,
        `/deals/${dealId}`,
        'deal_state_change',
      );

      if (tenantProfile?.email) {
        await sendEmail(tenantProfile.email, 'Payment Confirmed - Handova', 'deal_update', {
          name: tenantProfile.full_name,
          propertyTitle: deal.properties.title,
          status: 'Payment Received',
          message: `Your payment of ₦${amountNaira.toLocaleString()} has been confirmed. The Paystack split details were verified.`,
          link: `https://handova.ng/deals/${dealId}`,
        });
      }

      return jsonResponse({ success: true, payment_model: 'paystack_split_v2' });
    }

    const verifiedAmountKobo = verifyData.data.amount;
    // Fee model v2 deals are charged the full total (rent + Handova 2% + agreement fee + agency fee);
    // existing deals keep the original rent-only amount.
    const expectedAmountKobo =
      Number(deal.fee_model_version) === 2
        ? Math.round(Number(deal.total_payable) * 100)
        : Math.round((deal.amount - (deal.inspection_fee_credit || 0)) * 100);

    if (verifiedAmountKobo !== expectedAmountKobo) {
      throw new Error(
        `Amount mismatch for deal ${dealId}: expected ${expectedAmountKobo} kobo, Paystack confirms ${verifiedAmountKobo} kobo`
      );
    }

    const amountNaira = verifiedAmountKobo / 100;

    const { data: updatedRows, error: updateError } = await supabase
      .from('deals')
      .update({ status: 'payment_received', paystack_reference: reference, updated_at: new Date().toISOString() })
      .eq('id', dealId)
      .eq('status', 'pending_payment')
      .select('id');

    if (updateError) throw updateError;

    if (!updatedRows || updatedRows.length === 0) {
      return new Response(JSON.stringify({ message: 'Deal was processed concurrently by another webhook delivery' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    await logDealAction(supabase, dealId, 'payment_received', null as any, {
      paystack_reference: reference,
      paystack_transaction_id: verifyData.data.id,
      amount_received: amountNaira,
    });

    await notifyDealParties(
      supabase,
      deal,
      'Payment Received',
      `Payment of ₦${amountNaira.toLocaleString()} for ${deal.properties.title} has been confirmed.`,
      `/deals/${dealId}`,
      'deal_state_change'
    );

    if (tenantProfile?.email) {
      await sendEmail(tenantProfile.email, 'Payment Confirmed - Handova', 'deal_update', {
        name: tenantProfile.full_name,
        propertyTitle: deal.properties.title,
        status: 'Payment Received',
        message: `Your payment of ₦${amountNaira.toLocaleString()} has been confirmed by Paystack. Please coordinate property access and handover directly with the other party.`,
        link: `https://handova.ng/deals/${dealId}`,
      });
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('Webhook error:', error);
    const message = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
