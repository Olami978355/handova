-- Allow a tenant to make multiple partial payments against an installment.
-- Every reservation uses the actual requested amount and its proportional
-- Paystack split. Only verified successful payments reduce the balance.

DROP FUNCTION IF EXISTS public.handova_reserve_deal_installment_payment(uuid, text);

CREATE OR REPLACE FUNCTION public.handova_reserve_deal_installment_payment(
  p_installment_id uuid,
  p_reference text,
  p_amount_kobo bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_installment record;
  v_deal record;
  v_subaccount_code text;
  v_total_kobo bigint;
  v_previous_gross bigint;
  v_cumulative_gross bigint;
  v_previous_payout bigint;
  v_cumulative_payout bigint;
  v_payout_kobo bigint;
  v_charge_kobo bigint;
  v_remaining_kobo bigint;
  v_payment_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_reference IS NULL OR length(trim(p_reference)) < 10
     OR length(p_reference) > 100 THEN
    RAISE EXCEPTION 'A valid payment reference is required';
  END IF;

  IF p_amount_kobo IS NULL OR p_amount_kobo <= 0 THEN
    RAISE EXCEPTION 'Enter a valid payment amount';
  END IF;

  -- Serialize reservations and completions for this installment.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_installment_id::text, 0));

  SELECT
    i.id AS installment_id,
    i.plan_id,
    i.installment_number,
    i.amount AS installment_amount,
    i.amount_paid,
    i.status AS installment_status,
    p.deal_id,
    p.status AS plan_status,
    p.buyer_user_id,
    p.seller_user_id,
    p.total_amount AS plan_total
  INTO v_installment
  FROM public.deal_installments i
  JOIN public.deal_installment_plans p ON p.id = i.plan_id
  WHERE i.id = p_installment_id
  FOR UPDATE OF i, p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Installment not found';
  END IF;

  IF v_installment.buyer_user_id <> v_user_id THEN
    RAISE EXCEPTION 'Only the deal tenant can make this payment';
  END IF;

  IF v_installment.plan_status <> 'active' THEN
    RAISE EXCEPTION 'The installment plan is not active';
  END IF;

  IF v_installment.installment_status IN ('paid', 'waived') THEN
    RAISE EXCEPTION 'This installment is already settled';
  END IF;

  SELECT id, tenant_id, landlord_id, payout_company_id, status,
         fee_model_version, total_payable, payout_amount
  INTO v_deal
  FROM public.deals
  WHERE id = v_installment.deal_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Related deal not found';
  END IF;

  IF v_deal.tenant_id <> v_user_id
     OR v_deal.tenant_id <> v_installment.buyer_user_id
     OR v_deal.landlord_id <> v_installment.seller_user_id THEN
    RAISE EXCEPTION 'Installment parties do not match the deal';
  END IF;

  IF v_deal.status::text <> 'pending_payment'
     OR v_deal.fee_model_version <> 2 THEN
    RAISE EXCEPTION 'Deal is not eligible for installment payment';
  END IF;

  -- Only one unresolved Paystack checkout is allowed per deal.
  IF EXISTS (
    SELECT 1
    FROM public.deal_installment_payments ip
    JOIN public.deal_installments i ON i.id = ip.installment_id
    JOIN public.deal_installment_plans p ON p.id = i.plan_id
    WHERE p.deal_id = v_deal.id
      AND ip.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'Another installment payment is awaiting confirmation';
  END IF;

  v_remaining_kobo :=
    round((v_installment.installment_amount - v_installment.amount_paid) * 100)::bigint;

  IF v_remaining_kobo <= 0 THEN
    RAISE EXCEPTION 'This installment has no outstanding balance';
  END IF;

  IF p_amount_kobo > v_remaining_kobo THEN
    RAISE EXCEPTION 'Payment exceeds the outstanding installment balance';
  END IF;

  v_total_kobo := round(v_deal.total_payable * 100)::bigint;

  IF v_total_kobo <= 0
     OR v_deal.payout_amount IS NULL
     OR v_deal.payout_amount <= 0
     OR v_deal.payout_amount > v_deal.total_payable THEN
    RAISE EXCEPTION 'Deal payment snapshots are invalid';
  END IF;

  -- Allocate the split cumulatively to prevent rounding drift.
  SELECT coalesce(sum(coalesce(amount_kobo, round(amount * 100)::bigint)), 0)
  INTO v_previous_gross
  FROM public.deal_installment_payments ip
  JOIN public.deal_installments i ON i.id = ip.installment_id
  JOIN public.deal_installment_plans p ON p.id = i.plan_id
  WHERE p.deal_id = v_deal.id
    AND ip.status = 'successful'
    AND lower(coalesce(ip.provider, '')) = 'paystack';

  v_cumulative_gross := v_previous_gross + p_amount_kobo;

  IF v_cumulative_gross > v_total_kobo THEN
    RAISE EXCEPTION 'Payment exceeds the remaining Paystack payment allocation';
  END IF;

  v_previous_payout := floor(
    v_previous_gross::numeric * round(v_deal.payout_amount * 100)::bigint
    / v_total_kobo
  )::bigint;

  v_cumulative_payout := CASE
    WHEN v_cumulative_gross = v_total_kobo
      THEN round(v_deal.payout_amount * 100)::bigint
    ELSE floor(
      v_cumulative_gross::numeric
      * round(v_deal.payout_amount * 100)::bigint
      / v_total_kobo
    )::bigint
  END;

  v_payout_kobo := v_cumulative_payout - v_previous_payout;
  v_charge_kobo := p_amount_kobo - v_payout_kobo;

  IF v_payout_kobo <= 0 OR v_charge_kobo < 0 THEN
    RAISE EXCEPTION 'Payment amount is too small for a valid split';
  END IF;

  IF v_deal.payout_company_id IS NOT NULL THEN
    SELECT subaccount_code INTO v_subaccount_code
    FROM public.deal_paystack_subaccounts
    WHERE company_id = v_deal.payout_company_id
      AND currency = 'NGN'
      AND verification_status = 'verified';
  ELSE
    SELECT subaccount_code INTO v_subaccount_code
    FROM public.deal_paystack_subaccounts
    WHERE owner_user_id = v_deal.landlord_id
      AND currency = 'NGN'
      AND verification_status = 'verified';
  END IF;

  IF v_subaccount_code IS NULL THEN
    RAISE EXCEPTION 'Recipient has no verified Paystack split account';
  END IF;

  INSERT INTO public.deal_installment_payments (
    installment_id,
    amount,
    currency,
    status,
    provider,
    provider_reference,
    amount_kobo,
    payout_kobo,
    handova_charge_kobo,
    subaccount_code,
    metadata
  )
  VALUES (
    p_installment_id,
    p_amount_kobo::numeric / 100,
    'NGN',
    'pending',
    'paystack',
    p_reference,
    p_amount_kobo,
    v_payout_kobo,
    v_charge_kobo,
    v_subaccount_code,
    jsonb_build_object(
      'payment_type', 'deal_installment_payment',
      'deal_id', v_deal.id,
      'plan_id', v_installment.plan_id,
      'installment_number', v_installment.installment_number,
      'fee_model_version', 2
    )
  )
  RETURNING id INTO v_payment_id;

  RETURN jsonb_build_object(
    'payment_id', v_payment_id,
    'reference', p_reference,
    'amount_kobo', p_amount_kobo,
    'payout_kobo', v_payout_kobo,
    'handova_charge_kobo', v_charge_kobo,
    'subaccount_code', v_subaccount_code,
    'deal_id', v_deal.id,
    'installment_id', p_installment_id,
    'remaining_before_kobo', v_remaining_kobo,
    'remaining_after_confirmation_kobo', v_remaining_kobo - p_amount_kobo
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.handova_reserve_deal_installment_payment(uuid, text, bigint)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
  public.handova_reserve_deal_installment_payment(uuid, text, bigint)
TO authenticated;
