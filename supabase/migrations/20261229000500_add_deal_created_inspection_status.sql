-- Add the direct-transaction inspection booking status.
-- Keep escrow_started temporarily for historical compatibility.
ALTER TYPE public.inspection_booking_status
ADD VALUE IF NOT EXISTS 'deal_created'
AFTER 'tenant_interested';
