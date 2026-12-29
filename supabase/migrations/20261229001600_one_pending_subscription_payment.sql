-- Prevent concurrent requests from creating multiple unresolved
-- Paystack checkout attempts for the same subscription.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.company_subscription_payments
    WHERE status = 'pending'
    GROUP BY subscription_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot add pending-payment uniqueness: duplicate pending payments exist';
  END IF;
END;
$$;

CREATE UNIQUE INDEX company_subscription_payments_one_pending_per_subscription_uidx
ON public.company_subscription_payments (subscription_id)
WHERE status = 'pending';
