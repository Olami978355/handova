-- Lawyer payout accounts are separate from property-owner payout accounts.
-- Only the service role may read or modify this registry.
-- A Paystack subaccount must not be created or used before admin approval.

CREATE TABLE IF NOT EXISTS public.lawyer_payout_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    lawyer_id uuid NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    account_name text NOT NULL,
    account_number text NOT NULL,
    bank_code text NOT NULL,
    bank_name text,

    verification_status text NOT NULL DEFAULT 'pending_review'
        CHECK (
            verification_status IN (
                'pending_review',
                'processing',
                'approved',
                'rejected',
                'suspended'
            )
        ),

    paystack_subaccount_code text UNIQUE,

    reviewed_by uuid REFERENCES auth.users(id),
    reviewed_at timestamptz,
    review_note text,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT lawyer_payout_account_number_length
        CHECK (length(account_number) BETWEEN 10 AND 20)
);

-- One active payout-account record per lawyer.
CREATE UNIQUE INDEX IF NOT EXISTS
    lawyer_payout_accounts_one_per_lawyer
ON public.lawyer_payout_accounts (lawyer_id);

CREATE INDEX IF NOT EXISTS
    lawyer_payout_accounts_review_queue
ON public.lawyer_payout_accounts (verification_status, created_at);

ALTER TABLE public.lawyer_payout_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.lawyer_payout_accounts FROM anon, authenticated;
GRANT ALL ON public.lawyer_payout_accounts TO service_role;

COMMENT ON TABLE public.lawyer_payout_accounts IS
'Admin-approved lawyer bank accounts and their Paystack subaccounts. Separate from property payout accounts.';

COMMENT ON COLUMN public.lawyer_payout_accounts.paystack_subaccount_code IS
'Created server-side only after the lawyer payout account has been approved.';
