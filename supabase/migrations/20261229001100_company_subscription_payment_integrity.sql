-- Paystack transaction identity and atomic subscription activation.

ALTER TABLE public.company_subscription_payments
  ADD COLUMN IF NOT EXISTS provider_transaction_id bigint;

CREATE UNIQUE INDEX IF NOT EXISTS company_subscription_payments_transaction_uidx
  ON public.company_subscription_payments(provider_transaction_id)
  WHERE provider_transaction_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.handova_activate_company_subscription(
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
  v_payment public.company_subscription_payments%ROWTYPE;
  v_subscription public.company_subscriptions%ROWTYPE;
  v_active public.company_subscriptions%ROWTYPE;
  v_subscription_id uuid;
  v_company_user_id uuid;
  v_start timestamptz;
  v_end timestamptz;
BEGIN
  IF p_reference IS NULL OR p_reference = ''
     OR p_transaction_id IS NULL OR p_transaction_id <= 0
     OR p_amount_kobo IS NULL OR p_amount_kobo <= 0 THEN
    RAISE EXCEPTION 'Invalid subscription payment details';
  END IF;

  -- Resolve IDs without row locks, then use the same lock order as
  -- automatic renewals: account advisory lock, subscription, payment.
  SELECT subscription_id
  INTO v_subscription_id
  FROM public.company_subscription_payments
  WHERE provider_reference = p_reference;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription payment reference not found';
  END IF;

  SELECT company_user_id
  INTO v_company_user_id
  FROM public.company_subscriptions
  WHERE id = v_subscription_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription record not found';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_company_user_id::text, 0)
  );

  SELECT *
  INTO v_subscription
  FROM public.company_subscriptions
  WHERE id = v_subscription_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription record no longer exists';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.company_subscription_payments
  WHERE provider_reference = p_reference
    AND subscription_id = v_subscription.id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription payment no longer matches its subscription';
  END IF;

  IF v_payment.status = 'successful' THEN
    IF v_payment.provider_transaction_id = p_transaction_id
       AND round(v_payment.amount * 100)::bigint = p_amount_kobo THEN
      RETURN jsonb_build_object(
        'completed', true,
        'already_processed', true,
        'subscription_id', v_subscription.id
      );
    END IF;
    RAISE EXCEPTION 'Payment was already completed with different transaction details';
  END IF;

  IF v_payment.status <> 'pending'
     OR v_subscription.status NOT IN ('pending', 'active') THEN
    RAISE EXCEPTION 'Subscription payment is not eligible for activation';
  END IF;

  IF round(v_payment.amount * 100)::bigint <> p_amount_kobo
     OR round(v_subscription.amount * 100)::bigint <> p_amount_kobo
     OR v_payment.currency <> 'NGN'
     OR v_subscription.currency <> 'NGN'
     OR v_payment.provider <> 'paystack'
     OR v_subscription.provider <> 'paystack' THEN
    RAISE EXCEPTION 'Verified payment amount or currency does not match the subscription';
  END IF;

  SELECT * INTO v_active
  FROM public.company_subscriptions
  WHERE company_user_id = v_subscription.company_user_id
    AND status = 'active'
    AND id <> v_subscription.id
  ORDER BY current_period_end DESC NULLS LAST
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'Another subscription is already active for this account';
  END IF;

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
    RAISE EXCEPTION 'Subscription payment changed during activation';
  END IF;

  UPDATE public.company_subscriptions
  SET status = 'active',
      current_period_start = v_start,
      current_period_end = v_end,
      cancelled_at = NULL,
      cancel_at_period_end = false,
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

REVOKE ALL ON FUNCTION public.handova_activate_company_subscription(text, bigint, bigint, timestamptz)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.handova_activate_company_subscription(text, bigint, bigint, timestamptz)
  TO service_role;
