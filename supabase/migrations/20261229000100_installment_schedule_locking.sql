
-- Protect the agreed installment schedule after a plan becomes active.
-- Payment-ledger updates to amount_paid, status and paid_at remain permitted.

CREATE UNIQUE INDEX IF NOT EXISTS
  deal_installments_plan_number_unique
ON public.deal_installments (plan_id, installment_number);

CREATE OR REPLACE FUNCTION public.handova_guard_installment_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan_id uuid;
  v_plan_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.plan_id IS DISTINCT FROM OLD.plan_id THEN
    RAISE EXCEPTION 'An installment cannot be moved to another plan';
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_plan_id := OLD.plan_id;
  ELSE
    v_plan_id := NEW.plan_id;
  END IF;

  SELECT status
  INTO v_plan_status
  FROM public.deal_installment_plans
  WHERE id = v_plan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RAISE EXCEPTION 'Installment plan does not exist';
  END IF;

  IF v_plan_status IN ('active', 'completed') THEN
    RAISE EXCEPTION
      'The installment schedule cannot be changed after activation';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS handova_guard_installment_schedule_insert_delete
ON public.deal_installments;

CREATE TRIGGER handova_guard_installment_schedule_insert_delete
BEFORE INSERT OR DELETE
ON public.deal_installments
FOR EACH ROW
EXECUTE FUNCTION public.handova_guard_installment_schedule();

DROP TRIGGER IF EXISTS handova_guard_installment_schedule_update
ON public.deal_installments;

CREATE TRIGGER handova_guard_installment_schedule_update
BEFORE UPDATE OF plan_id, installment_number, amount, due_date
ON public.deal_installments
FOR EACH ROW
EXECUTE FUNCTION public.handova_guard_installment_schedule();


-- The agreed total cannot be changed after activation either.
CREATE OR REPLACE FUNCTION public.handova_guard_active_installment_plan_total()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status IN ('active', 'completed')
     AND NEW.total_amount IS DISTINCT FROM OLD.total_amount THEN
    RAISE EXCEPTION
      'The total amount of an active installment plan cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS handova_guard_active_installment_plan_total
ON public.deal_installment_plans;

CREATE TRIGGER handova_guard_active_installment_plan_total
BEFORE UPDATE OF total_amount
ON public.deal_installment_plans
FOR EACH ROW
EXECUTE FUNCTION public.handova_guard_active_installment_plan_total();


REVOKE ALL ON FUNCTION
  public.handova_guard_installment_schedule()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.handova_guard_active_installment_plan_total()
FROM PUBLIC, anon, authenticated;
