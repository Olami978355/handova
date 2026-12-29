ALTER TABLE public.deals
ADD COLUMN IF NOT EXISTS inspection_booking_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'deals_inspection_booking_id_fkey'
      AND conrelid = 'public.deals'::regclass
  ) THEN
    ALTER TABLE public.deals
    ADD CONSTRAINT deals_inspection_booking_id_fkey
    FOREIGN KEY (inspection_booking_id)
    REFERENCES public.inspection_bookings(id);
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS deals_inspection_booking_id_unique
ON public.deals (inspection_booking_id)
WHERE inspection_booking_id IS NOT NULL;

-- A property may have only one active deal at a time.
-- Disputed deals remain active; only these three statuses release the property.
CREATE UNIQUE INDEX IF NOT EXISTS deals_one_active_per_property
ON public.deals (property_id)
WHERE status NOT IN (
  'funds_released'::public.deal_status,
  'cancelled'::public.deal_status,
  'refunded'::public.deal_status
);

CREATE OR REPLACE FUNCTION public.start_escrow_from_inspection_booking(
  p_booking_id uuid,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking record;
  v_existing_deal_id uuid;
  v_property_status text;
  v_amount numeric;
  v_property_title text;
  v_deal_id uuid;
  v_fee_model_enabled boolean;
  v_active_deal_id uuid;
BEGIN
  IF p_booking_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Booking and actor IDs are required';
  END IF;

  SELECT COALESCE((
    SELECT ff.enabled
    FROM public.feature_flags ff
    WHERE ff.key = 'fee_model_v2'
  ), false)
  INTO v_fee_model_enabled;

  IF NOT v_fee_model_enabled THEN
    RAISE EXCEPTION 'Deal creation is temporarily unavailable while the transaction fee model is disabled';
  END IF;

  SELECT
    b.id, b.status, b.property_id, b.tenant_id,
    b.landlord_id, b.agent_id
  INTO v_booking
  FROM public.inspection_bookings b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inspection booking not found';
  END IF;

  IF p_actor_id IS DISTINCT FROM v_booking.landlord_id
     AND p_actor_id IS DISTINCT FROM v_booking.agent_id THEN
    RAISE EXCEPTION 'Not authorized to start a deal for this booking'
      USING ERRCODE = '42501';
  END IF;

  SELECT d.id INTO v_existing_deal_id
  FROM public.deals d
  WHERE d.inspection_booking_id = p_booking_id;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'deal_id', v_existing_deal_id,
      'created', false
    );
  END IF;

  IF v_booking.status::text = 'escrow_started' THEN
    RAISE EXCEPTION
      'Legacy escrow_started booking has no linked deal. Manual reconciliation required.';
  END IF;

  IF v_booking.status::text <> 'tenant_interested' THEN
    RAISE EXCEPTION
      'Booking must be tenant_interested before a deal can be created';
  END IF;

  SELECT p.status::text, p.price, p.title
  INTO v_property_status, v_amount, v_property_title
  FROM public.properties p
  WHERE p.id = v_booking.property_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Property not found';
  END IF;

  IF v_property_status <> 'active' THEN
    RAISE EXCEPTION 'This property is no longer available';
  END IF;

  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Property has an invalid transaction amount';
  END IF;

  SELECT d.id
  INTO v_active_deal_id
  FROM public.deals d
  WHERE d.property_id = v_booking.property_id
    AND d.status NOT IN (
      'funds_released'::public.deal_status,
      'cancelled'::public.deal_status,
      'refunded'::public.deal_status
    )
  LIMIT 1;

  IF v_active_deal_id IS NOT NULL THEN
    RAISE EXCEPTION 'This property already has an active deal';
  END IF;

  INSERT INTO public.deals (
    property_id,
    tenant_id,
    landlord_id,
    agent_id,
    amount,
    platform_fee,
    agent_fee,
    agent_commission_rate,
    agency_fee,
    landlord_payout,
    duration,
    status,
    inspection_booking_id
  )
  VALUES (
    v_booking.property_id,
    v_booking.tenant_id,
    v_booking.landlord_id,
    v_booking.agent_id,
    v_amount,
    0,
    0,
    0,
    0,
    v_amount,
    '1 year',
    'agreement_draft',
    p_booking_id
  )
  RETURNING id INTO v_deal_id;

  UPDATE public.inspection_bookings
  SET status = 'escrow_started',
      updated_at = now()
  WHERE id = p_booking_id;

  RETURN jsonb_build_object(
    'deal_id', v_deal_id,
    'created', true,
    'property_title', v_property_title,
    'tenant_id', v_booking.tenant_id,
    'landlord_id', v_booking.landlord_id,
    'agent_id', v_booking.agent_id
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.start_escrow_from_inspection_booking(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.start_escrow_from_inspection_booking(uuid, uuid)
TO service_role;
