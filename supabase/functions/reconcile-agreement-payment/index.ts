import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  createSupabaseClient,
  createAdminClient,
} from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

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

    const body = await req.json();
    const dealId = typeof body?.deal_id === 'string'
      ? body.deal_id.trim()
      : '';

    if (!dealId) {
      return json({ error: 'A valid deal_id is required' }, 400);
    }

    const userId = authData.user.id;

    const { data: successful, error: successfulError } = await admin
      .from('agreement_payments')
      .select('id,status,provider_reference,provider_transaction_id,generated_at')
      .eq('deal_id', dealId)
      .eq('requested_by', userId)
      .eq('status', 'succeeded')
      .maybeSingle();

    if (successfulError) throw successfulError;

    if (successful) {
      return json({
        success: true,
        reconciled: true,
        already_processed: true,
        already_generated: Boolean(successful.generated_at),
        payment_id: successful.id,
        reference: successful.provider_reference,
      });
    }

    const { data: payment, error: paymentError } = await admin
      .from('agreement_payments')
      .select('id,deal_id,requested_by,amount_kobo,currency,status,provider,provider_reference')
      .eq('deal_id', dealId)
      .eq('requested_by', userId)
      .in('status', ['initializing', 'initialized', 'unknown'])
      .maybeSingle();

    if (paymentError) throw paymentError;

    if (!payment) {
      return json({
        error: 'No outstanding agreement payment was found for this account and deal.',
      }, 404);
    }

    if (
      payment.provider !== 'paystack' ||
      payment.currency !== 'NGN' ||
      Number(payment.amount_kobo) !== 1000000 ||
      !payment.provider_reference
    ) {
      return json({
        error: 'The saved agreement payment reservation is invalid. Manual investigation is required.',
      }, 409);
    }

    const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!secret) {
      return json({ error: 'Payment verification is unavailable.' }, 503);
    }

    const verifyResponse = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(payment.provider_reference)}`,
      {
        headers: { Authorization: `Bearer ${secret}` },
      },
    );

    const verifyResult = await verifyResponse.json().catch(() => null);

    if (!verifyResponse.ok || verifyResult?.status !== true || !verifyResult?.data) {
      return json({
        error: 'Paystack has not confirmed this payment yet. Do not start another checkout.',
        status: 'pending_confirmation',
      }, 409);
    }

    const transaction = verifyResult.data;
    const metadata = transaction.metadata || {};
    const transactionId = Number(transaction.id);
    const amount = Number(transaction.amount);
    const fees = transaction.fees == null ? null : Number(transaction.fees);

    if (transaction.status !== 'success') {
      return json({
        error: 'Paystack has not confirmed a successful payment. You can retry reconciliation later.',
        status: 'pending_confirmation',
      }, 409);
    }

    if (
      transaction.reference !== payment.provider_reference ||
      transaction.currency !== 'NGN' ||
      !Number.isSafeInteger(transactionId) ||
      transactionId <= 0 ||
      !Number.isSafeInteger(amount) ||
      amount < 1000000 ||
      metadata.payment_type !== 'agreement_payment' ||
      metadata.agreement_payment_id !== payment.id ||
      metadata.deal_id !== dealId ||
      metadata.requested_by !== userId ||
      Number(metadata.requested_amount) !== 1000000 ||
      (fees !== null &&
        (!Number.isSafeInteger(fees) || fees < 0 || amount !== 1000000 + fees))
    ) {
      console.error('Agreement payment reconciliation mismatch:', {
        paymentId: payment.id,
        reference: payment.provider_reference,
        transactionId,
        amount,
        currency: transaction.currency,
        metadata,
      });

      return json({
        error: 'Paystack transaction does not match the saved agreement payment. Manual investigation is required.',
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

    const signature = await signPayload(payload, secret);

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
      console.error('Agreement payment webhook handoff failed:', webhookResult);
      return json({
        error: 'Paystack confirmed payment, but payment recording did not finish. Retry reconciliation; do not pay again.',
        webhook_status: webhookResponse.status,
      }, 502);
    }

    const { data: refreshed, error: refreshedError } = await admin
      .from('agreement_payments')
      .select('id,status,provider_reference,provider_transaction_id,generated_at')
      .eq('id', payment.id)
      .single();

    if (refreshedError) throw refreshedError;

    if (
      refreshed.status !== 'succeeded' ||
      refreshed.provider_reference !== payment.provider_reference ||
      Number(refreshed.provider_transaction_id) !== transactionId
    ) {
      console.error('Agreement webhook did not complete expected state:', {
        paymentId: payment.id,
        refreshed,
        webhookResult,
      });

      return json({
        error: 'Payment was verified, but the agreement payment record was not completed. Retry reconciliation.',
      }, 409);
    }

    return json({
      success: true,
      reconciled: true,
      already_generated: Boolean(refreshed.generated_at),
      payment_id: refreshed.id,
      reference: refreshed.provider_reference,
    });
  } catch (error) {
    console.error('Agreement payment reconciliation error:', error);
    return json({
      error: error instanceof Error ? error.message : 'Reconciliation failed',
    }, 500);
  }
});
