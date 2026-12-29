-- Protect canonical deal payment records from stale installment updates.
-- Successful Paystack payments remain authoritative; refunds require
-- separately verified reconciliation.

CREATE OR REPLACE FUNCTION public.handova_sync_deal_payment_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deal_id uuid;
  v_payment_status text;
BEGIN
  SELECT p.deal_id
  INTO v_deal_id
  FROM public.deal_installments i
  JOIN public.deal_installment_plans p ON p.id = i.plan_id
  WHERE i.id = NEW.installment_id;

  IF v_deal_id IS NULL THEN
    RAISE EXCEPTION 'Could not resolve deal for installment payment';
  END IF;

  IF lower(coalesce(NEW.provider, '')) = 'paystack'
     AND NEW.provider_reference IS NOT NULL THEN

    v_payment_status := CASE NEW.status
      WHEN 'successful' THEN 'successful'
      WHEN 'failed' THEN 'failed'
      WHEN 'refunded' THEN 'refunded'
      ELSE 'pending'
    END;

    -- A provider reference must retain its original payment identity.
    IF EXISTS (
      SELECT 1
      FROM public.deal_payment_records r
      WHERE r.provider_reference = NEW.provider_reference
        AND (
          r.deal_id <> v_deal_id
          OR r.installment_id IS DISTINCT FROM NEW.installment_id
          OR r.amount IS DISTINCT FROM NEW.amount
          OR r.currency <> 'NGN'
          OR r.payment_method <> 'paystack'
          OR (
            r.paystack_transaction_id IS NOT NULL
            AND NEW.paystack_transaction_id IS NOT NULL
            AND r.paystack_transaction_id <> NEW.paystack_transaction_id
          )
        )
    ) THEN
      RAISE EXCEPTION
        'Installment payment reference conflicts with an existing canonical payment record';
    END IF;

    INSERT INTO public.deal_payment_records (
      deal_id,
      installment_id,
      amount,
      currency,
      payment_method,
      payment_status,
      provider_reference,
      paystack_transaction_id,
      verified_at,
      description,
      metadata
    )
    VALUES (
      v_deal_id,
      NEW.installment_id,
      NEW.amount,
      'NGN',
      'paystack',
      v_payment_status,
      NEW.provider_reference,
      NEW.paystack_transaction_id,
      CASE
        WHEN v_payment_status = 'successful'
          THEN coalesce(NEW.paid_at, now())
        ELSE NULL
      END,
      'Installment payment',
      coalesce(NEW.metadata, '{}'::jsonb)
    )
    ON CONFLICT (provider_reference)
    DO UPDATE SET
      payment_status = CASE
        WHEN public.deal_payment_records.payment_status
          IN ('successful', 'refunded', 'manual_review')
          THEN public.deal_payment_records.payment_status
        WHEN public.deal_payment_records.payment_status = 'failed'
          AND EXCLUDED.payment_status = 'pending'
          THEN 'failed'
        ELSE EXCLUDED.payment_status
      END,
      paystack_transaction_id = coalesce(
        public.deal_payment_records.paystack_transaction_id,
        EXCLUDED.paystack_transaction_id
      ),
      verified_at = CASE
        WHEN public.deal_payment_records.payment_status
          IN ('successful', 'refunded', 'manual_review')
          THEN public.deal_payment_records.verified_at
        WHEN EXCLUDED.payment_status = 'successful'
          THEN coalesce(
            EXCLUDED.verified_at,
            public.deal_payment_records.verified_at,
            now()
          )
        ELSE NULL
      END,
      description = EXCLUDED.description,
      metadata = public.deal_payment_records.metadata || EXCLUDED.metadata,
      updated_at = now()
    WHERE public.deal_payment_records.deal_id = EXCLUDED.deal_id
      AND public.deal_payment_records.installment_id
          IS NOT DISTINCT FROM EXCLUDED.installment_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handova_sync_deal_payment_record()
  FROM PUBLIC, anon, authenticated;

-- Re-run the source-to-ledger synchronization using the protected function.
-- This also repairs any stale status previously copied into the ledger.
UPDATE public.deal_installment_payments
SET metadata = coalesce(metadata, '{}'::jsonb)
WHERE lower(coalesce(provider, '')) = 'paystack'
  AND provider_reference IS NOT NULL;
