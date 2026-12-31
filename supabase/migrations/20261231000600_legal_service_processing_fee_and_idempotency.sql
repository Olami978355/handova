
ALTER TABLE public.legal_service_payments
  ADD COLUMN IF NOT EXISTS processing_fee_ngn numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS authorization_url text;

CREATE UNIQUE INDEX IF NOT EXISTS legal_service_payments_one_live_per_engagement
  ON public.legal_service_payments(engagement_id)
  WHERE status IN ('pending', 'successful');

CREATE OR REPLACE FUNCTION public.complete_legal_service_payment(
  p_reference text,
  p_transaction_id bigint,
  p_subaccount_code text,
  p_split_subaccount_kobo bigint,
  p_split_integration_kobo bigint,
  p_split_paystack_kobo bigint,
  p_paystack_fee_kobo bigint,
  p_processing_fee_kobo bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.legal_service_payments%rowtype;
BEGIN
  SELECT * INTO v_payment
  FROM public.legal_service_payments
  WHERE paystack_reference = p_reference
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Legal-service payment not found';
  END IF;

  IF v_payment.status = 'successful' THEN
    RETURN true;
  END IF;

  IF v_payment.status <> 'pending'
     OR p_transaction_id <= 0
     OR p_subaccount_code <> v_payment.subaccount_code
     OR p_split_subaccount_kobo <> round(v_payment.lawyer_fee_ngn * 100)::bigint
     OR p_split_integration_kobo <> round(v_payment.platform_fee_ngn * 100)::bigint
     OR p_split_paystack_kobo <> round(v_payment.processing_fee_ngn * 100)::bigint
     OR p_paystack_fee_kobo <> p_processing_fee_kobo
     OR p_split_subaccount_kobo + p_split_integration_kobo + p_split_paystack_kobo
        <> v_payment.amount_kobo THEN
    RAISE EXCEPTION 'Legal-service payment split does not match saved payment';
  END IF;

  UPDATE public.legal_service_payments
  SET status = 'successful',
      paystack_transaction_id = p_transaction_id,
      updated_at = now()
  WHERE id = v_payment.id AND status = 'pending';

  UPDATE public.legal_engagements
  SET status = 'active', updated_at = now()
  WHERE id = v_payment.engagement_id
    AND status = 'awaiting_payment';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Engagement is not awaiting payment';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_legal_service_payment(
  text, bigint, text, bigint, bigint, bigint, bigint, bigint
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.complete_legal_service_payment(
  text, bigint, text, bigint, bigint, bigint, bigint, bigint
) TO service_role;

REVOKE ALL ON TABLE public.legal_service_payments FROM anon, authenticated;
GRANT ALL ON TABLE public.legal_service_payments TO service_role;
