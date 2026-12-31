
-- Proposal-first legal service payments.
-- No engagement becomes active until Paystack split settlement is verified.

ALTER TABLE public.legal_engagements
  DROP CONSTRAINT IF EXISTS legal_engagements_status_check;

ALTER TABLE public.legal_engagements
  ADD CONSTRAINT legal_engagements_status_check
  CHECK (status IN (
    'awaiting_payment',
    'active',
    'completion_submitted',
    'completed',
    'cancelled',
    'disputed'
  ));

CREATE TABLE IF NOT EXISTS public.legal_service_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id uuid NOT NULL REFERENCES public.legal_service_offers(id),
  engagement_id uuid NOT NULL REFERENCES public.legal_engagements(id),
  client_id uuid NOT NULL REFERENCES auth.users(id),
  lawyer_id uuid NOT NULL REFERENCES auth.users(id),
  lawyer_fee_ngn numeric(14,2) NOT NULL CHECK (lawyer_fee_ngn > 0),
  platform_fee_ngn numeric(14,2) NOT NULL CHECK (platform_fee_ngn >= 100 AND platform_fee_ngn <= 5000),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  paystack_reference text NOT NULL UNIQUE,
  paystack_transaction_id bigint,
  subaccount_code text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'successful', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS legal_service_payments_engagement_idx
  ON public.legal_service_payments(engagement_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS legal_service_payments_one_successful_offer
  ON public.legal_service_payments(offer_id)
  WHERE status = 'successful';

ALTER TABLE public.legal_service_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legal_service_payments FROM anon, authenticated;
GRANT ALL ON public.legal_service_payments TO service_role;

-- Accepting a proposal records agreement to its terms but does not activate
-- the engagement. Payment confirmation activates it separately.
CREATE OR REPLACE FUNCTION public.accept_legal_service_offer(p_offer_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_offer public.legal_service_offers%rowtype;
  v_request public.legal_service_requests%rowtype;
  v_engagement_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT r.* INTO v_request
  FROM public.legal_service_requests r
  JOIN public.legal_service_offers o ON o.request_id = r.id
  WHERE o.id = p_offer_id
  FOR UPDATE OF r;

  IF NOT FOUND OR v_request.client_id <> auth.uid() THEN
    RAISE EXCEPTION 'Proposal not found or you are not authorized to accept it';
  END IF;

  SELECT * INTO v_offer
  FROM public.legal_service_offers
  WHERE id = p_offer_id AND request_id = v_request.id
  FOR UPDATE;

  IF NOT FOUND
     OR v_request.status <> 'proposal_received'
     OR v_offer.status <> 'pending'
     OR v_offer.lawyer_id <> v_request.lawyer_id THEN
    RAISE EXCEPTION 'This proposal is no longer available';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.lawyer_verifications lv
    WHERE lv.user_id = v_request.lawyer_id AND lv.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'Lawyer is no longer approved';
  END IF;

  UPDATE public.legal_service_offers
  SET status = 'accepted', updated_at = now()
  WHERE id = p_offer_id AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proposal has already been processed';
  END IF;

  INSERT INTO public.legal_engagements (
    request_id, offer_id, client_id, lawyer_id,
    agreed_scope, agreed_fee_ngn, delivery_days, status
  )
  VALUES (
    v_request.id, v_offer.id, v_request.client_id, v_request.lawyer_id,
    v_offer.scope_of_work, v_offer.fee_ngn, v_offer.delivery_days,
    'awaiting_payment'
  )
  RETURNING id INTO v_engagement_id;

  UPDATE public.legal_service_requests
  SET status = 'engaged', updated_at = now()
  WHERE id = v_request.id;

  RETURN v_engagement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_legal_service_offer(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.accept_legal_service_offer(uuid) TO authenticated;

-- Only the server-side webhook can complete a legal-service payment.
CREATE OR REPLACE FUNCTION public.complete_legal_service_payment(
  p_reference text,
  p_transaction_id bigint,
  p_subaccount_code text,
  p_split_subaccount_kobo bigint,
  p_split_integration_kobo bigint,
  p_split_paystack_kobo bigint,
  p_paystack_fee_kobo bigint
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
     OR p_split_integration_kobo + p_split_paystack_kobo
        <> round(v_payment.platform_fee_ngn * 100)::bigint
     OR p_split_paystack_kobo <> p_paystack_fee_kobo
     OR p_split_subaccount_kobo + p_split_integration_kobo + p_split_paystack_kobo
        <> v_payment.amount_kobo THEN
    RAISE EXCEPTION 'Legal-service payment split does not match the saved payment';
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
  text, bigint, text, bigint, bigint, bigint, bigint
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.complete_legal_service_payment(
  text, bigint, text, bigint, bigint, bigint, bigint
) TO service_role;
