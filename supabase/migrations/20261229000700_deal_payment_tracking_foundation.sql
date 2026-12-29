-- Handova: deal-level payment tracking foundation.
-- Actual payments are recorded independently of the expected installment schedule.

CREATE TABLE IF NOT EXISTS public.deal_payment_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES public.deals(id) ON DELETE RESTRICT,
  installment_id uuid REFERENCES public.deal_installments(id) ON DELETE RESTRICT,

  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),

  payment_method text NOT NULL
    CHECK (payment_method IN ('paystack', 'direct')),

  payment_status text NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN (
      'pending',
      'successful',
      'failed',
      'refunded',
      'manual_review'
    )),

  provider_reference text,
  paystack_transaction_id bigint,

  recorded_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  verified_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  verified_at timestamptz,

  description text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT deal_payment_records_paystack_reference_unique
    UNIQUE (provider_reference),

  CONSTRAINT deal_payment_records_paystack_transaction_unique
    UNIQUE (paystack_transaction_id),

  CONSTRAINT deal_payment_records_method_status_check
    CHECK (
      payment_method <> 'direct'
      OR payment_status <> 'successful'
      OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_deal_payment_records_deal
  ON public.deal_payment_records (deal_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_deal_payment_records_installment
  ON public.deal_payment_records (installment_id)
  WHERE installment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deal_payment_records_status
  ON public.deal_payment_records (payment_status, created_at DESC);

ALTER TABLE public.deal_payment_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Deal parties can view payment records"
  ON public.deal_payment_records;

CREATE POLICY "Deal parties can view payment records"
  ON public.deal_payment_records
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.deals d
      WHERE d.id = deal_payment_records.deal_id
        AND auth.uid() IN (d.tenant_id, d.landlord_id)
    )
  );

-- No client INSERT/UPDATE/DELETE policies.
-- Payment records must be created or changed through secured server-side functions.
