-- Dedicated Paystack subaccount registry.
-- Transfer recipient codes are deliberately not accepted here.
create table public.deal_paystack_subaccounts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid references auth.users(id),
  company_id uuid references public.companies(id),
  subaccount_code text not null unique,
  currency text not null default 'NGN' check (currency = 'NGN'),
  verification_status text not null default 'pending_review'
    check (verification_status in ('pending_review', 'verified', 'rejected')),
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (owner_user_id is not null and company_id is null)
    or (owner_user_id is null and company_id is not null)
  )
);

create unique index deal_paystack_subaccounts_owner_unique
  on public.deal_paystack_subaccounts(owner_user_id)
  where owner_user_id is not null;

create unique index deal_paystack_subaccounts_company_unique
  on public.deal_paystack_subaccounts(company_id)
  where company_id is not null;

alter table public.deal_paystack_subaccounts enable row level security;
revoke all on public.deal_paystack_subaccounts from anon, authenticated;
grant all on public.deal_paystack_subaccounts to service_role;
