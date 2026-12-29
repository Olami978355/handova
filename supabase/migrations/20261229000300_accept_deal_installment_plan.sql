
-- The party who did not create the installment plan must accept it.
-- Acceptance activates and locks the agreed schedule.

CREATE OR REPLACE FUNCTION public.handova_accept_deal_installment_plan(
  p_plan_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_created_by uuid;
  v_buyer_id uuid;
  v_seller_id uuid;
  v_deal_id uuid;
  v_plan_status text;
  v_deal_status text;
BEGIN
  v_user_id := auth.uid();

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  SELECT
    created_by,
    buyer_user_id,
    seller_user_id,
    deal_id,
    status
  INTO
    v_created_by,
    v_buyer_id,
    v_seller_id,
    v_deal_id,
    v_plan_status
  FROM public.deal_installment_plans
  WHERE id = p_plan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Installment plan not found';
  END IF;

  IF v_plan_status <> 'pending' THEN
    RAISE EXCEPTION 'This installment proposal is no longer awaiting acceptance';
  END IF;

  IF v_user_id = v_created_by THEN
    RAISE EXCEPTION 'The person who proposed the schedule cannot accept it';
  END IF;

  IF v_user_id <> v_buyer_id AND v_user_id <> v_seller_id THEN
    RAISE EXCEPTION 'Only the other deal party can accept this schedule';
  END IF;

  SELECT status
  INTO v_deal_status
  FROM public.deals
  WHERE id = v_deal_id
  FOR UPDATE;

  IF NOT FOUND OR v_deal_status <> 'pending_payment' THEN
    RAISE EXCEPTION 'The deal is no longer awaiting payment';
  END IF;

  UPDATE public.deal_installment_plans
  SET status = 'active'
  WHERE id = p_plan_id;

  RETURN p_plan_id;
END;
$$;

REVOKE ALL ON FUNCTION
  public.handova_accept_deal_installment_plan(uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
  public.handova_accept_deal_installment_plan(uuid)
TO authenticated;
