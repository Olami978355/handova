-- Replace the retired escrow_started status in the renamed RPC.
-- Preserve the existing function implementation and permissions.
DO $$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_get_functiondef(
    'public.create_deal_from_inspection_booking(uuid, uuid)'::regprocedure
  )
  INTO v_definition;

  IF position('escrow_started' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'Expected legacy escrow_started reference was not found in the RPC';
  END IF;

  v_definition := replace(v_definition, 'escrow_started', 'deal_created');

  EXECUTE v_definition;
END;
$$;
