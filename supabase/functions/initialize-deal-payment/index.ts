import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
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

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabase = createAdminClient();
  let attemptId: string | null = null;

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
    const dealId = body?.deal_id;

    if (typeof dealId !== 'string' || !dealId.trim()) {
      return json({ error: 'A valid deal ID is required' }, 400);
    }

    const { data: deal, error: dealError } = await supabase
      .from('deals')
      .select('id,tenant_id,landlord_id,payout_company_id,status,fee_model_version,total_payable,payout_amount,paystack_reference')
      .eq('id', dealId)
      .single();

    if (dealError || !deal) return json({ error: 'Deal not found' }, 404);
    if (deal.tenant_id !== authData.user.id) {
      return json({ error: 'Only the tenant can pay for this deal' }, 403);
    }
    if (deal.status !== 'pending_payment' || Number(deal.fee_model_version) !== 2) {
      return json({ error: 'This deal is not eligible for this payment flow' }, 409);
    }

    // An installment proposal or accepted schedule must use the installment
    // payment flow, never the ordinary full-deal checkout.
    const { data: installmentPlan, error: installmentPlanError } = await supabase
      .from('deal_installment_plans')
      .select('id,status')
      .eq('deal_id', deal.id)
      .in('status', ['pending', 'active'])
      .limit(1)
      .maybeSingle();

    if (installmentPlanError) {
      console.error('Could not check installment plan:', installmentPlanError);
      return json({
        error: 'Payment eligibility could not be confirmed. Please try again.',
      }, 503);
    }

    if (installmentPlan) {
      return json({
        error: 'This deal has an installment proposal or active installment schedule. Use the installment payment flow instead.',
        installment_plan_status: installmentPlan.status,
      }, 409);
    }

    // Return an existing initialized checkout rather than creating another charge.
    const { data: existingAttempt, error: existingError } = await supabase
      .from('deal_payment_attempts')
      .select('id,reference,status,authorization_url,access_code')
      .eq('deal_id', deal.id)
      .in('status', ['initializing', 'initialized', 'unknown'])
      .maybeSingle();

    if (existingError) throw existingError;

    if (existingAttempt) {
      if (
        existingAttempt.status === 'initialized' &&
        existingAttempt.authorization_url &&
        existingAttempt.reference === deal.paystack_reference
      ) {
        return json({
          authorization_url: existingAttempt.authorization_url,
          access_code: existingAttempt.access_code,
          reference: existingAttempt.reference,
          reused: true,
        });
      }

      return json({
        error: 'A payment attempt is already in progress or needs reconciliation. Do not start another payment.',
        reference: existingAttempt.reference,
        status: existingAttempt.status,
      }, 409);
    }

    // An old reference without a matching attempt must never be overwritten.
    if (deal.paystack_reference) {
      return json({
        error: 'This deal has a payment reference without a matching attempt record. Reconciliation is required.',
      }, 409);
    }

    const totalNaira = Number(deal.total_payable);
    const payoutNaira = Number(deal.payout_amount);

    if (
      !Number.isFinite(totalNaira) ||
      !Number.isFinite(payoutNaira) ||
      totalNaira <= 0 ||
      payoutNaira <= 0 ||
      payoutNaira > totalNaira
    ) {
      return json({ error: 'Invalid deal payment calculation' }, 409);
    }

    const totalKobo = Math.round(totalNaira * 100);
    const payoutKobo = Math.round(payoutNaira * 100);
    const handovaChargeKobo = totalKobo - payoutKobo;

    if (
      !Number.isSafeInteger(totalKobo) ||
      !Number.isSafeInteger(payoutKobo) ||
      handovaChargeKobo < 0
    ) {
      return json({ error: 'Invalid payment split' }, 409);
    }

    let accountQuery = supabase
      .from('deal_paystack_subaccounts')
      .select('subaccount_code')
      .eq('verification_status', 'verified')
      .eq('currency', 'NGN');

    accountQuery = deal.payout_company_id
      ? accountQuery.eq('company_id', deal.payout_company_id)
      : accountQuery.eq('owner_user_id', deal.landlord_id);

    const { data: payoutAccount, error: payoutError } =
      await accountQuery.maybeSingle();

    if (payoutError || !payoutAccount?.subaccount_code) {
      return json({
        error: 'The property recipient has no verified Paystack split account. Payment is unavailable.',
      }, 409);
    }

    const secretKey = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!secretKey) return json({ error: 'Payment service is unavailable' }, 503);

    const { data: tenantData, error: tenantError } =
      await supabase.auth.admin.getUserById(deal.tenant_id);
    const email = tenantData?.user?.email;

    if (tenantError || !email) {
      return json({ error: 'Tenant email could not be verified' }, 409);
    }

    const reference = `HND_DEAL_${deal.id}_${crypto.randomUUID()}`;

    // Persist the attempt before contacting Paystack.
    const { data: attempt, error: attemptError } = await supabase
      .from('deal_payment_attempts')
      .insert({
        deal_id: deal.id,
        reference,
        status: 'initializing',
        amount_kobo: totalKobo,
        payout_kobo: payoutKobo,
        handova_charge_kobo: handovaChargeKobo,
        subaccount_code: payoutAccount.subaccount_code,
      })
      .select('id')
      .single();

    if (attemptError || !attempt) {
      console.error('Could not create payment attempt:', attemptError);
      return json({
        error: 'A payment attempt could not be reserved. Refresh and check payment status.',
      }, 409);
    }

    attemptId = attempt.id;

    // Reserve this exact reference on the deal before the external request.
    const { data: reservedRows, error: reserveError } = await supabase
      .from('deals')
      .update({ paystack_reference: reference })
      .eq('id', deal.id)
      .eq('tenant_id', authData.user.id)
      .eq('status', 'pending_payment')
      .is('paystack_reference', null)
      .select('id');

    if (reserveError) throw reserveError;

    if (!reservedRows?.length) {
      await supabase
        .from('deal_payment_attempts')
        .update({
          status: 'failed',
          failure_reason: 'Deal payment reference could not be reserved',
          updated_at: new Date().toISOString(),
        })
        .eq('id', attemptId);

      attemptId = null;
      return json({ error: 'Another payment attempt is already reserved for this deal.' }, 409);
    }

    const paystackResponse = await fetch(
      'https://api.paystack.co/transaction/initialize',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          amount: totalKobo,
          currency: 'NGN',
          reference,
          subaccount: payoutAccount.subaccount_code,
          transaction_charge: handovaChargeKobo,
          metadata: {
            deal_id: deal.id,
            payment_type: 'deal_payment',
            fee_model_version: 2,
          },
        }),
      },
    );

    const result = await paystackResponse.json();

    if (
      !paystackResponse.ok ||
      result?.status !== true ||
      !result?.data?.authorization_url
    ) {
      console.error('Paystack initialization response:', result);
      throw new Error('Paystack initialization could not be confirmed');
    }

    const { error: saveAttemptError } = await supabase
      .from('deal_payment_attempts')
      .update({
        status: 'initialized',
        authorization_url: result.data.authorization_url,
        access_code: result.data.access_code ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', attemptId)
      .eq('status', 'initializing');

    if (saveAttemptError) throw saveAttemptError;

    return json({
      authorization_url: result.data.authorization_url,
      access_code: result.data.access_code,
      reference,
    });
  } catch (error) {
    console.error('Deal payment initialization error:', error);

    // Preserve the attempt and reference. The external request may have
    // succeeded even if this function did not receive or save its response.
    if (attemptId) {
      const { error: markError } = await supabase
        .from('deal_payment_attempts')
        .update({
          status: 'unknown',
          failure_reason: error instanceof Error ? error.message : String(error),
          updated_at: new Date().toISOString(),
        })
        .eq('id', attemptId)
        .in('status', ['initializing', 'initialized']);

      if (markError) {
        console.error('Could not mark payment attempt as unknown:', markError);
      }
    }

    return json({
      error: 'Payment initialization could not be confirmed. Do not retry yet; payment status requires reconciliation.',
    }, 502);
  }
});
