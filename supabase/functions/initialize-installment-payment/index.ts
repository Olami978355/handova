import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient, createSupabaseClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const supabase = createAdminClient();

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return json({ error: 'Authentication required' }, 401);
    }

    const { data: authData, error: authError } =
      await supabase.auth.getUser(authHeader.slice(7));

    if (authError || !authData.user) {
      return json({ error: 'Authentication failed' }, 401);
    }

    const body = await req.json();
    const installmentId = body?.installment_id;

    if (
      typeof installmentId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installmentId)
    ) {
      return json({ error: 'A valid installment ID is required' }, 400);
    }

    const requestedAmount = Number(body?.amount);

    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 ||
        Math.abs(requestedAmount * 100 - Math.round(requestedAmount * 100)) > 0.000001) {
      return json({ error: 'Enter a valid payment amount in naira.' }, 400);
    }

    const amountKoboRequested = Math.round(requestedAmount * 100);

    const find = async (table: string, column: string, id: string) => {
      const { data, error } = await supabase.from(table).select(column).eq('id', id).maybeSingle();
      if (error) throw error;
      return data as any;
    };
    const item = await find('deal_installments', 'plan_id', installmentId);
    const plan = item && await find('deal_installment_plans', 'deal_id', item.plan_id);
    const owned = plan && await find('deals', 'tenant_id', plan.deal_id);
    if (owned?.tenant_id !== authData.user.id) {
      return json({ error: 'Installment not found' }, 404);
    }

    const secretKey = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!secretKey) {
      return json({ error: 'Payment service is unavailable' }, 503);
    }

    const reference = `HND_INST_${crypto.randomUUID()}`;

    const { data: reservation, error: reservationError } =
      await createSupabaseClient(req).rpc('handova_reserve_deal_installment_payment', {
        p_installment_id: installmentId,
        p_reference: reference,
        p_amount_kobo: amountKoboRequested,
      });

    if (reservationError || !reservation) {
      console.error('Installment reservation failed:', reservationError);
      return json({
        error: reservationError?.message ||
          'This installment could not be reserved for payment.',
      }, 409);
    }

    const amountKobo = Number(reservation.amount_kobo);
    const payoutKobo = Number(reservation.payout_kobo);
    const handovaChargeKobo = Number(reservation.handova_charge_kobo);
    const subaccountCode = reservation.subaccount_code;

    if (
      !Number.isSafeInteger(amountKobo) ||
      amountKobo !== amountKoboRequested ||
      !Number.isSafeInteger(payoutKobo) ||
      !Number.isSafeInteger(handovaChargeKobo) ||
      amountKobo <= 0 ||
      payoutKobo <= 0 ||
      handovaChargeKobo < 0 ||
      payoutKobo + handovaChargeKobo !== amountKobo ||
      typeof subaccountCode !== 'string' ||
      !subaccountCode.trim()
    ) {
      console.error('Invalid reserved installment split:', reservation);
      return json({
        error: 'The reserved payment split is invalid. Reconciliation is required.',
        reference,
      }, 409);
    }

    const { data: deal, error: dealError } = await supabase
      .from('deals')
      .select('id,tenant_id,properties(title)')
      .eq('id', reservation.deal_id)
      .single();

    if (dealError || !deal || deal.tenant_id !== authData.user.id) {
      console.error('Installment deal lookup failed:', dealError);
      return json({
        error: 'The related deal could not be verified. Reconciliation is required.',
        reference,
      }, 409);
    }

    const { data: tenantData, error: tenantError } =
      await supabase.auth.admin.getUserById(deal.tenant_id);

    const email = tenantData?.user?.email;
    if (tenantError || !email) {
      console.error('Tenant email lookup failed:', tenantError);
      await supabase
        .from('deal_installment_payments')
        .update({
          status: 'failed',
          failure_reason: 'Tenant email could not be verified before Paystack initialization',
        })
        .eq('provider_reference', reference)
        .eq('status', 'pending');

      return json({ error: 'Tenant email could not be verified' }, 409);
    }

    let paystackResponse: Response;

    try {
      paystackResponse = await fetch(
        'https://api.paystack.co/transaction/initialize',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${secretKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email,
            amount: amountKobo,
            currency: 'NGN',
            reference,
            subaccount: subaccountCode,
            transaction_charge: handovaChargeKobo,
            metadata: {
              deal_id: deal.id,
              installment_id: reservation.installment_id,
              installment_payment_id: reservation.payment_id,
              payment_type: 'deal_installment_payment',
              fee_model_version: 2,
            },
          }),
        },
      );
    } catch (networkError) {
      // The request may have reached Paystack. Keep the reservation pending.
      console.error('Paystack initialization outcome is unknown:', networkError);
      return json({
        error: 'Payment initialization could not be confirmed. Do not retry yet; this payment requires reconciliation.',
        reference,
        status: 'reconciliation_required',
      }, 503);
    }

    const result = await paystackResponse.json().catch(() => null);

    if (
      !paystackResponse.ok ||
      result?.status !== true ||
      !result?.data?.authorization_url
    ) {
      console.error('Paystack rejected installment initialization:', result);

      const { error: failError } = await supabase
        .from('deal_installment_payments')
        .update({
          status: 'failed',
          failure_reason: String(
            result?.message || 'Paystack rejected payment initialization',
          ).slice(0, 500),
        })
        .eq('provider_reference', reference)
        .eq('status', 'pending');

      if (failError) {
        console.error('Could not mark rejected initialization failed:', failError);
        return json({
          error: 'Paystack rejected initialization, but the reservation needs reconciliation.',
          reference,
        }, 503);
      }

      return json({
        error: result?.message || 'Paystack could not initialize this payment.',
      }, 502);
    }

    const { data: existingPayment, error: metadataReadError } = await supabase
      .from('deal_installment_payments')
      .select('metadata')
      .eq('id', reservation.payment_id)
      .eq('status', 'pending')
      .single();

    if (metadataReadError || !existingPayment) {
      console.error('Could not read installment reservation metadata:', metadataReadError);
      return json({
        error: 'Checkout was initialized but reservation metadata could not be read. Reconciliation is required.',
        reference,
        status: 'reconciliation_required',
      }, 503);
    }

    const { error: saveError } = await supabase
      .from('deal_installment_payments')
      .update({
        metadata: {
          ...(existingPayment.metadata ?? {}),
          payment_type: 'deal_installment_payment',
          deal_id: deal.id,
          installment_id: reservation.installment_id,
          installment_payment_id: reservation.payment_id,
          installment_number: reservation.installment_number ?? null,
          fee_model_version: 2,
          authorization_url: result.data.authorization_url,
          access_code: result.data.access_code ?? null,
          checkout_initialized_at: new Date().toISOString(),
        },
      })
      .eq('id', reservation.payment_id)
      .eq('status', 'pending');

    if (saveError) {
      // Paystack has already initialized this reference. Never create another.
      console.error('Could not save Paystack checkout details:', saveError);
      return json({
        error: 'Checkout was initialized but could not be saved. Use the reference for reconciliation; do not start another payment.',
        reference,
        status: 'reconciliation_required',
      }, 503);
    }

    return json({
      authorization_url: result.data.authorization_url,
      access_code: result.data.access_code,
      reference,
      amount_kobo: amountKobo,
      reused: false,
    });
  } catch (error) {
    console.error('Installment payment initialization error:', error);
    return json({
      error: error instanceof Error
        ? error.message
        : 'Installment payment could not be initialized.',
    }, 500);
  }
});
