-- Branch financial permissions must not depend on the caller's
-- ability to read the parent deal through deals RLS.

CREATE OR REPLACE FUNCTION public.branch_member_can_view_deal_financials(
  p_deal_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.deals d
    WHERE d.id = p_deal_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.branch_member_can_view_plan_financials(
  p_plan_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.deal_installment_plans p
    JOIN public.deals d ON d.id = p.deal_id
    WHERE p.id = p_plan_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.branch_member_can_view_installment_financials(
  p_installment_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.deal_installments i
    JOIN public.deal_installment_plans p ON p.id = i.plan_id
    JOIN public.deals d ON d.id = p.deal_id
    WHERE i.id = p_installment_id
      AND d.branch_id IS NOT NULL
      AND public.company_user_can_access_branch(
        d.branch_id,
        'view_financials'
      )
  );
$$;

REVOKE ALL ON FUNCTION public.branch_member_can_view_deal_financials(uuid)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.branch_member_can_view_plan_financials(uuid)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.branch_member_can_view_installment_financials(uuid)
  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.branch_member_can_view_deal_financials(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.branch_member_can_view_plan_financials(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.branch_member_can_view_installment_financials(uuid)
  TO authenticated;

DROP POLICY IF EXISTS branch_members_read_installment_plans
  ON public.deal_installment_plans;
CREATE POLICY branch_members_read_installment_plans
ON public.deal_installment_plans
FOR SELECT TO authenticated
USING (
  public.branch_member_can_view_deal_financials(deal_id)
);

DROP POLICY IF EXISTS branch_members_read_installments
  ON public.deal_installments;
CREATE POLICY branch_members_read_installments
ON public.deal_installments
FOR SELECT TO authenticated
USING (
  public.branch_member_can_view_plan_financials(plan_id)
);

DROP POLICY IF EXISTS branch_members_read_installment_payments
  ON public.deal_installment_payments;
CREATE POLICY branch_members_read_installment_payments
ON public.deal_installment_payments
FOR SELECT TO authenticated
USING (
  public.branch_member_can_view_installment_financials(installment_id)
);

DROP POLICY IF EXISTS branch_members_read_payment_attempts
  ON public.deal_payment_attempts;
CREATE POLICY branch_members_read_payment_attempts
ON public.deal_payment_attempts
FOR SELECT TO authenticated
USING (
  public.branch_member_can_view_deal_financials(deal_id)
);

DROP POLICY IF EXISTS branch_members_read_payment_records
  ON public.deal_payment_records;
CREATE POLICY branch_members_read_payment_records
ON public.deal_payment_records
FOR SELECT TO authenticated
USING (
  public.branch_member_can_view_deal_financials(deal_id)
);
