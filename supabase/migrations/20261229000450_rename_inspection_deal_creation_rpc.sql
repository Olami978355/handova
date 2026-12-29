-- Rename the inspection-to-deal RPC.
-- Preserve its existing implementation, authorization and grants.
ALTER FUNCTION public.start_escrow_from_inspection_booking(uuid, uuid)
RENAME TO create_deal_from_inspection_booking;
