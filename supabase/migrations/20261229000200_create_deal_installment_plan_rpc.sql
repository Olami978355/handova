
-- Create an installment plan from the agreed deal amount.
-- Buyer and seller identities are derived from the deal, never browser input.

CREATE UNIQUE INDEX IF NOT EXISTS
  deal_installment_plans_one_live_plan_per_deal
ON public.deal_installment_plans (deal_id)
WHERE status IN ('pending', 'active');


CREATE OR REPLACE FUNCTION public.handova_create_deal_installment_plan(
  p_deal_id uuid,
  p_installments jsonb,
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_buyer_id uuid;
  v_seller_id uuid;
  v_total_amount numeric(14,2);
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

  IF jsonb_typeof(p_installments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Installments must be supplied as an array';
  END IF;

  IF jsonb_array_length(p_installments) < 1 THEN
    RAISE EXCEPTION 'At least one installment is required';
  END IF;

  -- Lock the deal to serialize plan creation and derive trusted parties.
  SELECT tenant_id, landlord_id, total_payable, status
  INTO v_buyer_id, v_seller_id, v_total_amount, v_deal_status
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
    RAISE EXCEPTION
      'An installment schedule can only be proposed while the deal is awaiting payment';
  END IF;

  IF v_total_amount IS NULL OR v_total_amount <= 0 THEN
    RAISE EXCEPTION 'The deal has no valid payable amount';
  END IF;

  -- Validate every schedule entry before inserting anything.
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
    RAISE EXCEPTION
      'Each installment needs a positive number, valid amount and YYYY-MM-DD due date';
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
    COUNT(*)::integer,
    SUM((item->>'amount')::numeric)
  INTO v_installment_count, v_schedule_total
  FROM jsonb_array_elements(p_installments) AS item;

  IF (
    SELECT COUNT(DISTINCT (item->>'installment_number')::integer)
    FROM jsonb_array_elements(p_installments) AS item
  ) <> v_installment_count THEN
    RAISE EXCEPTION 'Installment numbers must be unique';
  END IF;

  IF ROUND(v_schedule_total, 2) <> ROUND(v_total_amount, 2) THEN
    RAISE EXCEPTION
      'Installment total (%) must equal the deal payable amount (%)',
      v_schedule_total, v_total_amount;
  END IF;

  SELECT COALESCE(MAX(version), 0) + 1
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
    v_total_amount,
    'pending',
    NULLIF(BTRIM(p_notes), '')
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
