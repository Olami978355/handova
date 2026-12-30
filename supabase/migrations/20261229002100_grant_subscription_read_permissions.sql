-- Allow authenticated users to read their own subscription records.
-- Existing RLS policies continue to enforce ownership.
GRANT SELECT ON public.company_subscriptions TO authenticated;
GRANT SELECT ON public.company_subscription_payments TO authenticated;
