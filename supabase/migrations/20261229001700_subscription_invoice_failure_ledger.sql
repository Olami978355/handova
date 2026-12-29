-- Track Paystack subscription invoices independently of transaction references.
ALTER TABLE public.company_subscription_payments
  ADD COLUMN IF NOT EXISTS provider_invoice_code text;

CREATE UNIQUE INDEX IF NOT EXISTS
  company_subscription_payments_invoice_code_uidx
ON public.company_subscription_payments(provider_invoice_code)
WHERE provider_invoice_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.handova_record_failed_subscription_invoice(
  p_subscription_code text,
  p_invoice_code text,
  p_amount_kobo bigint,
  p_reason text,
  p_invoice_data jsonb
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
BEGIN
  IF COALESCE(p_subscription_code, '') = ''
     OR COALESCE(p_invoice_code, '') = ''
     OR p_amount_kobo IS NULL OR p_amount_kobo <= 0 THEN
    RAISE EXCEPTION 'Invalid failed subscription invoice details';
  END IF;

  SELECT *
  INTO v_subscription
  FROM public.company_subscriptions
  WHERE provider_subscription_code = p_subscription_code;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription code was not found';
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
     OR v_subscription.provider <> 'paystack'
     OR v_subscription.currency <> 'NGN'
     OR v_subscription.status NOT IN ('active', 'past_due', 'cancelled') THEN
    RAISE EXCEPTION 'Subscription is not eligible for failed invoice recording';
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

  IF v_expected_amount IS NULL
     OR p_amount_kobo <> v_expected_amount
     OR round(v_subscription.amount * 100)::bigint <> p_amount_kobo THEN
    RAISE EXCEPTION 'Failed invoice amount does not match subscription price';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.company_subscription_payments
  WHERE provider_invoice_code = p_invoice_code
  FOR UPDATE;

  IF FOUND THEN
    IF v_payment.subscription_id <> v_subscription.id
       OR v_payment.billing_method <> 'automatic'
       OR round(v_payment.amount * 100)::bigint <> p_amount_kobo THEN
      RAISE EXCEPTION 'Invoice code is already assigned to different payment details';
    END IF;

    RETURN jsonb_build_object(
      'recorded', true,
      'already_processed', true,
      'subscription_id', v_subscription.id,
      'payment_id', v_payment.id
    );
  END IF;

  INSERT INTO public.company_subscription_payments (
    subscription_id,
    amount,
    currency,
    status,
    provider,
    billing_method,
    provider_invoice_code,
    failure_reason,
    metadata
  )
  VALUES (
    v_subscription.id,
    p_amount_kobo::numeric / 100,
    'NGN',
    'failed',
    'paystack',
    'automatic',
    p_invoice_code,
    LEFT(COALESCE(p_reason, 'Paystack subscription invoice payment failed'), 500),
    jsonb_build_object(
      'payment_type', 'company_subscription_renewal',
      'invoice_code', p_invoice_code,
      'invoice_data', jsonb_build_object(
        'invoice_code', p_invoice_data -> 'invoice_code',
        'amount', p_invoice_data -> 'amount',
        'description', p_invoice_data -> 'description',
        'period_start', p_invoice_data -> 'period_start',
        'period_end', p_invoice_data -> 'period_end',
        'status', p_invoice_data -> 'status',
        'created_at', p_invoice_data -> 'created_at'
      ),
      'recorded_by', 'paystack_invoice_payment_failed'
    )
  )
  RETURNING * INTO v_payment;

  -- A failed renewal must not remove access during an already-paid period.
  -- This also prevents a delayed failure event from downgrading a subscription
  -- whose successful renewal has already extended current_period_end.
  IF v_subscription.status = 'active'
     AND (
       v_subscription.current_period_end IS NULL
       OR v_subscription.current_period_end <= now()
     ) THEN
    UPDATE public.company_subscriptions
    SET status = 'past_due',
        updated_at = now()
    WHERE id = v_subscription.id
      AND status = 'active'
      AND (
        current_period_end IS NULL
        OR current_period_end <= now()
      );
  END IF;

  RETURN jsonb_build_object(
    'recorded', true,
    'already_processed', false,
    'subscription_id', v_subscription.id,
    'payment_id', v_payment.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.handova_record_failed_subscription_invoice(
  text, text, bigint, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.handova_record_failed_subscription_invoice(
  text, text, bigint, text, jsonb
) TO service_role;
