import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  createSupabaseClient,
  createAdminClient,
} from '../_shared/supabase.ts';
import { corsHeaders, logAdminAction } from '../_shared/utils.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

async function signPayload(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(payload),
  );

  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  try {
    const userClient = createSupabaseClient(req);
    const admin = createAdminClient();

    const { data: authData, error: authError } =
      await userClient.auth.getUser();

    if (authError || !authData.user) {
      return json({ error: 'Authentication required' }, 401);
    }

    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('role')
      .eq('id', authData.user.id)
      .single();

    if (profileError || profile?.role !== 'admin') {
      return json({ error: 'Only admins can reconcile deal payments' }, 403);
    }

    const body = await req.json();

    // INSTALLMENT PAYMENT RECONCILIATION
    if (typeof body?.installment_payment_id === 'string' &&
        body.installment_payment_id.trim()) {
      const paymentId = body.installment_payment_id.trim();

      const { data: payment, error: paymentError } = await admin
        .from('deal_installment_payments')
        .select('*')
        .eq('id', paymentId)
        .maybeSingle();

      if (paymentError) throw paymentError;
      if (!payment) {
        return json({ error: 'Installment payment reservation not found.' }, 404);
      }

      if (payment.status === 'successful') {
        return json({
          success: true,
          reconciled: true,
          already_processed: true,
          payment_id: payment.id,
          reference: payment.provider_reference,
        });
      }

      if (payment.status !== 'pending' || payment.provider !== 'paystack') {
        return json({
          error: 'Only pending Paystack installment reservations can be reconciled.',
          payment_status: payment.status,
        }, 409);
      }

      if (
        !payment.provider_reference ||
        !Number.isSafeInteger(Number(payment.amount_kobo)) ||
        !Number.isSafeInteger(Number(payment.payout_kobo)) ||
        !Number.isSafeInteger(Number(payment.handova_charge_kobo)) ||
        !payment.subaccount_code
      ) {
        return json({
          error: 'Installment reservation is incomplete. Manual investigation is required.',
        }, 409);
      }

      const { data: installment, error: installmentError } = await admin
        .from('deal_installments')
        .select('id,plan_id')
        .eq('id', payment.installment_id)
        .single();

      if (installmentError || !installment) {
        return json({ error: 'Related installment not found.' }, 404);
      }

      const { data: plan, error: planError } = await admin
        .from('deal_installment_plans')
        .select('id,deal_id')
        .eq('id', installment.plan_id)
        .single();

      if (planError || !plan) {
        return json({ error: 'Related installment plan not found.' }, 404);
      }

      const { data: deal, error: dealError } = await admin
        .from('deals')
        .select('id,status')
        .eq('id', plan.deal_id)
        .single();

      if (dealError || !deal) {
        return json({ error: 'Related deal not found.' }, 404);
      }

      const reference = payment.provider_reference;
      const paystackSecret = Deno.env.get('PAYSTACK_SECRET_KEY');

      if (!paystackSecret) {
        return json({ error: 'Payment verification service is unavailable.' }, 503);
      }

      const verifyResponse = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${paystackSecret}` },
        },
      );

      const verifyData = await verifyResponse.json().catch(() => null);

      if (
        !verifyResponse.ok ||
        verifyData?.status !== true ||
        verifyData.data?.status !== 'success'
      ) {
        return json({
          success: false,
          message: 'Paystack has not confirmed a successful installment payment. The reservation remains pending.',
          provider_message: verifyData?.message ?? null,
        }, 409);
      }

      const transaction = verifyData.data;
      const metadata = transaction.metadata ?? {};
      const split = transaction.fees_split ?? {};
      const amountKobo = Number(transaction.amount);
      const transactionId = Number(transaction.id);
      const splitSubaccountKobo = Number(split.subaccount);
      const splitIntegrationKobo = Number(split.integration);
      const splitPaystackKobo = Number(split.paystack);
      const paystackFeeKobo = Number(transaction.fees);
      const subaccountCode = transaction.subaccount?.subaccount_code;

      if (
        transaction.reference !== reference ||
        transaction.currency !== 'NGN' ||
        metadata.payment_type !== 'deal_installment_payment' ||
        metadata.deal_id !== deal.id ||
        metadata.installment_id !== installment.id ||
        metadata.installment_payment_id !== payment.id ||
        Number(metadata.fee_model_version) !== 2 ||
        !Number.isSafeInteger(amountKobo) ||
        amountKobo !== Number(payment.amount_kobo) ||
        !Number.isSafeInteger(transactionId) ||
        transactionId <= 0 ||
        typeof subaccountCode !== 'string' ||
        subaccountCode !== payment.subaccount_code ||
        !Number.isSafeInteger(splitSubaccountKobo) ||
        !Number.isSafeInteger(splitIntegrationKobo) ||
        !Number.isSafeInteger(splitPaystackKobo) ||
        !Number.isSafeInteger(paystackFeeKobo) ||
        splitSubaccountKobo < 0 ||
        splitIntegrationKobo < 0 ||
        splitPaystackKobo < 0 ||
        paystackFeeKobo !== splitPaystackKobo ||
        splitSubaccountKobo !== Number(payment.payout_kobo) ||
        splitIntegrationKobo + splitPaystackKobo !== Number(payment.handova_charge_kobo) ||
        splitSubaccountKobo + splitIntegrationKobo + splitPaystackKobo !== amountKobo
      ) {
        console.error('Installment reconciliation verification mismatch:', {
          paymentId,
          reference,
          transactionId,
          amountKobo,
          metadata,
        });

        return json({
          error: 'Paystack transaction does not match the saved installment reservation. Manual investigation is required.',
        }, 409);
      }

      const supabaseUrl = Deno.env.get('SUPABASE_URL');
      if (!supabaseUrl) {
        return json({ error: 'Supabase URL is not configured.' }, 503);
      }

      const payload = JSON.stringify({
        event: 'charge.success',
        data: transaction,
      });

      const signature = await signPayload(payload, paystackSecret);

      const webhookResponse = await fetch(
        `${supabaseUrl}/functions/v1/process-payment-webhook`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-paystack-signature': signature,
          },
          body: payload,
        },
      );

      const webhookResult = await webhookResponse.json().catch(() => null);

      if (!webhookResponse.ok) {
        console.error('Installment webhook handoff failed:', webhookResult);
        return json({
          error: 'Paystack confirmed payment, but installment completion did not finish. Investigate before retrying.',
          webhook_status: webhookResponse.status,
        }, 502);
      }

      const { data: refreshedPayment, error: refreshError } = await admin
        .from('deal_installment_payments')
        .select('id,status,provider_reference,paystack_transaction_id')
        .eq('id', payment.id)
        .single();

      if (refreshError) throw refreshError;

      if (
        refreshedPayment.status !== 'successful' ||
        refreshedPayment.provider_reference !== reference ||
        Number(refreshedPayment.paystack_transaction_id) !== transactionId
      ) {
        console.error('Installment webhook did not complete expected state:', {
          paymentId,
          refreshedPayment,
          webhookResult,
        });

        return json({
          error: 'Webhook handoff did not complete the expected installment payment transition. Investigate before retrying.',
          payment_status: refreshedPayment.status,
        }, 409);
      }

      await logAdminAction(
        admin,
        authData.user.id,
        'deal_installment_payment_reconciled',
        deal.id,
        'deal',
        {
          installment_payment_id: payment.id,
          installment_id: installment.id,
          reference,
          transaction_id: transactionId,
          path: 'existing_payment_webhook',
        },
      );

      return json({
        success: true,
        reconciled: true,
        installment_payment: true,
        deal_id: deal.id,
        payment_id: payment.id,
        reference,
        message: 'Installment payment verified and reconciled through the existing webhook.',
      });
    }

    const dealId = body?.deal_id;

    if (typeof dealId !== 'string' || !dealId.trim()) {
      return json({ error: 'A valid deal_id is required' }, 400);
    }

    const { data: attempt, error: attemptError } = await admin
      .from('deal_payment_attempts')
      .select('*')
      .eq('deal_id', dealId)
      .eq('status', 'unknown')
      .maybeSingle();

    if (attemptError) throw attemptError;

    if (!attempt) {
      return json({
        error: 'No unknown payment attempt exists for this deal.',
      }, 404);
    }

    const { data: deal, error: dealError } = await admin
      .from('deals')
      .select('id,status,paystack_reference,total_payable,fee_model_version')
      .eq('id', dealId)
      .single();

    if (dealError || !deal) {
      return json({ error: 'Deal not found' }, 404);
    }

    if (deal.paystack_reference !== attempt.reference) {
      return json({
        error: 'Payment reference does not match the deal. Manual investigation is required.',
      }, 409);
    }

    if (Number(deal.fee_model_version) !== 2) {
      return json({ error: 'Only fee-model v2 payments can be reconciled here.' }, 409);
    }

    if (!['pending_payment', 'payment_received'].includes(deal.status)) {
      return json({
        error: `Cannot reconcile a deal in ${deal.status} status.`,
      }, 409);
    }

    const paystackSecret = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!paystackSecret) {
      return json({ error: 'Payment verification service is unavailable' }, 503);
    }

    const verifyResponse = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(attempt.reference)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${paystackSecret}` },
      },
    );

    const verifyData = await verifyResponse.json();

    if (
      !verifyResponse.ok ||
      verifyData?.status !== true ||
      verifyData.data?.status !== 'success'
    ) {
      return json({
        success: false,
        message: 'Paystack has not confirmed a successful payment. Attempt remains unknown.',
        provider_message: verifyData?.message ?? null,
      }, 409);
    }

    const transaction = verifyData.data;
    const expectedMetadata = transaction.metadata;

    if (
      transaction.reference !== attempt.reference ||
      transaction.currency !== 'NGN' ||
      Number(transaction.amount) !== Number(attempt.amount_kobo) ||
      !Number.isSafeInteger(Number(transaction.amount)) ||
      expectedMetadata?.deal_id !== dealId ||
      expectedMetadata?.payment_type !== 'deal_payment' ||
      Number(expectedMetadata?.fee_model_version) !== 2
    ) {
      console.error('Reconciliation verification mismatch:', {
        dealId,
        reference: attempt.reference,
        currency: transaction.currency,
        amount: transaction.amount,
        metadata: expectedMetadata,
      });

      return json({
        error: 'Paystack transaction details do not match the saved payment attempt. Manual investigation is required.',
      }, 409);
    }

    // Send a signed internal charge.success event through the existing webhook.
    // That webhook independently verifies Paystack and performs the normal
    // deal transition, logging, and notifications.
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    if (!supabaseUrl) {
      return json({ error: 'Supabase URL is not configured' }, 503);
    }

    const payload = JSON.stringify({
      event: 'charge.success',
      data: transaction,
    });

    const signature = await signPayload(payload, paystackSecret);

    const webhookResponse = await fetch(
      `${supabaseUrl}/functions/v1/process-payment-webhook`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': signature,
        },
        body: payload,
      },
    );

    const webhookResult = await webhookResponse.json().catch(() => null);

    if (!webhookResponse.ok) {
      console.error('Internal payment webhook handoff failed:', webhookResult);
      return json({
        error: 'Paystack confirmed payment, but the existing payment webhook did not complete. The attempt remains available for investigation.',
        webhook_status: webhookResponse.status,
      }, 502);
    }

    // Confirm the webhook actually completed the deal transition.
    const { data: refreshedDeal, error: refreshedDealError } = await admin
      .from('deals')
      .select('status,paystack_reference')
      .eq('id', dealId)
      .single();

    if (refreshedDealError) throw refreshedDealError;

    const { data: refreshedAttempt, error: refreshedAttemptError } = await admin
      .from('deal_payment_attempts')
      .select('status')
      .eq('id', attempt.id)
      .single();

    if (refreshedAttemptError) throw refreshedAttemptError;

    if (
      refreshedDeal?.status !== 'payment_received' ||
      refreshedDeal?.paystack_reference !== attempt.reference ||
      refreshedAttempt?.status !== 'succeeded'
    ) {
      console.error('Webhook returned without completing reconciliation:', {
        dealId,
        dealStatus: refreshedDeal?.status,
        attemptStatus: refreshedAttempt?.status,
        webhookResult,
      });

      return json({
        error: 'Webhook handoff did not complete the expected payment state transition. Investigate before retrying.',
        deal_status: refreshedDeal?.status,
        attempt_status: refreshedAttempt?.status,
      }, 409);
    }

    await logAdminAction(
      admin,
      authData.user.id,
      'deal_payment_reconciled',
      dealId,
      'deal',
      {
        reference: attempt.reference,
        transaction_id: transaction.id,
        path: 'existing_payment_webhook',
      },
    );

    return json({
      success: true,
      reconciled: true,
      deal_id: dealId,
      reference: attempt.reference,
      message: 'Payment verified and reconciled through the existing webhook.',
    });
  } catch (error) {
    console.error('Deal payment reconciliation error:', error);
    return json({
      error: error instanceof Error ? error.message : String(error),
    }, 500);
  }
});
