-- Company CRM: Pro / Pro Max entitlement, scoped records and append-only activity history.

CREATE OR REPLACE FUNCTION public.company_has_active_pro(p_company_id uuid)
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
      AND s.plan_code IN ('pro', 'pro_max')
      AND s.status IN ('active', 'past_due')
      AND s.current_period_end > now()
  );
$$;

REVOKE ALL ON FUNCTION public.company_has_active_pro(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_has_active_pro(uuid) TO authenticated;

-- Add a dedicated CRM permission without granting deal-management rights.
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
       'view_listings', 'manage_listings', 'view_deals', 'manage_deals',
       'view_customers', 'manage_crm', 'view_financials', 'manage_financials',
       'view_reports', 'manage_staff', 'manage_inspections'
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
   AND cm.status = 'active'
  WHERE bm.branch_id = p_branch_id
    AND bm.member_id = auth.uid();

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_role = 'manager'
     AND p_permission IN (
       'view_listings', 'manage_listings', 'view_deals',
       'manage_deals', 'view_customers', 'view_reports',
       'manage_inspections'
     ) THEN
    RETURN true;
  END IF;

  RETURN COALESCE((v_permissions ->> p_permission)::boolean, false);
END;
$$;

REVOKE ALL ON FUNCTION public.company_user_can_access_branch(uuid, text)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_user_can_access_branch(uuid, text)
TO authenticated;

CREATE OR REPLACE FUNCTION public.company_can_view_crm(
  p_company_id uuid,
  p_branch_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    public.company_has_active_pro(p_company_id)
    AND (
      p_branch_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.company_branches b
        WHERE b.id = p_branch_id
          AND b.company_id = p_company_id
      )
    )
    AND (
      auth.uid() = p_company_id
      OR (
        p_branch_id IS NOT NULL
        AND public.company_user_can_access_branch(p_branch_id, 'view_customers')
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.company_can_manage_crm(
  p_company_id uuid,
  p_branch_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    public.company_has_active_pro(p_company_id)
    AND (
      p_branch_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.company_branches b
        WHERE b.id = p_branch_id
          AND b.company_id = p_company_id
      )
    )
    AND (
      auth.uid() = p_company_id
      OR (
        p_branch_id IS NOT NULL
        AND public.company_user_can_access_branch(p_branch_id, 'manage_crm')
      )
    );
$$;

REVOKE ALL ON FUNCTION public.company_can_view_crm(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.company_can_manage_crm(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_can_view_crm(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.company_can_manage_crm(uuid, uuid) TO authenticated;

CREATE TABLE public.company_crm_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  deal_id uuid NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES public.company_branches(id) ON DELETE SET NULL,
  stage text NOT NULL DEFAULT 'new'
    CHECK (stage IN ('new', 'contacted', 'viewing', 'negotiating', 'converted', 'lost')),
  private_notes text NOT NULL DEFAULT '',
  next_follow_up_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT company_crm_one_record_per_deal UNIQUE (company_id, deal_id),
  CONSTRAINT company_crm_notes_length CHECK (char_length(private_notes) <= 10000)
);

CREATE INDEX company_crm_company_updated_idx
  ON public.company_crm_records(company_id, updated_at DESC);
CREATE INDEX company_crm_follow_up_idx
  ON public.company_crm_records(company_id, next_follow_up_at)
  WHERE next_follow_up_at IS NOT NULL;

CREATE TABLE public.company_crm_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id uuid NOT NULL REFERENCES public.company_crm_records(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  branch_id uuid REFERENCES public.company_branches(id) ON DELETE SET NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  activity_type text NOT NULL DEFAULT 'note'
    CHECK (activity_type IN ('note', 'call', 'email', 'meeting', 'status_change', 'follow_up')),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX company_crm_activities_record_idx
  ON public.company_crm_activities(record_id, created_at DESC);

-- Private, transaction-scoped authorization for trusted deal-trigger inserts.
CREATE TABLE public.company_crm_internal_insert_authorizations (
  transaction_id bigint NOT NULL,
  deal_id uuid NOT NULL,
  PRIMARY KEY (transaction_id, deal_id)
);

ALTER TABLE public.company_crm_internal_insert_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_crm_internal_insert_authorizations FROM PUBLIC, anon, authenticated;

-- Validate that the CRM record matches the actual deal and company listing.
CREATE OR REPLACE FUNCTION public.guard_company_crm_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company_id uuid;
  v_property_id uuid;
  v_customer_id uuid;
  v_branch_id uuid;
BEGIN
  SELECT p.company_id, d.property_id, d.tenant_id, d.branch_id
  INTO v_company_id, v_property_id, v_customer_id, v_branch_id
  FROM public.deals d
  JOIN public.properties p ON p.id = d.property_id
  WHERE d.id = NEW.deal_id;

  IF NOT FOUND
     OR v_company_id IS DISTINCT FROM NEW.company_id
     OR v_property_id IS DISTINCT FROM NEW.property_id
     OR v_customer_id IS DISTINCT FROM NEW.customer_id
     OR v_branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'CRM record does not match the company transaction.'
      USING errcode = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.company_crm_internal_insert_authorizations a
    WHERE a.transaction_id = txid_current()
      AND a.deal_id = NEW.deal_id
  ) AND NOT public.company_can_manage_crm(NEW.company_id, NEW.branch_id) THEN
    RAISE EXCEPTION 'An active Pro or Pro Max subscription and CRM edit permission are required.'
      USING errcode = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
       OR NEW.property_id IS DISTINCT FROM OLD.property_id
       OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
      RAISE EXCEPTION 'CRM transaction ownership cannot be changed.'
        USING errcode = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_company_crm_record()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_guard_company_crm_record
BEFORE INSERT OR UPDATE ON public.company_crm_records
FOR EACH ROW EXECUTE FUNCTION public.guard_company_crm_record();

-- Activity entries are append-only and inherit the record's company and branch.
CREATE OR REPLACE FUNCTION public.guard_company_crm_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company_id uuid;
  v_branch_id uuid;
BEGIN
  SELECT company_id, branch_id
  INTO v_company_id, v_branch_id
  FROM public.company_crm_records
  WHERE id = NEW.record_id;

  IF NOT FOUND
     OR v_company_id IS DISTINCT FROM NEW.company_id
     OR v_branch_id IS DISTINCT FROM NEW.branch_id
     OR NEW.actor_id IS DISTINCT FROM auth.uid()
     OR NOT public.company_can_manage_crm(NEW.company_id, NEW.branch_id) THEN
    RAISE EXCEPTION 'You do not have permission to add this CRM activity.'
      USING errcode = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_company_crm_activity()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_guard_company_crm_activity
BEFORE INSERT ON public.company_crm_activities
FOR EACH ROW EXECUTE FUNCTION public.guard_company_crm_activity();

ALTER TABLE public.company_crm_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_crm_activities ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_crm_records_read
ON public.company_crm_records FOR SELECT TO authenticated
USING (public.company_can_view_crm(company_id, branch_id));

CREATE POLICY company_crm_records_insert
ON public.company_crm_records FOR INSERT TO authenticated
WITH CHECK (
  created_by = auth.uid()
  AND public.company_can_manage_crm(company_id, branch_id)
);

CREATE POLICY company_crm_records_update
ON public.company_crm_records FOR UPDATE TO authenticated
USING (public.company_can_manage_crm(company_id, branch_id))
WITH CHECK (public.company_can_manage_crm(company_id, branch_id));

CREATE POLICY company_crm_activities_read
ON public.company_crm_activities FOR SELECT TO authenticated
USING (public.company_can_view_crm(company_id, branch_id));

CREATE POLICY company_crm_activities_insert
ON public.company_crm_activities FOR INSERT TO authenticated
WITH CHECK (
  actor_id = auth.uid()
  AND public.company_can_manage_crm(company_id, branch_id)
);

GRANT SELECT, INSERT, UPDATE ON public.company_crm_records TO authenticated;
GRANT SELECT, INSERT ON public.company_crm_activities TO authenticated;

-- Automatically create a CRM relationship record for company-property deals.
-- No financial values are stored in CRM.
CREATE OR REPLACE FUNCTION public.create_company_crm_record_for_deal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company_id uuid;
BEGIN
  SELECT p.company_id
  INTO v_company_id
  FROM public.properties p
  WHERE p.id = NEW.property_id;

  IF v_company_id IS NOT NULL THEN
    INSERT INTO public.company_crm_internal_insert_authorizations (transaction_id, deal_id)
    VALUES (txid_current(), NEW.id)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.company_crm_records (
      company_id,
      deal_id,
      property_id,
      customer_id,
      branch_id,
      created_by
    )
    VALUES (
      v_company_id,
      NEW.id,
      NEW.property_id,
      NEW.tenant_id,
      NEW.branch_id,
      NULL
    )
    ON CONFLICT (company_id, deal_id) DO NOTHING;

    DELETE FROM public.company_crm_internal_insert_authorizations
    WHERE transaction_id = txid_current()
      AND deal_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.create_company_crm_record_for_deal()
FROM PUBLIC, anon, authenticated;

-- Backfill historical company transactions, including transactions for
-- properties that have since been deleted or archived.
ALTER TABLE public.company_crm_records
  DISABLE TRIGGER trg_guard_company_crm_record;

INSERT INTO public.company_crm_records (
  company_id,
  deal_id,
  property_id,
  customer_id,
  branch_id,
  created_by
)
SELECT
  p.company_id,
  d.id,
  d.property_id,
  d.tenant_id,
  d.branch_id,
  NULL
FROM public.deals d
JOIN public.properties p ON p.id = d.property_id
WHERE p.company_id IS NOT NULL
ON CONFLICT (company_id, deal_id) DO NOTHING;

ALTER TABLE public.company_crm_records
  ENABLE TRIGGER trg_guard_company_crm_record;

DROP TRIGGER IF EXISTS trg_create_company_crm_record_for_deal ON public.deals;

CREATE TRIGGER trg_create_company_crm_record_for_deal
AFTER INSERT ON public.deals
FOR EACH ROW
EXECUTE FUNCTION public.create_company_crm_record_for_deal();
