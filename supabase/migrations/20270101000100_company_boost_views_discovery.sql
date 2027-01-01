-- Handova: server-controlled Boost Views discovery eligibility.
-- Pro and Pro Max share the same entitlement.

CREATE OR REPLACE FUNCTION public.property_has_boost_views(
  p_property_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.properties AS p
    JOIN public.company_subscriptions AS s
      ON s.company_user_id = p.company_id
    WHERE p.id = p_property_id
      AND p.status::text = 'active'
      AND p.deleted_at IS NULL
      AND p.is_delisted = false
      AND p.company_id IS NOT NULL
      AND s.plan_code IN ('pro', 'pro_max')
      AND s.status IN ('active', 'past_due')
      AND s.current_period_end IS NOT NULL
      AND s.current_period_end > now()
  );
$$;

REVOKE ALL ON FUNCTION public.property_has_boost_views(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.property_has_boost_views(uuid)
TO anon, authenticated;

CREATE OR REPLACE VIEW public.property_discovery
WITH (security_invoker = true)
AS
SELECT
  p.*,
  public.property_has_boost_views(p.id) AS boost_views_eligible
FROM public.properties AS p;

GRANT SELECT ON public.property_discovery TO anon, authenticated;

COMMENT ON FUNCTION public.property_has_boost_views(uuid) IS
  'Returns Boost Views eligibility only for an active, public, non-deleted property owned by a company with a current Pro or Pro Max subscription.';

COMMENT ON VIEW public.property_discovery IS
  'Read-only property discovery view with server-calculated Boost Views eligibility; underlying property RLS remains in force.';
