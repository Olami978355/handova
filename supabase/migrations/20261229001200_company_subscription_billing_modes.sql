-- Handova company subscriptions: manual and automatic billing modes.
-- Existing subscriptions remain manual by default.

ALTER TABLE public.company_subscriptions
  ADD COLUMN IF NOT EXISTS billing_method text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS paystack_plan_code text,
  ADD COLUMN IF NOT EXISTS auto_renew_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_payment_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_payment_at timestamptz;

ALTER TABLE public.company_subscriptions
  DROP CONSTRAINT IF EXISTS company_subscriptions_billing_method_check;

ALTER TABLE public.company_subscriptions
  ADD CONSTRAINT company_subscriptions_billing_method_check
  CHECK (billing_method IN ('manual', 'automatic'));

ALTER TABLE public.company_subscriptions
  DROP CONSTRAINT IF EXISTS company_subscriptions_auto_renew_check;

ALTER TABLE public.company_subscriptions
  ADD CONSTRAINT company_subscriptions_auto_renew_check
  CHECK (
    (billing_method = 'manual' AND auto_renew_enabled = false)
    OR billing_method = 'automatic'
  );

CREATE INDEX IF NOT EXISTS
  company_subscriptions_due_renewal_idx
ON public.company_subscriptions (next_payment_at)
WHERE status = 'active'
  AND billing_method = 'automatic'
  AND auto_renew_enabled = true;

-- Keep Paystack cancellation tokens and other provider credentials
-- server-only. Never expose this table through authenticated client access.
CREATE TABLE IF NOT EXISTS public.company_subscription_provider_credentials (
  subscription_id uuid PRIMARY KEY
    REFERENCES public.company_subscriptions(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'paystack'
    CHECK (provider = 'paystack'),
  email_token text,
  authorization_code text,
  customer_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_subscription_provider_credentials
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.company_subscription_provider_credentials
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.company_subscription_provider_credentials
  TO service_role;

-- Record the billing method on each payment so manual and recurring
-- charges can be reconciled independently.
ALTER TABLE public.company_subscription_payments
  ADD COLUMN IF NOT EXISTS billing_method text NOT NULL DEFAULT 'manual';

ALTER TABLE public.company_subscription_payments
  DROP CONSTRAINT IF EXISTS company_subscription_payments_billing_method_check;

ALTER TABLE public.company_subscription_payments
  ADD CONSTRAINT company_subscription_payments_billing_method_check
  CHECK (billing_method IN ('manual', 'automatic'));

CREATE INDEX IF NOT EXISTS
  company_subscription_payments_method_status_idx
ON public.company_subscription_payments
  (billing_method, status, created_at DESC);

COMMENT ON COLUMN public.company_subscriptions.billing_method IS
  'manual = customer initiates each renewal; automatic = Paystack recurring subscription';

COMMENT ON COLUMN public.company_subscriptions.auto_renew_enabled IS
  'Customer consent state for recurring Paystack billing';

COMMENT ON TABLE public.company_subscription_provider_credentials IS
  'Server-only Paystack subscription credentials; never expose to client roles';
