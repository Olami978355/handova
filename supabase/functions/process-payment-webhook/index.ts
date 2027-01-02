import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { logDealAction, notifyDealParties, sendEmail, corsHeaders } from '../_shared/utils.ts';

async function verifySignature(
  rawBody: string,
  signature: string | null,
  secret: string,
): Promise<boolean> {
  if (!signature || !/^[a-f0-9]{128}$/i.test(signature)) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['verify'],
  );

  const signatureBytes = new Uint8Array(
    signature.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
  );

  return await crypto.subtle.verify(
    'HMAC',
    key,
    signatureBytes,
    new TextEncoder().encode(rawBody),
  );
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
      .select('id, deal_id, booking_type, requested_by, status, refund_status')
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

      const { data: completed, error: updateError } = await supabase
        .from('lawyer_review_bookings')
        .update({
          status: 'refunded',
          refund_status: 'completed',
          refund_failure_reason: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', booking.id)
        .neq('refund_status', 'completed')
        .select('id')
        .maybeSingle();

      if (updateError) throw updateError;
      if (!completed) {
        return jsonResponse({ message: 'Lawyer refund already processed' });
      }

      const { error: notificationError } = await supabase.from('notifications').insert({
        user_id: booking.requested_by,
        title: 'Lawyer Review Refund Processed',
        body: 'Paystack has processed your lawyer review fee refund. It may take up to 10 business days to appear in your account.',
        type: 'refund_processed',
        link: booking.booking_type === 'consultation'
          ? '/dashboard'
          : '/deals/' + booking.deal_id,
      });

      if (notificationError) throw notificationError;
      return jsonResponse({ success: true, refund: 'lawyer_review' });
    }

    if (body.event === 'refund.failed' || body.event === 'refund.needs-attention') {
      const reason = String(body.data?.reason || body.event).slice(0, 1000);
      const { error: updateError } = await supabase
        .from('lawyer_review_bookings')
        .update({
          refund_status: 'failed',
          refund_failure_reason: reason,
          updated_at: new Date().toISOString(),
        })
        .eq('id', booking.id)
        .neq('refund_status', 'completed');

      if (updateError) throw updateError;

      const { error: notificationError } = await supabase.from('notifications').insert({
        user_id: booking.requested_by,
        title: 'Lawyer Review Refund Needs Attention',
        body: 'Paystack could not complete your lawyer review fee refund yet. Handova is checking the issue.',
        type: 'refund_attention',
        link: booking.booking_type === 'consultation'
          ? '/dashboard'
          : '/deals/' + booking.deal_id,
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

    if (body.event === 'charge.success' && String(body.data?.reference ?? '').startsWith('INSP_')) {
      return await fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/process-inspection-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-paystack-signature': signature! },
        body: rawBody,
      });
    }

    if (typeof body.event === 'string' && body.event.startsWith('refund.')) {
      return await handleRefundEvent(body, supabase);
    }


    // Paystack creates the recurring subscription separately from the
    // initial charge. Persist its identifiers and server-only credentials.
    if (body.event === 'subscription.create') {
      const data = body.data ?? {};
      const subscriptionCode = data.subscription_code;
      const planCode = typeof data.plan === 'string'
        ? data.plan
        : data.plan?.plan_code;
      const customerEmail = String(data.customer?.email ?? '').toLowerCase();
      const customerCode = data.customer?.customer_code ?? null;
      const authorizationCode =
        typeof data.authorization === 'object'
          ? data.authorization?.authorization_code ?? null
          : null;

      if (!subscriptionCode || !planCode || !customerEmail) {
        throw new Error('Subscription creation event is missing required identifiers');
      }

      const { data: candidates, error: candidateError } = await supabase
        .from('company_subscriptions')
        .select('id,company_user_id,provider_subscription_code')
        .eq('billing_method', 'automatic')
        .eq('paystack_plan_code', planCode)
        .in('status', ['pending', 'active']);

      if (candidateError) throw candidateError;

      const matches = [];
      for (const candidate of candidates ?? []) {
        const { data: userResult, error: userError } =
          await supabase.auth.admin.getUserById(candidate.company_user_id);

        if (userError) throw userError;

        if (
          String(userResult?.user?.email ?? '').toLowerCase() === customerEmail
        ) {
          matches.push(candidate);
        }
      }

      if (matches.length !== 1) {
        throw new Error(
          `Expected one matching automatic subscription for ${customerEmail}; found ${matches.length}`,
        );
      }

      const matched = matches[0];

      if (
        matched.provider_subscription_code &&
        matched.provider_subscription_code !== subscriptionCode
      ) {
        throw new Error('A different Paystack subscription is already linked to this account');
      }

      const { data: existingCode, error: existingCodeError } = await supabase
        .from('company_subscriptions')
        .select('id')
        .eq('provider_subscription_code', subscriptionCode)
        .maybeSingle();

      if (existingCodeError) throw existingCodeError;

      if (existingCode && existingCode.id !== matched.id) {
        throw new Error('Paystack subscription code is already linked to another Handova subscription');
      }

      const nextPaymentDate = data.next_payment_date
        ? new Date(data.next_payment_date).toISOString()
        : null;

      const { error: updateError } = await supabase
        .from('company_subscriptions')
        .update({
          provider_subscription_code: subscriptionCode,
          provider_customer_code: customerCode,
          next_payment_at: nextPaymentDate,
          updated_at: new Date().toISOString(),
        })
        .eq('id', matched.id);

      if (updateError) throw updateError;

      const { error: credentialError } = await supabase
        .from('company_subscription_provider_credentials')
        .upsert({
          subscription_id: matched.id,
          provider: 'paystack',
          email_token: data.email_token ?? null,
          authorization_code: authorizationCode,
          customer_code: customerCode,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'subscription_id' });

      if (credentialError) throw credentialError;

      return jsonResponse({
        success: true,
        subscription_created: true,
        subscription_id: matched.id,
      });
    }

    // Record failed recurring invoices idempotently. A failed invoice
    // is not a successful charge or a refund.
    if (body.event === 'invoice.payment_failed') {
      const data = body.data ?? {};
      const subscriptionCode =
        data.subscription?.subscription_code ??
        data.subscription_code;

      const invoiceCode = data.invoice_code;
      const amountKobo = Number(data.amount);

      if (
        typeof subscriptionCode !== 'string' ||
        !subscriptionCode.trim() ||
        typeof invoiceCode !== 'string' ||
        !invoiceCode.trim() ||
        !Number.isSafeInteger(amountKobo) ||
        amountKobo <= 0
      ) {
        throw new Error('Failed subscription invoice is missing valid subscription, invoice, or amount details');
      }

      const { data: completion, error: completionError } = await supabase.rpc(
        'handova_record_failed_subscription_invoice',
        {
          p_subscription_code: subscriptionCode,
          p_invoice_code: invoiceCode,
          p_amount_kobo: amountKobo,
          p_reason: typeof data.description === 'string'
            ? data.description
            : 'Paystack subscription invoice payment failed',
          p_invoice_data: data,
        },
      );

      if (completionError) throw completionError;
      if (!completion?.recorded) {
        throw new Error('Failed subscription invoice was not recorded');
      }

      return jsonResponse({
        success: true,
        subscription_payment_failed: true,
        already_processed: Boolean(completion.already_processed),
        subscription_id: completion.subscription_id,
      });
    }

    // Reconcile the final invoice status only against an existing failure
    // record. A successful invoice must also have a verified charge.success row.
    if (body.event === 'invoice.update') {
      const data = body.data ?? {};
      const subscriptionCode =
        data.subscription?.subscription_code ??
        data.subscription_code;
      const invoiceCode = data.invoice_code;
      const amountKobo = Number(data.amount);
      const invoiceStatus =
        data.paid === true || data.status === 'paid'
          ? 'success'
          : data.status;
      const transactionReference = data.transaction?.reference ?? null;

      if (
        typeof subscriptionCode !== 'string' ||
        !subscriptionCode.trim() ||
        typeof invoiceCode !== 'string' ||
        !invoiceCode.trim() ||
        !Number.isSafeInteger(amountKobo) ||
        amountKobo <= 0 ||
        typeof invoiceStatus !== 'string'
      ) {
        throw new Error('Invoice update is missing valid subscription, invoice, amount, or status details');
      }

      const paidAt = typeof data.paid_at === 'string'
        ? data.paid_at
        : null;

      const { data: reconciliation, error: reconciliationError } =
        await supabase.rpc('handova_reconcile_subscription_invoice_update', {
          p_subscription_code: subscriptionCode,
          p_invoice_code: invoiceCode,
          p_invoice_status: invoiceStatus,
          p_amount_kobo: amountKobo,
          p_transaction_reference: transactionReference,
          p_paid_at: paidAt,
          p_invoice_data: data,
        });

      if (reconciliationError) throw reconciliationError;

      return jsonResponse({
        success: true,
        invoice_update_processed: true,
        invoice_record_found: Boolean(reconciliation?.invoice_record_found),
        invoice_status: reconciliation?.invoice_status ?? invoiceStatus,
      });
    }

    if (body.event === 'subscription.not_renew') {
      const subscriptionCode = body.data?.subscription_code;
      if (!subscriptionCode) {
        throw new Error('Non-renewing event is missing its subscription code');
      }

      const { error: updateError } = await supabase
        .from('company_subscriptions')
        .update({
          auto_renew_enabled: false,
          cancel_at_period_end: true,
          updated_at: new Date().toISOString(),
        })
        .eq('provider_subscription_code', subscriptionCode)
        .in('status', ['active', 'past_due']);

      if (updateError) throw updateError;

      return jsonResponse({ success: true, subscription_non_renewing: true });
    }

    if (body.event === 'subscription.disable') {
      const subscriptionCode = body.data?.subscription_code;
      if (!subscriptionCode) {
        throw new Error('Subscription disable event is missing its subscription code');
      }

      const disabledAt = new Date().toISOString();

      // A pending subscription has not established a paid period.
      const { error: pendingError } = await supabase
        .from('company_subscriptions')
        .update({
          status: 'cancelled',
          auto_renew_enabled: false,
          cancel_at_period_end: true,
          cancelled_at: disabledAt,
          updated_at: disabledAt,
        })
        .eq('provider_subscription_code', subscriptionCode)
        .eq('status', 'pending');

      if (pendingError) throw pendingError;

      // Keep active/past_due access until the already-paid period ends.
      const { error: preserveError } = await supabase
        .from('company_subscriptions')
        .update({
          auto_renew_enabled: false,
          cancel_at_period_end: true,
          cancelled_at: disabledAt,
          updated_at: disabledAt,
        })
        .eq('provider_subscription_code', subscriptionCode)
        .in('status', ['active', 'past_due'])
        .gt('current_period_end', disabledAt);

      if (preserveError) throw preserveError;

      // If there is no remaining paid period, access can end now.
      const { error: expireError } = await supabase
        .from('company_subscriptions')
        .update({
          status: 'cancelled',
          auto_renew_enabled: false,
          cancel_at_period_end: true,
          cancelled_at: disabledAt,
          updated_at: disabledAt,
        })
        .eq('provider_subscription_code', subscriptionCode)
        .in('status', ['active', 'past_due'])
        .or(`current_period_end.is.null,current_period_end.lte.${disabledAt}`);

      if (expireError) throw expireError;

      return jsonResponse({ success: true, subscription_disabled: true });
    }

    if (body.event !== 'charge.success') {
      return new Response(JSON.stringify({ message: 'Event ignored' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }


    // Verify proposal-based legal-service payments before activating engagements.
   if (body.data?.metadata?.payment_type === 'legal_service') {
     const incomingReference = body.data?.reference;
     if (!incomingReference) throw new Error('Legal-service reference missing');

     const verificationResponse = await fetch(
       `https://api.paystack.co/transaction/verify/${encodeURIComponent(incomingReference)}`,
       { headers: { Authorization: `Bearer ${paystackSecret}` } },
     );
     const verificationResult = await verificationResponse.json();
     const transaction = verificationResult?.data;
     const metadata = transaction?.metadata ?? {};

     if (!verificationResponse.ok || verificationResult?.status !== true ||
         transaction?.status !== 'success' ||
         transaction?.reference !== incomingReference ||
         transaction?.currency !== 'NGN') {
       throw new Error('Paystack legal-service payment verification failed');
     }

     const { data: payment, error: paymentError } = await supabase
       .from('legal_service_payments')
       .select('id, offer_id, engagement_id, client_id, lawyer_id, lawyer_fee_ngn, platform_fee_ngn, processing_fee_ngn, amount_kobo, subaccount_code, status')
       .eq('paystack_reference', incomingReference)
       .maybeSingle();

     if (paymentError) throw paymentError;
     if (!payment) throw new Error('Legal-service payment record not found');

     if (metadata.payment_id !== payment.id ||
         metadata.offer_id !== payment.offer_id ||
         metadata.engagement_id !== payment.engagement_id ||
         metadata.client_id !== payment.client_id ||
         metadata.lawyer_id !== payment.lawyer_id) {
       throw new Error('Legal-service payment metadata mismatch');
     }

     if (payment.status === 'successful') {
       return jsonResponse({ success: true, already_processed: true });
     }

     const amount = Number(transaction.amount);
     const transactionId = Number(transaction.id);
     const subaccount = typeof transaction.subaccount === 'object'
       ? transaction.subaccount?.subaccount_code
       : transaction.subaccount;
     const split = transaction.fees_split ?? {};
     const splitSubaccount = Number(split.subaccount);
     const splitIntegration = Number(split.integration);
     const splitPaystack = Number(split.paystack);
     const paystackFee = Number(transaction.fees);
     const expectedLawyer = Math.round(Number(payment.lawyer_fee_ngn) * 100);
     const expectedPlatform = Math.round(Number(payment.platform_fee_ngn) * 100);
     const expectedProcessing = Math.round(Number(payment.processing_fee_ngn) * 100);

     if (amount !== Number(payment.amount_kobo) ||
         !Number.isSafeInteger(transactionId) ||
         subaccount !== payment.subaccount_code ||
         splitSubaccount !== expectedLawyer ||
         splitIntegration !== expectedPlatform ||
         splitPaystack !== expectedProcessing ||
         paystackFee !== expectedProcessing ||
         splitSubaccount + splitIntegration + splitPaystack !== amount) {
       throw new Error('Legal-service payment split verification failed');
     }

     const { data: completed, error: completionError } = await supabase.rpc(
       'complete_legal_service_payment',
       {
         p_reference: incomingReference,
         p_transaction_id: transactionId,
         p_subaccount_code: subaccount,
         p_split_subaccount_kobo: splitSubaccount,
         p_split_integration_kobo: splitIntegration,
         p_split_paystack_kobo: splitPaystack,
         p_paystack_fee_kobo: paystackFee,
         p_processing_fee_kobo: expectedProcessing,
       },
     );

     if (completionError) throw completionError;
     if (!completed) throw new Error('Legal engagement activation failed');

     await supabase.from('notifications').insert([
       {
         user_id: payment.client_id,
         title: 'Legal service payment confirmed',
         body: 'Your payment has been confirmed. Your legal engagement is now active.',
         type: 'payment_received',
         link: `/legal/engagement/${payment.engagement_id}`,
       },
       {
         user_id: payment.lawyer_id,
         title: 'New paid legal engagement',
         body: 'The client has paid for your proposal. Your engagement is now active.',
         type: 'legal_service_paid',
         link: `/legal/engagement/${payment.engagement_id}`,
       },
     ]);

     return jsonResponse({
       success: true,
       legal_service_payment: true,
       engagement_id: payment.engagement_id,
     });
   }

   // Lawyer review and consultation payments are confirmed only by
    // verifying the transaction directly with Paystack.
    if (body.data?.metadata?.payment_type === 'lawyer_review') {
      const incomingReference = body.data?.reference;
      if (!incomingReference || typeof incomingReference !== 'string') {
        throw new Error('Lawyer payment webhook is missing its reference');
      }

      const verificationResponse = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(incomingReference)}`,
        { headers: { Authorization: `Bearer ${paystackSecret}` } },
      );
      const verificationResult = await verificationResponse.json();
      const transaction = verificationResult?.data;
      const metadata = transaction?.metadata ?? {};

      if (
        !verificationResponse.ok ||
        verificationResult?.status !== true ||
        transaction?.status !== 'success' ||
        transaction?.reference !== incomingReference ||
        transaction?.currency !== 'NGN'
      ) {
        throw new Error('Paystack could not verify the lawyer payment');
      }

      const { data: booking, error: bookingError } = await supabase
        .from('lawyer_review_bookings')
        .select('id, deal_id, booking_type, requested_by, lawyer_id, platform_fee, lawyer_fee, status')
        .eq('paystack_reference', incomingReference)
        .maybeSingle();

      if (bookingError) throw bookingError;
      if (!booking) throw new Error('No lawyer booking matches this payment reference');

      if (
        metadata.booking_id !== booking.id ||
        metadata.requested_by !== booking.requested_by ||
        metadata.lawyer_id !== booking.lawyer_id ||
        metadata.booking_type !== booking.booking_type ||
        (metadata.deal_id ?? null) !== (booking.deal_id ?? null)
      ) {
        throw new Error('Lawyer payment metadata does not match the saved booking');
      }

      const expectedAmountKobo = Math.round(
        (Number(booking.platform_fee) + Number(booking.lawyer_fee)) * 100,
      );

      if (
        !Number.isSafeInteger(expectedAmountKobo) ||
        expectedAmountKobo <= 0 ||
        Number(transaction.amount) !== expectedAmountKobo
      ) {
        throw new Error('Lawyer payment amount does not match the booking');
      }

      // Verify the actual Paystack split. Metadata and total amount alone
      // are not sufficient: the approved lawyer subaccount must receive the
      // lawyer fee and Handova must receive the fixed platform fee.
      const { data: approvedPayout, error: payoutLookupError } = await supabase
        .from('lawyer_payout_accounts')
        .select('paystack_subaccount_code')
        .eq('lawyer_id', booking.lawyer_id)
        .eq('verification_status', 'approved')
        .maybeSingle();

      if (payoutLookupError) throw payoutLookupError;
      if (!approvedPayout?.paystack_subaccount_code) {
        throw new Error('Lawyer has no approved payout subaccount for this payment');
      }

      const actualSubaccountCode =
        typeof transaction.subaccount === 'object'
          ? transaction.subaccount?.subaccount_code
          : transaction.subaccount;

      const split = transaction.fees_split ?? {};
      const splitSubaccountKobo = Number(split.subaccount);
      const splitIntegrationKobo = Number(split.integration);
      const splitPaystackKobo = Number(split.paystack);
      const expectedLawyerKobo = Math.round(Number(booking.lawyer_fee) * 100);
      const expectedPlatformKobo = Math.round(Number(booking.platform_fee) * 100);

      if (
        actualSubaccountCode !== approvedPayout.paystack_subaccount_code ||
        !Number.isSafeInteger(splitSubaccountKobo) ||
        !Number.isSafeInteger(splitIntegrationKobo) ||
        !Number.isSafeInteger(splitPaystackKobo) ||
        splitSubaccountKobo !== expectedLawyerKobo ||
        splitIntegrationKobo + splitPaystackKobo !== expectedPlatformKobo ||
        splitPaystackKobo !== Number(transaction.fees) ||
        splitSubaccountKobo + splitIntegrationKobo + splitPaystackKobo !== expectedAmountKobo
      ) {
        console.error('Lawyer Paystack split mismatch:', {
          bookingId: booking.id,
          actualSubaccountCode,
          expectedSubaccountCode: approvedPayout.paystack_subaccount_code,
          split,
          transactionFees: transaction.fees,
          expectedAmountKobo,
        });
        throw new Error('Paystack lawyer payment split does not match the approved booking');
      }

      if (booking.status === 'paid' || booking.status === 'verdict_submitted') {
        return jsonResponse({ success: true, lawyer_payment: true, already_processed: true });
      }

      if (booking.status !== 'pending_payment') {
        throw new Error(`Lawyer booking cannot be paid in its current status: ${booking.status}`);
      }

      const { data: updatedBooking, error: updateError } = await supabase
        .from('lawyer_review_bookings')
        .update({
          status: 'paid',
          updated_at: new Date().toISOString(),
        })
        .eq('id', booking.id)
        .eq('status', 'pending_payment')
        .select('id')
        .maybeSingle();

      if (updateError) throw updateError;

      if (!updatedBooking) {
        const { data: latest, error: latestError } = await supabase
          .from('lawyer_review_bookings')
          .select('status')
          .eq('id', booking.id)
          .maybeSingle();

        if (latestError) throw latestError;
        if (latest?.status === 'paid' || latest?.status === 'verdict_submitted') {
          return jsonResponse({ success: true, lawyer_payment: true, already_processed: true });
        }
        throw new Error('Could not atomically confirm the lawyer booking payment');
      }

      const bookingLink = booking.booking_type === 'consultation'
        ? '/dashboard'
        : `/deals/${booking.deal_id}`;

      const notificationRows = [
        {
          user_id: booking.lawyer_id,
          title: booking.booking_type === 'consultation'
            ? 'New Consultation Request'
            : 'New Agreement Review Request',
          body: 'A paid request has been assigned to you. Please review the request and contact the client through Handova to agree on the next steps.',
          type: booking.booking_type === 'consultation'
            ? 'lawyer_consultation_requested'
            : 'lawyer_review_requested',
          link: '/lawyer/bookings',
        },
        {
          user_id: booking.requested_by,
          title: booking.booking_type === 'consultation'
            ? 'Consultation Payment Confirmed'
            : 'Lawyer Review Payment Confirmed',
          body: 'Your payment has been confirmed. Your lawyer request is now active.',
          type: booking.booking_type === 'consultation'
            ? 'lawyer_consultation_booked'
            : 'lawyer_review_booked',
          link: bookingLink,
        },
      ];

      const { error: notificationError } = await supabase
        .from('notifications')
        .insert(notificationRows);

      if (notificationError) {
        console.error('Lawyer payment confirmed, but notifications failed:', notificationError);
      }

      return jsonResponse({ success: true, lawyer_payment: true });
    }

    // Handova agreement-generation payments.
    if (
      body.data?.metadata?.payment_type === 'agreement_payment' &&
      body.data?.metadata?.agreement_payment_id
    ) {
      const incomingReference = body.data.reference;
      const incomingMetadata = body.data.metadata ?? {};

      if (!incomingReference) {
        throw new Error('Agreement payment webhook is missing its reference');
      }

      const verificationResponse = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(incomingReference)}`,
        { headers: { Authorization: `Bearer ${paystackSecret}` } },
      );

      const verificationResult = await verificationResponse.json();
      const transaction = verificationResult?.data;
      const metadata = transaction?.metadata ?? {};

      if (
        !verificationResponse.ok ||
        verificationResult?.status !== true ||
        transaction?.status !== 'success'
      ) {
        throw new Error('Paystack could not verify the agreement payment');
      }

      const requestedAmount = Number(transaction.requested_amount);
      const chargedAmount = Number(transaction.amount);
      const fees = transaction.fees == null ? null : Number(transaction.fees);
      const transactionId = Number(transaction.id);

      if (
        transaction.reference !== incomingReference ||
        transaction.currency !== 'NGN' ||
        metadata.payment_type !== 'agreement_payment' ||
        metadata.agreement_payment_id !== incomingMetadata.agreement_payment_id ||
        metadata.deal_id !== incomingMetadata.deal_id ||
        metadata.requested_by !== incomingMetadata.requested_by ||
        !Number.isSafeInteger(requestedAmount) ||
        requestedAmount !== 1000000 ||
        !Number.isSafeInteger(chargedAmount) ||
        chargedAmount < requestedAmount ||
        (fees !== null &&
          (!Number.isSafeInteger(fees) ||
            fees < 0 ||
            chargedAmount !== requestedAmount + fees)) ||
        !Number.isSafeInteger(transactionId) ||
        transactionId <= 0
      ) {
        throw new Error('Verified agreement payment does not match its reservation');
      }

      const { data: reservedPayment, error: paymentLookupError } = await supabase
        .from('agreement_payments')
        .select('id,deal_id,requested_by,amount_kobo,status,provider_reference')
        .eq('provider_reference', incomingReference)
        .maybeSingle();

      if (paymentLookupError) throw paymentLookupError;

      if (
        !reservedPayment ||
        reservedPayment.id !== metadata.agreement_payment_id ||
        reservedPayment.deal_id !== metadata.deal_id ||
        reservedPayment.requested_by !== metadata.requested_by ||
        Number(reservedPayment.amount_kobo) !== requestedAmount ||
        reservedPayment.provider_reference !== incomingReference
      ) {
        throw new Error('Agreement payment reservation does not match Paystack');
      }

      if (reservedPayment.status === 'succeeded') {
        return new Response(JSON.stringify({ message: 'Agreement payment already processed' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 200,
        });
      }

      const { data: updatedPayment, error: updatePaymentError } = await supabase
        .from('agreement_payments')
        .update({
          status: 'succeeded',
          provider_transaction_id: transactionId,
          paid_at: transaction.paid_at ?? new Date().toISOString(),
          failure_reason: null,
        })
        .eq('id', reservedPayment.id)
        .eq('provider_reference', incomingReference)
        .neq('status', 'succeeded')
        .select('id')
        .maybeSingle();

      if (updatePaymentError) throw updatePaymentError;

      if (!updatedPayment) {
        const { data: confirmedPayment, error: confirmError } = await supabase
          .from('agreement_payments')
          .select('status,provider_transaction_id')
          .eq('id', reservedPayment.id)
          .maybeSingle();

        if (confirmError) throw confirmError;

        if (
          confirmedPayment?.status !== 'succeeded' ||
          Number(confirmedPayment.provider_transaction_id) !== transactionId
        ) {
          throw new Error('Agreement payment could not be confirmed in the ledger');
        }
      }

      return new Response(JSON.stringify({ message: 'Agreement payment verified' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (body.event === 'charge.success' && String(body.data?.reference).startsWith('HND_UPG_')) {
      const reference = String(body.data.reference);
      const check = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
        { headers: { Authorization: `Bearer ${paystackSecret}` } },
      );
      const verified = await check.json();
      const paid = verified?.data;
      if (!check.ok || paid?.status !== 'success' || paid.reference !== reference || paid.currency !== 'NGN') {
        throw new Error('Paystack could not verify the upgrade payment');
      }
      const { data: applied, error } = await supabase.rpc('handova_apply_subscription_upgrade', {
        p_reference: reference,
        p_transaction_id: Number(paid.id),
        p_amount_kobo: Number(paid.requested_amount ?? paid.amount),
        p_paid_at: paid.paid_at ?? new Date().toISOString(),
      });
      if (error) throw error;
      if (applied?.needs_refund) console.error('SUBSCRIPTION_NEEDS_REFUND', reference);
      return jsonResponse({ success: true, upgrade: applied });
    }

    // Subscription payments are verified and activated independently.
    if (
      body.data?.metadata?.payment_type === 'company_subscription' &&
      String(body.data?.reference).startsWith('HND_SUB_') &&
      body.data?.metadata?.subscription_payment_id
    ) {
      const incomingReference = body.data?.reference;
      const incomingMetadata = body.data?.metadata ?? {};

      if (!incomingReference) {
        throw new Error('Subscription webhook is missing its payment reference');
      }

      const verificationResponse = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(incomingReference)}`,
        { headers: { Authorization: `Bearer ${paystackSecret}` } },
      );

      const verificationResult = await verificationResponse.json();
      const transaction = verificationResult?.data;
      const metadata = transaction?.metadata ?? {};

      if (
        !verificationResponse.ok ||
        verificationResult?.status !== true ||
        transaction?.status !== 'success'
      ) {
        throw new Error('Paystack could not verify the subscription transaction as successful');
      }

      // Paystack's amount includes customer-paid fees; requested_amount
      // is the subscription price reserved by Handova.
      const amountKobo = Number(transaction.requested_amount);
      const chargedAmountKobo = Number(transaction.amount);
      const feesKobo =
        transaction.fees == null ? null : Number(transaction.fees);
      const transactionId = Number(transaction.id);

      const expectedPrices: Record<string, Record<string, number>> = {
        pro: { monthly: 950000, yearly: 9500000 },
        pro_max: { monthly: 2450000, yearly: 24500000 },
      };

      const expectedAmount =
        expectedPrices[String(metadata.plan_code)]?.[String(metadata.billing_interval)];

      if (
        transaction.reference !== incomingReference ||
        transaction.currency !== 'NGN' ||
        metadata.payment_type !== 'company_subscription' ||
        metadata.subscription_id !== incomingMetadata.subscription_id ||
        metadata.subscription_payment_id !== incomingMetadata.subscription_payment_id ||
        metadata.user_id !== incomingMetadata.user_id ||
        metadata.plan_code !== incomingMetadata.plan_code ||
        metadata.billing_interval !== incomingMetadata.billing_interval ||
        !expectedAmount ||
        !Number.isSafeInteger(amountKobo) ||
        (amountKobo !== expectedAmount && !(metadata.plan_code === 'pro' &&
          amountKobo === ({ monthly: 450000, yearly: 4500000 } as Record<string, number>)[String(metadata.billing_interval)])) ||
        !Number.isSafeInteger(chargedAmountKobo) ||
        chargedAmountKobo < amountKobo ||
        (feesKobo !== null &&
          (!Number.isSafeInteger(feesKobo) ||
            feesKobo < 0 ||
            chargedAmountKobo !== amountKobo + feesKobo)) ||
        !Number.isSafeInteger(transactionId) ||
        transactionId <= 0
      ) {
        throw new Error('Verified subscription transaction does not match its checkout reservation');
      }

      const { data: reservedPayment, error: paymentLookupError } = await supabase
        .from('company_subscription_payments')
        .select('id,subscription_id,amount,status,provider_reference,metadata')
        .eq('provider_reference', incomingReference)
        .maybeSingle();

      if (paymentLookupError) throw paymentLookupError;

      if (
        !reservedPayment ||
        reservedPayment.id !== metadata.subscription_payment_id ||
        reservedPayment.subscription_id !== metadata.subscription_id ||
        Number(reservedPayment.amount) * 100 !== amountKobo ||
        reservedPayment.provider_reference !== incomingReference
      ) {
        throw new Error('Subscription payment reservation does not match the verified transaction');
      }

      const { data: revival, error: revivalError } = await supabase.rpc(
        'handova_revive_replaced_checkout',
        { p_reference: incomingReference },
      );
      if (revivalError) throw revivalError;
      if (revival?.needs_refund) {
        console.error('SUBSCRIPTION_NEEDS_REFUND', incomingReference);
        return jsonResponse({ success: true, needs_refund: true });
      }

      const { data: subscription, error: subscriptionLookupError } = await supabase
        .from('company_subscriptions')
        .select('id,company_user_id,plan_code,billing_interval,status')
        .eq('id', metadata.subscription_id)
        .maybeSingle();

      if (subscriptionLookupError) throw subscriptionLookupError;

      if (
        !subscription ||
        subscription.company_user_id !== metadata.user_id ||
        subscription.plan_code !== metadata.plan_code ||
        subscription.billing_interval !== metadata.billing_interval
      ) {
        throw new Error('Subscription owner or plan does not match the verified transaction');
      }

      const { data: linked, error: linkedError } = await supabase
        .from('company_subscriptions')
        .select('provider_subscription_code')
        .eq('id', subscription.id)
        .single();
      if (linkedError) throw linkedError;
      const automatic = metadata.billing_method === 'automatic';
      if (automatic && !linked.provider_subscription_code) {
        throw new Error('Waiting for the Paystack subscription code');
      }

      const { data: activation, error: activationError } = await supabase.rpc(
        automatic ? 'handova_complete_automatic_subscription_payment' : 'handova_activate_company_subscription',
        {
          ...(automatic ? { p_subscription_code: linked.provider_subscription_code } : {}),
          p_reference: incomingReference,
          p_transaction_id: transactionId,
          p_amount_kobo: amountKobo,
          p_paid_at: transaction.paid_at ?? new Date().toISOString(),
        },
      );

      if (activationError) throw activationError;
      if (!activation?.completed) {
        throw new Error('Atomic subscription activation did not confirm success');
      }

      return jsonResponse({
        success: true,
        subscription_payment: true,
        already_processed: Boolean(activation.already_processed),
        subscription_id: activation.subscription_id,
      });
    }


    // Subsequent automatic renewals do not have the initial checkout's
    // subscription_payment_id. Identify them using the verified customer
    // and plan, then complete them through the recurring-payment RPC.
    if (
      (typeof body.data?.plan === 'string' ? body.data.plan : body.data?.plan?.plan_code) &&
      !String(body.data?.reference).startsWith('HND_SUB_')
    ) {
      const incomingReference = body.data?.reference;
      if (!incomingReference) {
        throw new Error('Recurring subscription charge is missing its reference');
      }

      const verificationResponse = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(incomingReference)}`,
        { headers: { Authorization: `Bearer ${paystackSecret}` } },
      );

      const verificationResult = await verificationResponse.json();
      const transaction = verificationResult?.data;

      if (
        !verificationResponse.ok ||
        verificationResult?.status !== true ||
        transaction?.status !== 'success'
      ) {
        throw new Error('Paystack could not verify the recurring subscription charge');
      }

      const verifiedPlanCode = typeof transaction.plan === 'string'
        ? transaction.plan
        : transaction.plan?.plan_code;

      const customerCode = transaction.customer?.customer_code;
      const transactionId = Number(transaction.id);
      const amountKobo = Number(transaction.amount);

      if (
        transaction.reference !== incomingReference ||
        transaction.currency !== 'NGN' ||
        !verifiedPlanCode ||
        !customerCode ||
        !Number.isSafeInteger(transactionId) ||
        transactionId <= 0 ||
        !Number.isSafeInteger(amountKobo) ||
        amountKobo <= 0
      ) {
        throw new Error('Verified recurring transaction is missing valid subscription details');
      }

      const eventSubscriptionCode =
        body.data?.subscription?.subscription_code ??
        body.data?.subscription_code ??
        transaction.subscription?.subscription_code ??
        transaction.subscription_code ??
        null;

      let subscriptionQuery = supabase
        .from('company_subscriptions')
        .select('id,provider_subscription_code,provider_customer_code,paystack_plan_code,plan_code,billing_interval,amount,status,billing_method,auto_renew_enabled')
        .eq('provider_customer_code', customerCode)
        .eq('paystack_plan_code', verifiedPlanCode)
        .eq('billing_method', 'automatic')
        .in(
          'status',
          typeof eventSubscriptionCode === 'string' && eventSubscriptionCode
            ? ['active', 'pending', 'past_due', 'cancelled']
            : ['active', 'pending', 'past_due'],
        );

      if (typeof eventSubscriptionCode === 'string' && eventSubscriptionCode) {
        subscriptionQuery = subscriptionQuery.eq(
          'provider_subscription_code',
          eventSubscriptionCode,
        );
      }

      const { data: matchingSubscriptions, error: subscriptionError } =
        await subscriptionQuery.limit(2);

      if (subscriptionError) throw subscriptionError;

      if (!matchingSubscriptions || matchingSubscriptions.length !== 1) {
        throw new Error(
          `Recurring charge must match exactly one eligible Handova subscription; found ${matchingSubscriptions?.length ?? 0}`,
        );
      }

      const subscription = matchingSubscriptions[0];

      if (
        !subscription.provider_subscription_code ||
        subscription.provider_customer_code !== customerCode ||
        subscription.paystack_plan_code !== verifiedPlanCode ||
        (typeof eventSubscriptionCode === 'string' && eventSubscriptionCode &&
          subscription.provider_subscription_code !== eventSubscriptionCode) ||
        (subscription.auto_renew_enabled !== true && subscription.status === 'pending') ||
        !['active', 'pending', 'past_due', 'cancelled'].includes(subscription.status)
      ) {
        throw new Error('Recurring charge does not match an eligible Handova subscription');
      }

      const expectedPrices: Record<string, Record<string, number>> = {
        pro: { monthly: 950000, yearly: 9500000 },
        pro_max: { monthly: 2450000, yearly: 24500000 },
      };

      const expectedAmount =
        expectedPrices[subscription.plan_code]?.[subscription.billing_interval];

      if (
        !expectedAmount ||
        amountKobo !== expectedAmount ||
        Math.round(Number(subscription.amount) * 100) !== amountKobo
      ) {
        throw new Error('Recurring charge amount does not match the subscription price');
      }

      const { data: completion, error: completionError } = await supabase.rpc(
        'handova_complete_automatic_subscription_payment',
        {
          p_subscription_code: subscription.provider_subscription_code,
          p_reference: incomingReference,
          p_transaction_id: transactionId,
          p_amount_kobo: amountKobo,
          p_paid_at: transaction.paid_at ?? new Date().toISOString(),
        },
      );

      if (completionError) throw completionError;
      if (!completion?.completed) {
        throw new Error('Automatic subscription renewal was not confirmed');
      }

      return jsonResponse({
        success: true,
        automatic_subscription_renewal: true,
        already_processed: Boolean(completion.already_processed),
        requires_manual_review: Boolean(completion.requires_manual_review),
        subscription_id: completion.subscription_id,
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
      const { data: done, error: doneError } = await supabase
        .from('deal_payment_attempts')
        .select('id')
        .eq('reference', reference)
        .eq('status', 'succeeded')
        .maybeSingle();
      if (doneError) throw doneError;
      if (!done) {
        await logDealAction(supabase, dealId, 'payment_needs_review', null as any, {
          paystack_reference: reference,
          deal_status: deal.status,
        });
      }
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

      const { data: reserved, error: reservedError } = await supabase
        .from('deal_payment_attempts')
        .select('subaccount_code,amount_kobo')
        .eq('deal_id', dealId)
        .eq('reference', reference)
        .maybeSingle();
      if (reservedError) throw reservedError;
      if (
        !reserved ||
        reserved.subaccount_code !== subaccountCode ||
        Number(reserved.amount_kobo) !== verifiedAmountKobo
      ) {
        throw new Error('Payment does not match its checkout reservation');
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
