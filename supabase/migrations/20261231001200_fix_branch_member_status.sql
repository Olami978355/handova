-- CompanyDashboard stores accepted team members as status = 'active'.
-- Keep branch assignments consistent with that canonical status.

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
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION
      'Only active company team members can be assigned to a branch.';
  END IF;

  IF NEW.role NOT IN ('manager', 'staff') THEN
    RAISE EXCEPTION 'Invalid branch role.';
  END IF;

  RETURN NEW;
END;
$$;
