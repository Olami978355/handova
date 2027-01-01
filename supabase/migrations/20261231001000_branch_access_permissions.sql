-- ============================================================
-- HANDOVA: BRANCH ACCESS CONTROL
-- ============================================================

-- Explicit permission keys supported by Handova.
CREATE OR REPLACE FUNCTION public.is_valid_branch_permissions(
  p_permissions jsonb
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    jsonb_typeof(p_permissions) = 'object'
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_each(p_permissions) AS item(key, value)
      WHERE item.key NOT IN (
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
      )
      OR jsonb_typeof(item.value) <> 'boolean'
    );
$$;

ALTER TABLE public.company_branch_members
ALTER COLUMN permissions SET DEFAULT '{}'::jsonb;

ALTER TABLE public.company_branch_members
DROP CONSTRAINT IF EXISTS company_branch_members_valid_permissions;

ALTER TABLE public.company_branch_members
ADD CONSTRAINT company_branch_members_valid_permissions
CHECK (public.is_valid_branch_permissions(permissions));

-- Only one designated manager per branch.
CREATE UNIQUE INDEX IF NOT EXISTS
company_branch_members_one_manager_per_branch
ON public.company_branch_members(branch_id)
WHERE role = 'manager';

-- Ensure branch assignments belong to accepted company members.
CREATE OR REPLACE FUNCTION public.validate_branch_member_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company_id uuid;
BEGIN
  SELECT company_id
  INTO v_company_id
  FROM public.company_branches
  WHERE id = NEW.branch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch does not exist.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.company_members
    WHERE company_id = v_company_id
      AND member_id = NEW.member_id
      AND status = 'accepted'
  ) THEN
    RAISE EXCEPTION
      'Only accepted company members can be assigned to a branch.';
  END IF;

  IF NEW.role NOT IN ('manager', 'staff') THEN
    RAISE EXCEPTION 'Invalid branch role.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_branch_member_assignment
ON public.company_branch_members;

CREATE TRIGGER trg_validate_branch_member_assignment
BEFORE INSERT OR UPDATE OF branch_id, member_id, role
ON public.company_branch_members
FOR EACH ROW
EXECUTE FUNCTION public.validate_branch_member_assignment();

-- Central authorization function.
-- Company owners have full access.
-- Branch managers get operational permissions, not financial access.
-- Financial access must be explicitly granted.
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
  v_role text;
  v_permissions jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_branch_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_permission NOT IN (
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

  SELECT company_id
  INTO v_company_id
  FROM public.company_branches
  WHERE id = p_branch_id
    AND is_active = true;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Company owner has consolidated access.
  IF auth.uid() = v_company_id THEN
    RETURN true;
  END IF;

  -- Assignment is valid only while company membership remains accepted.
  SELECT bm.role, bm.permissions
  INTO v_role, v_permissions
  FROM public.company_branch_members bm
  JOIN public.company_members cm
    ON cm.company_id = v_company_id
   AND cm.member_id = bm.member_id
   AND cm.status = 'accepted'
  WHERE bm.branch_id = p_branch_id
    AND bm.member_id = auth.uid();

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Managers have operational access by default.
  -- Financial permissions are always explicit.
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

REVOKE ALL ON FUNCTION
public.company_user_can_access_branch(uuid, text)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
public.company_user_can_access_branch(uuid, text)
TO authenticated;

REVOKE ALL ON FUNCTION
public.is_valid_branch_permissions(jsonb)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
public.is_valid_branch_permissions(jsonb)
TO authenticated;
