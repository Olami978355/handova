-- ============================================================
-- HANDOVA: FIX BRANCH RLS RECURSION AND MEMBERSHIP STATUS
-- ============================================================

-- SECURITY DEFINER helpers prevent circular RLS evaluation.

CREATE OR REPLACE FUNCTION public.company_owns_branch(
  p_branch_id uuid,
  p_company_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.company_branches b
    WHERE b.id = p_branch_id
      AND b.company_id = p_company_id
  );
$$;

CREATE OR REPLACE FUNCTION public.company_user_is_active_branch_member(
  p_branch_id uuid,
  p_member_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.company_branch_members bm
    JOIN public.company_branches b
      ON b.id = bm.branch_id
    JOIN public.company_members cm
      ON cm.company_id = b.company_id
     AND cm.member_id = bm.member_id
    WHERE bm.branch_id = p_branch_id
      AND bm.member_id = p_member_id
      AND cm.status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.company_owns_branch(uuid, uuid)
FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION public.company_user_is_active_branch_member(uuid, uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.company_owns_branch(uuid, uuid)
TO authenticated;

GRANT EXECUTE ON FUNCTION public.company_user_is_active_branch_member(uuid, uuid)
TO authenticated;


-- Replace the central authorization function.
-- IMPORTANT: accepted company members use status = 'active'.

CREATE OR REPLACE FUNCTION public.company_user_can_access_branch(
  p_branch_id uuid,
  p_permission text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company_id uuid;
  v_is_active boolean;
  v_role text;
  v_permissions jsonb;
BEGIN
  IF auth.uid() IS NULL
     OR p_branch_id IS NULL
     OR p_permission IS NULL
     OR p_permission NOT IN (
       'view_listings',
       'manage_listings',
       'view_deals',
       'manage_deals',
       'view_customers',
       'view_financials',
       'manage_financials',
       'view_reports',
       'manage_staff',
       'manage_inspections'
     ) THEN
    RETURN false;
  END IF;

  SELECT company_id, is_active
  INTO v_company_id, v_is_active
  FROM public.company_branches
  WHERE id = p_branch_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Owners retain consolidated access to historical branches.
  IF auth.uid() = v_company_id THEN
    RETURN true;
  END IF;

  -- Staff cannot access inactive branches.
  IF NOT v_is_active THEN
    RETURN false;
  END IF;

  SELECT bm.role, bm.permissions
  INTO v_role, v_permissions
  FROM public.company_branch_members bm
  JOIN public.company_members cm
    ON cm.company_id = v_company_id
   AND cm.member_id = bm.member_id
   AND cm.status = 'active'
  WHERE bm.branch_id = p_branch_id
    AND bm.member_id = auth.uid();

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Managers receive operational access by default.
  -- Financial permissions are never implicit.
  IF v_role = 'manager'
     AND p_permission IN (
       'view_listings',
       'manage_listings',
       'view_deals',
       'manage_deals',
       'view_customers',
       'view_reports',
       'manage_inspections'
     ) THEN
    RETURN true;
  END IF;

  RETURN COALESCE(
    (v_permissions ->> p_permission)::boolean,
    false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.company_user_can_access_branch(uuid, text)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.company_user_can_access_branch(uuid, text)
TO authenticated;


-- Remove the mutually recursive policies and replace them
-- with policies using the SECURITY DEFINER helpers.

DROP POLICY IF EXISTS company_branches_select
ON public.company_branches;

CREATE POLICY company_branches_select
ON public.company_branches
FOR SELECT
TO authenticated
USING (
  company_id = auth.uid()
  OR public.company_user_is_active_branch_member(id, auth.uid())
);


DROP POLICY IF EXISTS company_branch_members_select
ON public.company_branch_members;

CREATE POLICY company_branch_members_select
ON public.company_branch_members
FOR SELECT
TO authenticated
USING (
  member_id = auth.uid()
  OR public.company_owns_branch(branch_id, auth.uid())
);


DROP POLICY IF EXISTS company_branch_members_insert
ON public.company_branch_members;

CREATE POLICY company_branch_members_insert
ON public.company_branch_members
FOR INSERT
TO authenticated
WITH CHECK (
  public.company_owns_branch(branch_id, auth.uid())
  AND public.company_has_active_pro_max(auth.uid())
);


DROP POLICY IF EXISTS company_branch_members_update
ON public.company_branch_members;

CREATE POLICY company_branch_members_update
ON public.company_branch_members
FOR UPDATE
TO authenticated
USING (
  public.company_owns_branch(branch_id, auth.uid())
  AND public.company_has_active_pro_max(auth.uid())
)
WITH CHECK (
  public.company_owns_branch(branch_id, auth.uid())
  AND public.company_has_active_pro_max(auth.uid())
);


DROP POLICY IF EXISTS company_branch_members_delete
ON public.company_branch_members;

CREATE POLICY company_branch_members_delete
ON public.company_branch_members
FOR DELETE
TO authenticated
USING (
  public.company_owns_branch(branch_id, auth.uid())
  AND public.company_has_active_pro_max(auth.uid())
);
