-- Atomically record verified Paystack recurring subscription charges.
-- The webhook must verify the transaction with Paystack before calling this RPC.

CREATE OR REPLACE FUNCTION public.handova_complete_automatic_subscription_payment(
  p_subscription_code text,
  p_reference text,
  p_transaction_id bigint,
  p_amount_kobo bigint,
  p_paid_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_subscription public.company_subscriptions%ROWTYPE;
  v_subscription_id uuid;
  v_payment public.company_subscription_payments%ROWTYPE;
  v_expected_amount bigint;
  v_start timestamptz;
  v_end timestamptz;
  v_existing boolean := false;
BEGIN
  IF COALESCE(p_subscription_code, '') = ''
     OR COALESCE(p_reference, '') = ''
     OR p_transaction_id IS NULL OR p_transaction_id <= 0
     OR p_amount_kobo IS NULL OR p_amount_kobo <= 0 THEN
    RAISE EXCEPTION 'Invalid automatic subscription payment details';
  END IF;

  -- Resolve account identity before taking the account-level lock.
  SELECT *
  INTO v_subscription
  FROM public.company_subscriptions
  WHERE provider_subscription_code = p_subscription_code;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Automatic subscription code was not found';
  END IF;

  v_subscription_id := v_subscription.id;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_subscription.company_user_id::text, 0)
  );

  SELECT *
  INTO v_subscription
  FROM public.company_subscriptions
  WHERE id = v_subscription_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription record no longer exists';
  END IF;

  IF v_subscription.billing_method <> 'automatic'
     OR (v_subscription.auto_renew_enabled IS DISTINCT FROM true
         AND v_subscription.status = 'pending')
     OR v_subscription.provider <> 'paystack'
     OR v_subscription.currency <> 'NGN'
     OR v_subscription.status NOT IN ('pending', 'active', 'past_due', 'cancelled') THEN
    RAISE EXCEPTION 'Subscription is not eligible for automatic renewal';
  END IF;

  v_expected_amount := CASE
    WHEN v_subscription.plan_code = 'pro'
      AND v_subscription.billing_interval = 'monthly' THEN 950000
    WHEN v_subscription.plan_code = 'pro'
      AND v_subscription.billing_interval = 'yearly' THEN 9500000
    WHEN v_subscription.plan_code = 'pro_max'
      AND v_subscription.billing_interval = 'monthly' THEN 2450000
    WHEN v_subscription.plan_code = 'pro_max'
      AND v_subscription.billing_interval = 'yearly' THEN 24500000
    ELSE NULL
  END;

  IF v_expected_amount IS NULL OR p_amount_kobo <> v_expected_amount
     OR round(v_subscription.amount * 100)::bigint <> p_amount_kobo THEN
    RAISE EXCEPTION 'Recurring payment amount does not match the subscription price';
  END IF;

  -- Reject transaction IDs already assigned to another reference before
  -- inserting a new payment row. The unique index remains the final guard.
  IF EXISTS (
    SELECT 1
    FROM public.company_subscription_payments
    WHERE provider_transaction_id = p_transaction_id
      AND provider_reference <> p_reference
  ) THEN
    RAISE EXCEPTION 'Paystack transaction is already assigned to another payment';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.company_subscription_payments
  WHERE provider_reference = p_reference
  FOR UPDATE;

  IF FOUND THEN
    IF v_payment.subscription_id <> v_subscription.id
       OR v_payment.billing_method <> 'automatic'
       OR round(v_payment.amount * 100)::bigint <> p_amount_kobo THEN
      RAISE EXCEPTION 'Recurring payment reference is already assigned to different payment details';
    END IF;

    IF v_payment.status = 'successful'
       AND v_payment.provider_transaction_id = p_transaction_id THEN
      RETURN jsonb_build_object(
        'completed', true,
        'already_processed', true,
        'subscription_id', v_subscription.id
      );
    END IF;

    IF v_payment.status <> 'pending' THEN
      RAISE EXCEPTION 'Recurring payment is not pending';
    END IF;
  ELSE
    INSERT INTO public.company_subscription_payments (
      subscription_id,
      amount,
      currency,
      status,
      provider,
      provider_reference,
      provider_transaction_id,
      billing_method,
      paid_at,
      metadata
    )
    VALUES (
      v_subscription.id,
      v_expected_amount::numeric / 100,
      'NGN',
      'pending',
      'paystack',
      p_reference,
      p_transaction_id,
      'automatic',
      COALESCE(p_paid_at, now()),
      jsonb_build_object(
        'payment_type', 'company_subscription_renewal',
        'verified_by', 'paystack_transaction_verify'
      )
    )
    RETURNING * INTO v_payment;
  END IF;

  -- Extend from the existing period end, or from now for a first payment.
  -- A delayed webhook must not shift the billing cycle forward.
  v_start := GREATEST(
    COALESCE(v_subscription.current_period_end, p_paid_at, now()),
    COALESCE(p_paid_at, now())
  );

  IF v_subscription.billing_interval = 'monthly' THEN
    v_end := v_start + interval '1 month';
  ELSE
    v_end := v_start + interval '1 year';
  END IF;

  UPDATE public.company_subscription_payments
  SET status = 'successful',
      provider_transaction_id = p_transaction_id,
      paid_at = COALESCE(p_paid_at, now()),
      failure_reason = NULL,
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'verified_by', 'paystack_transaction_verify',
          'verified_at', now()
        )
  WHERE id = v_payment.id
    AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recurring payment changed during completion';
  END IF;

  -- A charge arriving after renewal was disabled must be recorded,
  -- but must not silently restore or extend subscription access.
  IF v_subscription.status = 'cancelled'
     OR v_subscription.auto_renew_enabled IS DISTINCT FROM true
     OR v_subscription.cancel_at_period_end IS TRUE THEN

    UPDATE public.company_subscription_payments
    SET metadata = COALESCE(metadata, '{}'::jsonb) ||
      jsonb_build_object(
        'manual_review_required', true,
        'manual_review_reason', 'Successful recurring charge received after renewal was disabled',
        'manual_review_recorded_at', now()
      )
    WHERE id = v_payment.id;

    RETURN jsonb_build_object(
      'completed', true,
      'already_processed', false,
      'requires_manual_review', true,
      'subscription_id', v_subscription.id
    );
  END IF;

  UPDATE public.company_subscriptions
  SET status = 'active',
      current_period_start = v_start,
      current_period_end = v_end,
      last_payment_at = COALESCE(p_paid_at, now()),
      next_payment_at = v_end,
      updated_at = now()
  WHERE id = v_subscription.id;

  RETURN jsonb_build_object(
    'completed', true,
    'already_processed', false,
    'subscription_id', v_subscription.id,
    'period_start', v_start,
    'period_end', v_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.handova_complete_automatic_subscription_payment(
  text, text, bigint, bigint, timestamptz
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.handova_complete_automatic_subscription_payment(
  text, text, bigint, bigint, timestamptz
) TO service_role;
