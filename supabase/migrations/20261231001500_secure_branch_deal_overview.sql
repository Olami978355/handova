-- Safe company-facing deal overview.
-- Owners retain consolidated visibility.
-- Branch members need view_deals.
-- Financial values are masked unless view_financials is granted.

CREATE OR REPLACE VIEW public.company_branch_deal_overview
WITH (security_barrier = true)
AS
SELECT
  d.id,
  d.property_id,
  d.branch_id,
  d.tenant_id,
  d.status,
  d.created_at,
  CASE
    WHEN auth.uid() = p.company_id
      OR public.company_user_can_access_branch(d.branch_id, 'view_financials')
    THEN d.amount
    ELSE NULL
  END AS amount,
  CASE
    WHEN auth.uid() = p.company_id
      OR public.company_user_can_access_branch(d.branch_id, 'view_financials')
    THEN d.total_payable
    ELSE NULL
  END AS total_payable
FROM public.deals d
JOIN public.properties p ON p.id = d.property_id
WHERE
  auth.uid() = p.company_id
  OR (
    d.branch_id IS NOT NULL
    AND public.company_user_can_access_branch(d.branch_id, 'view_deals')
  );

GRANT SELECT ON public.company_branch_deal_overview TO authenticated;

-- Remove the branch-member policy that exposed every deals column.
DROP POLICY IF EXISTS branch_members_read_branch_deals ON public.deals;
