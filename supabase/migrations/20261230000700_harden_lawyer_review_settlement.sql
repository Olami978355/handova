-- Harden lawyer review payment settlement and refund processing.
-- Consultations are independent of property deals.
ALTER TABLE public.lawyer_review_bookings
  ALTER COLUMN deal_id DROP NOT NULL;

-- A separate state prevents two cron workers from requesting the same refund.
ALTER TABLE public.lawyer_review_bookings
  ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'not_requested';

ALTER TABLE public.lawyer_review_bookings
  ADD COLUMN IF NOT EXISTS refund_failure_reason text;

ALTER TABLE public.lawyer_review_bookings
  ADD COLUMN IF NOT EXISTS refund_requested_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.lawyer_review_bookings'::regclass
      AND conname = 'lawyer_review_bookings_refund_status_check'
  ) THEN
    ALTER TABLE public.lawyer_review_bookings
      ADD CONSTRAINT lawyer_review_bookings_refund_status_check
      CHECK (refund_status IN (
        'not_requested',
        'requesting',
        'pending',
        'failed',
        'completed'
      ));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS lawyer_review_bookings_refund_queue_idx
  ON public.lawyer_review_bookings(status, refund_status, response_deadline);
