-- Allow subscription Edge Functions using service_role to manage
-- subscription records. RLS remains enabled for authenticated users.

GRANT SELECT, INSERT, UPDATE
ON public.company_subscriptions
TO service_role;

GRANT SELECT, INSERT, UPDATE
ON public.company_subscription_payments
TO service_role;
