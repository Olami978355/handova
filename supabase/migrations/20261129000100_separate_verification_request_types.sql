BEGIN;

ALTER TABLE public.verification_requests
ADD COLUMN IF NOT EXISTS request_type text;

UPDATE public.verification_requests vr
SET request_type = CASE
  WHEN vr.lasrera_doc_url IS NOT NULL
    OR vr.lasrera_id IS NOT NULL
  THEN 'legacy_combined'
  WHEN EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = vr.user_id AND p.role = 'company'::public.user_role
  ) THEN 'company'
  WHEN vr.business_reg_url IS NOT NULL
  THEN 'legacy_combined'
  ELSE 'identity'
END
WHERE vr.request_type IS NULL;

ALTER TABLE public.verification_requests
ALTER COLUMN request_type SET DEFAULT 'identity',
ALTER COLUMN request_type SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'verification_requests_request_type_check'
      AND conrelid = 'public.verification_requests'::regclass
  ) THEN
    ALTER TABLE public.verification_requests
    ADD CONSTRAINT verification_requests_request_type_check
    CHECK (request_type IN ('identity', 'company', 'legacy_combined'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_verification_requests_type_status
ON public.verification_requests (request_type, status, submitted_at DESC);

-- Retire the old approval trigger so it cannot approve the wrong entity.
DROP TRIGGER IF EXISTS on_verification_approved
ON public.verification_requests;

DROP FUNCTION IF EXISTS public.handle_verification_approval();

-- Keep property escrow verification synced with eligible individual identity reviews.
-- Only verified landlords and agents qualify. Tenants and admins never qualify.

UPDATE public.properties p
SET escrow_verified = (
  pr.verification_status = 'verified'::public.verification_status
  AND pr.role IN (
    'landlord'::public.user_role,
    'agent'::public.user_role
  )
)
FROM public.profiles pr
WHERE p.owner_id = pr.id
  AND p.escrow_verified IS DISTINCT FROM (
    pr.verification_status = 'verified'::public.verification_status
    AND pr.role IN (
      'landlord'::public.user_role,
      'agent'::public.user_role
    )
  );

CREATE OR REPLACE FUNCTION public.sync_escrow_verified_on_profile_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.verification_status IS DISTINCT FROM OLD.verification_status
     OR NEW.role IS DISTINCT FROM OLD.role THEN
    UPDATE public.properties
    SET escrow_verified = (
      NEW.verification_status = 'verified'::public.verification_status
      AND NEW.role IN (
        'landlord'::public.user_role,
        'agent'::public.user_role
      )
    )
    WHERE owner_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_escrow_verified ON public.profiles;
CREATE TRIGGER trg_sync_escrow_verified
AFTER UPDATE OF verification_status, role ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.sync_escrow_verified_on_profile_change();

CREATE OR REPLACE FUNCTION public.set_escrow_verified_on_property_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.escrow_verified := COALESCE(
    (
      SELECT
        pr.verification_status = 'verified'::public.verification_status
        AND pr.role IN (
          'landlord'::public.user_role,
          'agent'::public.user_role
        )
      FROM public.profiles pr
      WHERE pr.id = NEW.owner_id
    ),
    false
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_escrow_verified_on_insert ON public.properties;
CREATE TRIGGER trg_set_escrow_verified_on_insert
BEFORE INSERT ON public.properties
FOR EACH ROW
EXECUTE FUNCTION public.set_escrow_verified_on_property_insert();

-- Atomic, typed admin review. The reviewer role is checked inside the database.
CREATE OR REPLACE FUNCTION public.admin_review_verification_request(
  p_request_id uuid,
  p_decision text,
  p_rejection_reason text,
  p_reviewed_by uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.verification_requests%ROWTYPE;
  v_reviewer_role public.user_role;
  v_entity_rows integer;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid verification decision';
  END IF;

  IF p_reviewed_by IS NULL THEN
    RAISE EXCEPTION 'Reviewer ID is required';
  END IF;

  SELECT role INTO v_reviewer_role
  FROM public.profiles
  WHERE id = p_reviewed_by;

  IF v_reviewer_role IS NULL
     OR v_reviewer_role NOT IN (
       'admin'::public.user_role,
       'moderator'::public.user_role
     ) THEN
    RAISE EXCEPTION 'Reviewer is not authorised';
  END IF;

  IF p_decision = 'reject'
     AND COALESCE(BTRIM(p_rejection_reason), '') = '' THEN
    RAISE EXCEPTION 'A rejection reason is required';
  END IF;

  SELECT * INTO v_request
  FROM public.verification_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verification request not found';
  END IF;

  IF v_request.status <> 'pending'::public.request_status THEN
    RAISE EXCEPTION 'This request has already been reviewed';
  END IF;

  IF v_request.request_type NOT IN ('identity', 'company') THEN
    RAISE EXCEPTION 'Historical or unsupported requests cannot be reviewed';
  END IF;

  IF v_request.request_type = 'identity' THEN
    UPDATE public.profiles
    SET verification_status = CASE
      WHEN p_decision = 'approve'
        THEN 'verified'::public.verification_status
      ELSE 'rejected'::public.verification_status
    END
    WHERE id = v_request.user_id;

    GET DIAGNOSTICS v_entity_rows = ROW_COUNT;
    IF v_entity_rows <> 1 THEN
      RAISE EXCEPTION 'Applicant profile could not be updated';
    END IF;

  ELSE
    UPDATE public.companies
    SET verification_status = CASE
      WHEN p_decision = 'approve' THEN 'verified'
      ELSE 'rejected'
    END
    WHERE id = v_request.user_id;

    GET DIAGNOSTICS v_entity_rows = ROW_COUNT;
    IF v_entity_rows <> 1 THEN
      RAISE EXCEPTION 'Company record could not be updated';
    END IF;
  END IF;

  UPDATE public.verification_requests
  SET
    status = CASE
      WHEN p_decision = 'approve'
        THEN 'approved'::public.request_status
      ELSE 'rejected'::public.request_status
    END,
    reviewed_by = p_reviewed_by,
    reviewed_at = now(),
    rejection_reason = CASE
      WHEN p_decision = 'reject' THEN BTRIM(p_rejection_reason)
      ELSE NULL
    END
  WHERE id = p_request_id
    AND status = 'pending'::public.request_status;

  GET DIAGNOSTICS v_entity_rows = ROW_COUNT;
  IF v_entity_rows <> 1 THEN
    RAISE EXCEPTION 'Verification request status could not be updated';
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_request.user_id,
    'request_type', v_request.request_type,
    'status', CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_verification_request(uuid, text, text, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_review_verification_request(uuid, text, text, uuid)
TO service_role;

-- Atomic identity submission. The caller identity always comes from auth.uid().
CREATE OR REPLACE FUNCTION public.submit_identity_verification(
  p_nin text,
  p_nin_doc_path text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role public.user_role;
  v_status public.verification_status;
  v_request_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_nin IS NULL OR p_nin !~ '^[0-9]{11}$' THEN
    RAISE EXCEPTION 'NIN must contain exactly 11 digits';
  END IF;

  IF p_nin_doc_path IS NULL
     OR p_nin_doc_path !~ ('^' || v_user_id::text || '/[^/]+$')
     OR position('://' IN p_nin_doc_path) > 0
     OR p_nin_doc_path LIKE '%..%'
     OR position(chr(92) IN p_nin_doc_path) > 0 THEN
    RAISE EXCEPTION 'Invalid identity document storage path';
  END IF;

  SELECT role, verification_status
  INTO v_role, v_status
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_role NOT IN (
    'landlord'::public.user_role,
    'agent'::public.user_role
  ) THEN
    RAISE EXCEPTION 'Only landlord and agent accounts can submit identity verification';
  END IF;

  IF v_status = 'verified'::public.verification_status THEN
    RAISE EXCEPTION 'This account has already completed identity review';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.verification_requests
    WHERE user_id = v_user_id
      AND request_type = 'identity'
      AND status = 'pending'::public.request_status
  ) THEN
    RAISE EXCEPTION 'An identity review is already pending';
  END IF;

  INSERT INTO public.profiles_private (id, nin, nin_doc_url)
  VALUES (v_user_id, p_nin, p_nin_doc_path)
  ON CONFLICT (id) DO UPDATE
  SET nin = EXCLUDED.nin,
      nin_doc_url = EXCLUDED.nin_doc_url,
      updated_at = now();

  UPDATE public.profiles
  SET verification_status = 'pending_verification'::public.verification_status
  WHERE id = v_user_id;

  INSERT INTO public.verification_requests (
    user_id, request_type, nin_doc_url, status
  )
  VALUES (
    v_user_id, 'identity', p_nin_doc_path, 'pending'::public.request_status
  )
  RETURNING id INTO v_request_id;

  RETURN jsonb_build_object('request_id', v_request_id, 'status', 'pending');
END;
$$;

REVOKE ALL ON FUNCTION public.submit_identity_verification(text, text)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.submit_identity_verification(text, text)
TO authenticated;

-- Atomic company submission. CAC uniqueness is checked server-side as well.
CREATE OR REPLACE FUNCTION public.submit_company_verification(
  p_cac_number text,
  p_business_reg_path text,
  p_representative_id_path text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role public.user_role;
  v_company_status text;
  v_normalized_cac text;
  v_request_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_normalized_cac :=
    regexp_replace(upper(COALESCE(p_cac_number, '')), '[^A-Z0-9]', '', 'g');

  IF v_normalized_cac !~ '^(RC|BN|IT)[0-9]{4,8}$' THEN
    RAISE EXCEPTION 'Invalid CAC registration number';
  END IF;

  IF p_business_reg_path IS NULL
     OR p_business_reg_path !~ ('^' || v_user_id::text || '/[^/]+$')
     OR position('://' IN p_business_reg_path) > 0
     OR p_business_reg_path LIKE '%..%'
     OR position(chr(92) IN p_business_reg_path) > 0
     OR p_representative_id_path IS NULL
     OR p_representative_id_path !~ ('^' || v_user_id::text || '/[^/]+$')
     OR position('://' IN p_representative_id_path) > 0
     OR p_representative_id_path LIKE '%..%'
     OR position(chr(92) IN p_representative_id_path) > 0 THEN
    RAISE EXCEPTION 'Invalid company verification document path';
  END IF;

  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = v_user_id;

  IF v_role IS DISTINCT FROM 'company'::public.user_role THEN
    RAISE EXCEPTION 'Only company accounts can submit company verification';
  END IF;

  SELECT verification_status INTO v_company_status
  FROM public.companies
  WHERE id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company profile not found';
  END IF;

  IF v_company_status = 'verified' THEN
    RAISE EXCEPTION 'This company has already been verified';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.verification_requests
    WHERE user_id = v_user_id
      AND request_type = 'company'
      AND status = 'pending'::public.request_status
  ) THEN
    RAISE EXCEPTION 'A company verification request is already pending';
  END IF;

  -- Serialize submissions for the same normalized CAC number.
  -- Hash collisions only cause harmless extra serialization.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('handova-cac:' || v_normalized_cac, 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.companies c
    WHERE c.id <> v_user_id
      AND regexp_replace(upper(COALESCE(c.cac_number, '')), '[^A-Z0-9]', '', 'g')
          = v_normalized_cac
  ) THEN
    RAISE EXCEPTION 'This CAC number is already associated with another company';
  END IF;

  UPDATE public.companies
  SET cac_number = v_normalized_cac,
      verification_status = 'pending_verification'
  WHERE id = v_user_id;

  INSERT INTO public.verification_requests (
    user_id, request_type, business_reg_url, nin_doc_url, status
  )
  VALUES (
    v_user_id, 'company', p_business_reg_path,
    p_representative_id_path, 'pending'::public.request_status
  )
  RETURNING id INTO v_request_id;

  RETURN jsonb_build_object('request_id', v_request_id, 'status', 'pending');
END;
$$;

REVOKE ALL ON FUNCTION public.submit_company_verification(text, text, text)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.submit_company_verification(text, text, text)
TO authenticated;


-- ============================================================
-- PRIVILEGE HARDENING
-- Sensitive writes must use trusted RPCs or Edge Functions.
-- ============================================================

REVOKE ALL PRIVILEGES
ON TABLE public.verification_requests
FROM PUBLIC, anon, authenticated;

GRANT SELECT
ON TABLE public.verification_requests
TO authenticated;

REVOKE ALL PRIVILEGES
ON TABLE public.profiles_private
FROM PUBLIC, anon, authenticated;

GRANT SELECT (id, nin, nin_doc_url)
ON TABLE public.profiles_private
TO authenticated;

REVOKE ALL PRIVILEGES
ON TABLE public.companies
FROM authenticated;

GRANT SELECT
ON TABLE public.companies
TO authenticated;

GRANT INSERT (id, name)
ON TABLE public.companies
TO authenticated;

DROP POLICY IF EXISTS profiles_private_readable
ON public.profiles_private;

CREATE POLICY profiles_private_readable
ON public.profiles_private
FOR SELECT
TO authenticated
USING (
  auth.uid() = id
  OR public.is_moderator_or_admin()
);

COMMIT;
