-- Atomically consume an agreement-generation payment and attach its PDF.
-- If either update fails, PostgreSQL rolls back both changes.

CREATE OR REPLACE FUNCTION public.attach_generated_agreement(
  p_payment_id uuid,
  p_deal_id uuid,
  p_generated_at timestamptz,
  p_agreement_url text,
  p_agreement_path text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment_id uuid;
  v_deal_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required'
      USING errcode = '42501';
  END IF;

  IF p_payment_id IS NULL
     OR p_deal_id IS NULL
     OR p_generated_at IS NULL
     OR NULLIF(p_agreement_url, '') IS NULL
     OR NULLIF(p_agreement_path, '') IS NULL THEN
    RAISE EXCEPTION 'Missing generated agreement attachment data'
      USING errcode = '22023';
  END IF;

  UPDATE public.agreement_payments
  SET generated_at = p_generated_at
  WHERE id = p_payment_id
    AND deal_id = p_deal_id
    AND status = 'succeeded'
    AND generated_at IS NULL
  RETURNING id INTO v_payment_id;

  IF v_payment_id IS NULL THEN
    RAISE EXCEPTION 'Agreement payment is unavailable or already consumed'
      USING errcode = '23505';
  END IF;

  UPDATE public.deals
  SET
    status = 'agreement_draft',
    agreement_url = p_agreement_url,
    agreement_path = p_agreement_path,
    agreement_source = 'generated',
    updated_at = p_generated_at
  WHERE id = p_deal_id
    AND status IN ('agreement_draft', 'pending_payment')
    AND agreement_url IS NULL
    AND agreement_path IS NULL
    AND agreement_source IS NULL
  RETURNING id INTO v_deal_id;

  IF v_deal_id IS NULL THEN
    RAISE EXCEPTION 'Agreement route changed or deal is no longer eligible'
      USING errcode = '23505';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.attach_generated_agreement(
  uuid, uuid, timestamptz, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.attach_generated_agreement(
  uuid, uuid, timestamptz, text, text
) TO service_role;
