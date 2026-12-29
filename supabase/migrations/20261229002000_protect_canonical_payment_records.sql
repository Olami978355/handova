-- Protect canonical payment records against accidental deletion,
-- identity mutation, and terminal payment status downgrades.

CREATE OR REPLACE FUNCTION public.handova_protect_canonical_payment_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'Canonical payment records cannot be deleted';
  END IF;

  IF NEW.deal_id IS DISTINCT FROM OLD.deal_id
     OR NEW.installment_id IS DISTINCT FROM OLD.installment_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     OR NEW.provider_reference IS DISTINCT FROM OLD.provider_reference
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION
      'Canonical payment identity and audit fields cannot be changed';
  END IF;

  IF OLD.paystack_transaction_id IS NOT NULL
     AND NEW.paystack_transaction_id
         IS DISTINCT FROM OLD.paystack_transaction_id THEN
    RAISE EXCEPTION
      'Paystack transaction identity cannot be changed once recorded';
  END IF;

  IF OLD.verified_by IS NOT NULL
     AND NEW.verified_by IS DISTINCT FROM OLD.verified_by THEN
    RAISE EXCEPTION
      'Payment verifier cannot be changed once recorded';
  END IF;

  IF OLD.verified_at IS NOT NULL
     AND NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN
    RAISE EXCEPTION
      'Payment verification timestamp cannot be changed once recorded';
  END IF;

  IF OLD.payment_status IN ('successful', 'refunded')
     AND NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
    RAISE EXCEPTION
      'Successful and refunded canonical payment statuses cannot be changed';
  END IF;

  IF OLD.payment_status = 'manual_review'
     AND NEW.payment_status = 'pending' THEN
    RAISE EXCEPTION
      'Manual-review payments cannot return to pending';
  END IF;

  IF OLD.payment_status = 'failed'
     AND NEW.payment_status = 'pending' THEN
    RAISE EXCEPTION
      'Failed canonical payments cannot return to pending';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handova_protect_canonical_payment_record()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_canonical_payment_record
  ON public.deal_payment_records;

CREATE TRIGGER trg_protect_canonical_payment_record
BEFORE UPDATE OR DELETE
ON public.deal_payment_records
FOR EACH ROW
EXECUTE FUNCTION public.handova_protect_canonical_payment_record();
