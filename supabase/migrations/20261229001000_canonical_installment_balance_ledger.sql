-- Use deal_payment_records as the single source of truth for installment
-- balances. Paystack and verified direct payments both count exactly once.

CREATE OR REPLACE FUNCTION public.handova_sync_installment_balance_from_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_installment_ids uuid[];
  v_installment_id uuid;
  v_plan_id uuid;
  v_total_paid numeric(14,2);
  v_installment_amount numeric(14,2);
  v_due_date date;
  v_current_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_installment_ids := ARRAY[OLD.installment_id];
  ELSIF TG_OP = 'UPDATE'
    AND OLD.installment_id IS DISTINCT FROM NEW.installment_id THEN
    v_installment_ids := ARRAY[OLD.installment_id, NEW.installment_id];
  ELSE
    v_installment_ids := ARRAY[NEW.installment_id];
  END IF;

  FOREACH v_installment_id IN ARRAY v_installment_ids
  LOOP
    IF v_installment_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT amount, due_date, status, plan_id
    INTO v_installment_amount, v_due_date, v_current_status, v_plan_id
    FROM public.deal_installments
    WHERE id = v_installment_id
    FOR UPDATE;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT coalesce(sum(amount), 0)
    INTO v_total_paid
    FROM public.deal_payment_records
    WHERE installment_id = v_installment_id
      AND payment_status = 'successful';

    UPDATE public.deal_installments
    SET amount_paid = v_total_paid,
        status = CASE
          WHEN v_current_status = 'waived' THEN 'waived'
          WHEN v_total_paid >= v_installment_amount THEN 'paid'
          WHEN v_total_paid > 0 THEN 'partially_paid'
          WHEN v_due_date < current_date THEN 'overdue'
          ELSE 'pending'
        END,
        paid_at = CASE
          WHEN v_total_paid >= v_installment_amount
            THEN coalesce(paid_at, now())
          ELSE NULL
        END,
        updated_at = now()
    WHERE id = v_installment_id;

    UPDATE public.deal_installment_plans p
    SET status = CASE
          WHEN EXISTS (
            SELECT 1
            FROM public.deal_installments i
            WHERE i.plan_id = p.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.deal_installments i
            WHERE i.plan_id = p.id
              AND i.status NOT IN ('paid', 'waived')
          ) THEN 'completed'
          WHEN EXISTS (
            SELECT 1
            FROM public.deal_payment_records r
            JOIN public.deal_installments i
              ON i.id = r.installment_id
            WHERE i.plan_id = p.id
              AND r.payment_status = 'successful'
          ) THEN 'active'
          ELSE p.status
        END,
        updated_at = now()
    WHERE p.id = v_plan_id
      AND p.status IN ('pending', 'active');
  END LOOP;

  RETURN NULL;
END;
$$;

-- Remove the old balance trigger. It counted only Paystack installment rows.
DROP TRIGGER IF EXISTS handova_sync_installment_balance
  ON public.deal_installment_payments;

-- Recalculate balances whenever the canonical ledger changes.
DROP TRIGGER IF EXISTS handova_sync_installment_balance_from_ledger
  ON public.deal_payment_records;

CREATE TRIGGER handova_sync_installment_balance_from_ledger
AFTER INSERT OR UPDATE OR DELETE
ON public.deal_payment_records
FOR EACH ROW
EXECUTE FUNCTION public.handova_sync_installment_balance_from_ledger();

REVOKE ALL ON FUNCTION public.handova_sync_installment_balance_from_ledger()
  FROM PUBLIC, anon, authenticated;

-- Reconcile installment balances against ledger entries already backfilled
-- by migration 008.
UPDATE public.deal_payment_records
SET updated_at = now()
WHERE installment_id IS NOT NULL;
