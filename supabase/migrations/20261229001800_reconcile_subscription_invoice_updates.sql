-- Reconcile final Paystack invoice status against verified renewal payments.
ALTER TABLE public.company_subscription_payments
  ADD COLUMN IF NOT EXISTS provider_invoice_status text,
  ADD COLUMN IF NOT EXISTS provider_invoice_updated_at timestamptz;

CREATE OR REPLACE FUNCTION public.handova_reconcile_subscription_invoice_update(
  p_subscription_code text,
  p_invoice_code text,
  p_invoice_status text,
  p_amount_kobo bigint,
  p_transaction_reference text,
  p_paid_at timestamptz,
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
  v_verified_payment_id uuid;
BEGIN
  IF COALESCE(p_subscription_code, '') = ''
     OR COALESCE(p_invoice_code, '') = ''
     OR COALESCE(p_invoice_status, '') NOT IN (
       'success', 'attention', 'failed', 'pending', 'processing', 'cancelled'
     )
     OR p_amount_kobo IS NULL OR p_amount_kobo <= 0 THEN
    RAISE EXCEPTION 'Invalid subscription invoice update details';
  END IF;

  SELECT *
  INTO v_subscription
  FROM public.company_subscriptions
  WHERE provider_subscription_code = p_subscription_code;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription code was not found for invoice update';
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

  SELECT *
  INTO v_payment
  FROM public.company_subscription_payments
  WHERE provider_invoice_code = p_invoice_code
  FOR UPDATE;

  -- A successful invoice may have no failure-ledger row.
  -- Its verified charge is already handled by charge.success.
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'reconciled', false,
      'invoice_record_found', false
    );
  END IF;

  IF v_payment.subscription_id <> v_subscription.id
     OR v_payment.billing_method <> 'automatic'
     OR round(v_payment.amount * 100)::bigint <> p_amount_kobo THEN
    RAISE EXCEPTION 'Invoice update does not match its recorded failure';
  END IF;

  -- A delayed failure/attention event must never downgrade a settled invoice.
  IF v_payment.provider_invoice_status = 'success'
     AND p_invoice_status <> 'success' THEN
    RETURN jsonb_build_object(
      'reconciled', true,
      'already_processed', true,
      'invoice_record_found', true,
      'invoice_status', 'success'
    );
  END IF;

  IF p_invoice_status = 'success' THEN
    IF COALESCE(p_transaction_reference, '') = '' THEN
      RAISE EXCEPTION 'Successful invoice update is missing its transaction reference';
    END IF;

    SELECT id
    INTO v_verified_payment_id
    FROM public.company_subscription_payments
    WHERE subscription_id = v_subscription.id
      AND provider_reference = p_transaction_reference
      AND billing_method = 'automatic'
      AND status = 'successful'
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice reports success but no verified renewal payment exists';
    END IF;
  END IF;

  UPDATE public.company_subscription_payments
  SET provider_invoice_status = p_invoice_status,
      provider_invoice_updated_at = now(),
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'invoice_update', jsonb_build_object(
            'status', p_invoice_status,
            'transaction_reference', p_transaction_reference,
            'paid_at', p_paid_at,
            'description', p_invoice_data -> 'description',
            'updated_at', now()
          )
        )
  WHERE id = v_payment.id;

  RETURN jsonb_build_object(
    'reconciled', true,
    'invoice_record_found', true,
    'invoice_status', p_invoice_status,
    'verified_payment_id', v_verified_payment_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.handova_reconcile_subscription_invoice_update(
  text, text, text, bigint, text, timestamptz, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.handova_reconcile_subscription_invoice_update(
  text, text, text, bigint, text, timestamptz, jsonb
) TO service_role;
