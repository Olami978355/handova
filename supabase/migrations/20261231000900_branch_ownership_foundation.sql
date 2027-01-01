-- ============================================================
-- HANDOVA: BRANCH OWNERSHIP FOUNDATION
-- Properties belong to branches.
-- Deals preserve their originating branch permanently.
-- ============================================================

-- 1. Add branch ownership to properties and deals.

ALTER TABLE public.properties
ADD COLUMN IF NOT EXISTS branch_id uuid
REFERENCES public.company_branches(id)
ON DELETE SET NULL;

ALTER TABLE public.deals
ADD COLUMN IF NOT EXISTS branch_id uuid
REFERENCES public.company_branches(id)
ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_properties_branch_id
ON public.properties(branch_id);

CREATE INDEX IF NOT EXISTS idx_deals_branch_id
ON public.deals(branch_id);

-- 2. Backfill existing deals from their properties.

UPDATE public.deals d
SET branch_id = p.branch_id
FROM public.properties p
WHERE d.property_id = p.id
  AND d.branch_id IS NULL
  AND p.branch_id IS NOT NULL;

-- 3. Validate property-to-branch ownership.

CREATE OR REPLACE FUNCTION public.validate_property_branch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_branch_company uuid;
BEGIN
  IF NEW.branch_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT company_id
  INTO v_branch_company
  FROM public.company_branches
  WHERE id = NEW.branch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch does not exist.';
  END IF;

  IF NEW.company_id IS NULL
     OR v_branch_company IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION
      'Property and branch must belong to the same company.';
  END IF;

  -- A signed-in user cannot assign a property to a branch
  -- belonging to a company they do not own.
  IF auth.uid() IS NOT NULL
     AND auth.uid() IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION
      'Only the company owner can change property branch ownership.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_property_branch
ON public.properties;

CREATE TRIGGER trg_validate_property_branch
BEFORE INSERT OR UPDATE OF branch_id, company_id
ON public.properties
FOR EACH ROW
EXECUTE FUNCTION public.validate_property_branch();

-- 4. Snapshot the property's branch when a deal is created.
-- The snapshot is not recalculated when the property moves.

CREATE OR REPLACE FUNCTION public.set_deal_originating_branch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_property_branch uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT branch_id
    INTO v_property_branch
    FROM public.properties
    WHERE id = NEW.property_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Deal property does not exist.';
    END IF;

    IF NEW.branch_id IS NOT NULL
       AND NEW.branch_id IS DISTINCT FROM v_property_branch THEN
      RAISE EXCEPTION
        'Deal branch must match the originating property branch.';
    END IF;

    NEW.branch_id := v_property_branch;
    RETURN NEW;
  END IF;

  -- Deal branch is historical transaction ownership.
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION
      'A deal originating branch cannot be changed.';
  END IF;

  IF NEW.property_id IS DISTINCT FROM OLD.property_id THEN
    RAISE EXCEPTION
      'A deal property cannot be changed after creation.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_deal_originating_branch
ON public.deals;

CREATE TRIGGER trg_set_deal_originating_branch
BEFORE INSERT OR UPDATE OF branch_id, property_id
ON public.deals
FOR EACH ROW
EXECUTE FUNCTION public.set_deal_originating_branch();

-- 5. Prevent branch deletion from silently erasing historical
-- transaction ownership. A branch with deals cannot be deleted.

CREATE OR REPLACE FUNCTION public.prevent_branch_deletion_with_deals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.deals
    WHERE branch_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'This branch has transaction history. Deactivate it instead of deleting it.';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_branch_deletion_with_deals
ON public.company_branches;

CREATE TRIGGER trg_prevent_branch_deletion_with_deals
BEFORE DELETE ON public.company_branches
FOR EACH ROW
EXECUTE FUNCTION public.prevent_branch_deletion_with_deals();

-- 6. Record useful branch ownership indexes for reporting.

CREATE INDEX IF NOT EXISTS idx_deals_branch_created
ON public.deals(branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_properties_company_branch
ON public.properties(company_id, branch_id);
