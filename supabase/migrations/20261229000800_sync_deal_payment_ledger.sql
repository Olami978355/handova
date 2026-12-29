-- Keep the deal-level payment ledger synchronized with verified Paystack
-- installment payments. The ledger becomes the source of truth for balances.

CREATE OR REPLACE FUNCTION public.handova_sync_deal_payment_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deal_id uuid;
  v_payment_status text;
  v_amount numeric(14,2);
  v_payment_method text;
BEGIN
  SELECT p.deal_id
  INTO v_deal_id
  FROM public.deal_installments i
  JOIN public.deal_installment_plans p ON p.id = i.plan_id
  WHERE i.id = NEW.installment_id;

  IF v_deal_id IS NULL THEN
    RAISE EXCEPTION 'Could not resolve deal for installment payment';
  END IF;

  v_payment_method := CASE
    WHEN lower(coalesce(NEW.provider, '')) = 'paystack' THEN 'paystack'
    ELSE 'direct'
  END;

  v_payment_status := CASE NEW.status
    WHEN 'successful' THEN 'successful'
    WHEN 'failed' THEN 'failed'
    WHEN 'refunded' THEN 'refunded'
    ELSE 'pending'
  END;

  v_amount := NEW.amount;

  IF v_payment_method = 'paystack' AND NEW.provider_reference IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.deal_payment_records r
      WHERE r.provider_reference = NEW.provider_reference
        AND (
          r.deal_id <> v_deal_id
          OR r.installment_id IS DISTINCT FROM NEW.installment_id
          OR r.amount IS DISTINCT FROM NEW.amount
          OR r.currency <> 'NGN'
          OR r.payment_method <> 'paystack'
          OR (
            r.paystack_transaction_id IS NOT NULL
            AND NEW.paystack_transaction_id IS NOT NULL
            AND r.paystack_transaction_id <> NEW.paystack_transaction_id
          )
        )
    ) THEN
      RAISE EXCEPTION
        'Installment payment reference is already assigned to another deal or installment';
    END IF;

    INSERT INTO public.deal_payment_records (
      deal_id,
      installment_id,
      amount,
      currency,
      payment_method,
      payment_status,
      provider_reference,
      paystack_transaction_id,
      verified_at,
      description,
      metadata
    )
    VALUES (
      v_deal_id,
      NEW.installment_id,
      v_amount,
      'NGN',
      'paystack',
      v_payment_status,
      NEW.provider_reference,
      NEW.paystack_transaction_id,
      CASE WHEN v_payment_status = 'successful' THEN coalesce(NEW.paid_at, now()) ELSE NULL END,
      'Installment payment',
      coalesce(NEW.metadata, '{}'::jsonb)
    )
    ON CONFLICT (provider_reference)
    DO UPDATE SET
      payment_status = CASE
        WHEN public.deal_payment_records.payment_status
          IN ('successful', 'refunded', 'manual_review')
          THEN public.deal_payment_records.payment_status
        WHEN public.deal_payment_records.payment_status = 'failed'
          AND EXCLUDED.payment_status = 'pending'
          THEN 'failed'
        ELSE EXCLUDED.payment_status
      END,
      paystack_transaction_id = coalesce(
        public.deal_payment_records.paystack_transaction_id,
        EXCLUDED.paystack_transaction_id
      ),
      verified_at = CASE
        WHEN public.deal_payment_records.payment_status
          IN ('successful', 'refunded', 'manual_review')
          THEN public.deal_payment_records.verified_at
        WHEN EXCLUDED.payment_status = 'successful'
          THEN coalesce(
            EXCLUDED.verified_at,
            public.deal_payment_records.verified_at,
            now()
          )
        ELSE NULL
      END,
      description = EXCLUDED.description,
      metadata = public.deal_payment_records.metadata || EXCLUDED.metadata,
      updated_at = now()
    WHERE public.deal_payment_records.deal_id = EXCLUDED.deal_id
      AND public.deal_payment_records.installment_id
          IS NOT DISTINCT FROM EXCLUDED.installment_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_deal_payment_record
  ON public.deal_installment_payments;

CREATE TRIGGER trg_sync_deal_payment_record
AFTER INSERT OR UPDATE
ON public.deal_installment_payments
FOR EACH ROW
EXECUTE FUNCTION public.handova_sync_deal_payment_record();

REVOKE ALL ON FUNCTION public.handova_sync_deal_payment_record()
  FROM PUBLIC, anon, authenticated;


-- Refuse to merge a provider reference belonging to another deal/installment.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.deal_installment_payments ip
    JOIN public.deal_installments i ON i.id = ip.installment_id
    JOIN public.deal_installment_plans p ON p.id = i.plan_id
    JOIN public.deal_payment_records r
      ON r.provider_reference = ip.provider_reference
    WHERE lower(coalesce(ip.provider, '')) = 'paystack'
      AND ip.provider_reference IS NOT NULL
      AND (
        r.deal_id <> p.deal_id
        OR r.installment_id IS DISTINCT FROM ip.installment_id
        OR r.amount IS DISTINCT FROM ip.amount
        OR r.currency <> 'NGN'
        OR r.payment_method <> 'paystack'
        OR (
          r.paystack_transaction_id IS NOT NULL
          AND ip.paystack_transaction_id IS NOT NULL
          AND r.paystack_transaction_id <> ip.paystack_transaction_id
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Installment ledger backfill found a provider reference linked to a different deal or installment';
  END IF;
END;
$$;

-- Backfill and reconcile existing Paystack installment payment records.
INSERT INTO public.deal_payment_records (
  deal_id,
  installment_id,
  amount,
  currency,
  payment_method,
  payment_status,
  provider_reference,
  paystack_transaction_id,
  verified_at,
  description,
  metadata
)
SELECT
  p.deal_id,
  ip.installment_id,
  ip.amount,
  'NGN',
  'paystack',
  CASE ip.status
    WHEN 'successful' THEN 'successful'
    WHEN 'failed' THEN 'failed'
    WHEN 'refunded' THEN 'refunded'
    ELSE 'pending'
  END,
  ip.provider_reference,
  ip.paystack_transaction_id,
  CASE WHEN ip.status = 'successful' THEN coalesce(ip.paid_at, now()) ELSE NULL END,
  'Installment payment (ledger backfill)',
  coalesce(ip.metadata, '{}'::jsonb)
FROM public.deal_installment_payments ip
JOIN public.deal_installments i ON i.id = ip.installment_id
JOIN public.deal_installment_plans p ON p.id = i.plan_id
WHERE lower(coalesce(ip.provider, '')) = 'paystack'
  AND ip.provider_reference IS NOT NULL
ON CONFLICT (provider_reference)
DO UPDATE SET
  amount = EXCLUDED.amount,
  currency = EXCLUDED.currency,
  payment_method = EXCLUDED.payment_method,
  payment_status = CASE
    WHEN public.deal_payment_records.payment_status
      IN ('successful', 'refunded', 'manual_review')
      THEN public.deal_payment_records.payment_status
    WHEN public.deal_payment_records.payment_status = 'failed'
      AND EXCLUDED.payment_status = 'pending'
      THEN 'failed'
    ELSE EXCLUDED.payment_status
  END,
  paystack_transaction_id = COALESCE(
    public.deal_payment_records.paystack_transaction_id,
    EXCLUDED.paystack_transaction_id
  ),
  verified_at = CASE
    WHEN public.deal_payment_records.payment_status
      IN ('successful', 'refunded', 'manual_review')
      THEN public.deal_payment_records.verified_at
    WHEN EXCLUDED.payment_status = 'successful'
      THEN COALESCE(
        EXCLUDED.verified_at,
        public.deal_payment_records.verified_at,
        now()
      )
    ELSE NULL
  END,
  description = EXCLUDED.description,
  metadata = public.deal_payment_records.metadata || EXCLUDED.metadata,
  updated_at = now()
WHERE public.deal_payment_records.deal_id = EXCLUDED.deal_id
  AND public.deal_payment_records.installment_id
      IS NOT DISTINCT FROM EXCLUDED.installment_id;


-- Recreate plan creation so the schedule covers only the unpaid balance.
CREATE OR REPLACE FUNCTION public.handova_create_deal_installment_plan(
  p_deal_id uuid,
  p_installments jsonb,
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_buyer_id uuid;
  v_seller_id uuid;
  v_deal_total numeric(14,2);
  v_paid_total numeric(14,2);
  v_outstanding numeric(14,2);
  v_deal_status text;
  v_schedule_total numeric(14,2);
  v_installment_count integer;
  v_version integer;
  v_plan_id uuid;
BEGIN
  v_user_id := auth.uid();

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  IF p_deal_id IS NULL THEN
    RAISE EXCEPTION 'A deal ID is required';
  END IF;

  IF jsonb_typeof(p_installments) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_installments) < 1 THEN
    RAISE EXCEPTION 'At least one installment is required';
  END IF;

  SELECT tenant_id, landlord_id, total_payable, status
  INTO v_buyer_id, v_seller_id, v_deal_total, v_deal_status
  FROM public.deals
  WHERE id = p_deal_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deal not found';
  END IF;

  IF v_user_id <> v_buyer_id AND v_user_id <> v_seller_id THEN
    RAISE EXCEPTION 'Only a deal party can create its installment plan';
  END IF;

  IF v_buyer_id IS NULL OR v_seller_id IS NULL THEN
    RAISE EXCEPTION 'The deal must have both a buyer and seller';
  END IF;

  IF v_deal_status <> 'pending_payment' THEN
    RAISE EXCEPTION 'The deal is not awaiting payment';
  END IF;

  IF v_deal_total IS NULL OR v_deal_total <= 0 THEN
    RAISE EXCEPTION 'The deal has no valid payable amount';
  END IF;

  SELECT coalesce(sum(amount), 0)
  INTO v_paid_total
  FROM public.deal_payment_records
  WHERE deal_id = p_deal_id
    AND payment_status = 'successful';

  v_outstanding := round(v_deal_total - v_paid_total, 2);

  IF v_outstanding <= 0 THEN
    RAISE EXCEPTION 'There is no outstanding balance to schedule';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_installments) AS item
    WHERE
      NOT (item ? 'installment_number')
      OR NOT (item ? 'amount')
      OR NOT (item ? 'due_date')
      OR (item->>'installment_number') !~ '^[0-9]+$'
      OR (item->>'amount') !~ '^[0-9]+(\.[0-9]{1,2})?$'
      OR (item->>'due_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  ) THEN
    RAISE EXCEPTION 'Each installment needs a valid number, amount and YYYY-MM-DD due date';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_installments) AS item
    WHERE
      (item->>'installment_number')::integer <= 0
      OR (item->>'amount')::numeric <= 0
  ) THEN
    RAISE EXCEPTION 'Installment numbers and amounts must be positive';
  END IF;

  SELECT
    count(*)::integer,
    sum((item->>'amount')::numeric)
  INTO v_installment_count, v_schedule_total
  FROM jsonb_array_elements(p_installments) AS item;

  IF (
    SELECT count(DISTINCT (item->>'installment_number')::integer)
    FROM jsonb_array_elements(p_installments) AS item
  ) <> v_installment_count THEN
    RAISE EXCEPTION 'Installment numbers must be unique';
  END IF;

  IF round(v_schedule_total, 2) <> v_outstanding THEN
    RAISE EXCEPTION
      'Schedule total (%) must equal the outstanding balance (%)',
      v_schedule_total, v_outstanding;
  END IF;

  SELECT coalesce(max(version), 0) + 1
  INTO v_version
  FROM public.deal_installment_plans
  WHERE deal_id = p_deal_id;

  INSERT INTO public.deal_installment_plans (
    deal_id,
    version,
    created_by,
    buyer_user_id,
    seller_user_id,
    total_amount,
    status,
    notes
  )
  VALUES (
    p_deal_id,
    v_version,
    v_user_id,
    v_buyer_id,
    v_seller_id,
    v_outstanding,
    'pending',
    NULLIF(btrim(p_notes), '')
  )
  RETURNING id INTO v_plan_id;

  INSERT INTO public.deal_installments (
    plan_id,
    installment_number,
    amount,
    due_date,
    status,
    amount_paid
  )
  SELECT
    v_plan_id,
    (item->>'installment_number')::integer,
    (item->>'amount')::numeric,
    (item->>'due_date')::date,
    'pending',
    0
  FROM jsonb_array_elements(p_installments) AS item
  ORDER BY (item->>'installment_number')::integer;

  RETURN v_plan_id;
END;
$$;

REVOKE ALL ON FUNCTION
  public.handova_create_deal_installment_plan(uuid, jsonb, text)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
  public.handova_create_deal_installment_plan(uuid, jsonb, text)
TO authenticated;
