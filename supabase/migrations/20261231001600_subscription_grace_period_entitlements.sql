-- Keep Pro Max branch access consistent with dashboard subscription grace-period rules.
-- Access remains valid for active or past_due subscriptions until the paid period ends.

CREATE OR REPLACE FUNCTION public.company_has_active_pro_max(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.company_subscriptions s
    WHERE s.company_user_id = p_company_id
      AND s.plan_code = 'pro_max'
      AND s.status IN ('active', 'past_due')
      AND s.current_period_end > now()
  );
$$;

REVOKE ALL ON FUNCTION public.company_has_active_pro_max(uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.company_has_active_pro_max(uuid)
TO authenticated;

-- Keep invitation creation and re-invitation aligned with Pro Max entitlement.
-- Existing memberships remain valid after subscription expiry.

CREATE OR REPLACE FUNCTION public.require_pro_max_for_company_invites()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'invited' THEN
    IF TG_OP = 'INSERT' THEN
      IF NOT public.company_has_active_pro_max(NEW.company_id) THEN
        RAISE EXCEPTION 'An active Pro Max subscription is required to invite team members.'
          USING errcode = '42501';
      END IF;
    ELSIF TG_OP = 'UPDATE' AND OLD.status = 'removed' THEN
      IF NOT public.company_has_active_pro_max(NEW.company_id) THEN
        RAISE EXCEPTION 'An active Pro Max subscription is required to invite team members.'
          USING errcode = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_pro_max_for_company_invites()
FROM PUBLIC, anon, authenticated;
