-- ============================================================
-- HANDOVA: BRANCH FINANCIAL READ ACCESS
-- Existing tenant/landlord access remains intact.
-- Branch financial access requires explicit permission.
-- ============================================================

-- Owners retain access to historical inactive branches.
-- Assigned staff must belong to an active branch.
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

  SELECT company_id, is_active
  INTO v_company_id, v_is_active
  FROM public.company_branches
  WHERE id = p_branch_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Company owner has consolidated access, including history.
  IF auth.uid() = v_company_id THEN
    RETURN true;
  END IF;

  IF NOT v_is_active THEN
    RETURN false;
  END IF;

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

  -- Operational defaults for branch managers.
  -- Financial access is never implicit.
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

-- Branch members can read deals in their assigned branch
-- when they have the operational deal permission.
CREATE POLICY branch_members_read_branch_deals
ON public.deals
FOR SELECT
TO authenticated
USING (
  branch_id IS NOT NULL
  AND public.company_user_can_access_branch(
    branch_id,
    'view_deals'
  )
);

-- Branch financial access to installment plans.
CREATE POLICY branch_members_read_installment_plans
ON public.deal_installment_plans
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.deals d
    WHERE d.id = deal_installment_plans.deal_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  )
);

-- Branch financial access to installment schedules.
CREATE POLICY branch_members_read_installments
ON public.deal_installments
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.deal_installment_plans p
    JOIN public.deals d ON d.id = p.deal_id
    WHERE p.id = deal_installments.plan_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  )
);

-- Branch financial access to confirmed installment payments.
CREATE POLICY branch_members_read_installment_payments
ON public.deal_installment_payments
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.deal_installments i
    JOIN public.deal_installment_plans p ON p.id = i.plan_id
    JOIN public.deals d ON d.id = p.deal_id
    WHERE i.id = deal_installment_payments.installment_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  )
);

-- Branch financial access to direct deal payment attempts.
CREATE POLICY branch_members_read_payment_attempts
ON public.deal_payment_attempts
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.deals d
    WHERE d.id = deal_payment_attempts.deal_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  )
);

-- Branch financial access to deal payment records.
CREATE POLICY branch_members_read_payment_records
ON public.deal_payment_records
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.deals d
    WHERE d.id = deal_payment_records.deal_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  )
);
