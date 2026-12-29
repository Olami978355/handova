-- Prevent multiple live subscriptions for one Handova account.
-- Existing duplicates are deliberately not deleted or modified.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.company_subscriptions
    WHERE status IN ('pending', 'active', 'past_due')
    GROUP BY company_user_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot create subscription uniqueness index: duplicate live subscriptions exist. Resolve them before applying this migration.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS
  company_subscriptions_one_live_per_account_uidx
ON public.company_subscriptions(company_user_id)
WHERE status IN ('pending', 'active', 'past_due');
