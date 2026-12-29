
-- Handova: company subscriptions and installment payment records.
-- Additive migration. Does not modify existing deals or payment records.
-- All financial writes are reserved for trusted backend/service-role operations.

create table public.company_subscriptions (
  id uuid primary key default gen_random_uuid(),
  company_user_id uuid not null references auth.users(id) on delete restrict,
  plan_code text not null check (plan_code in ('pro', 'pro_max')),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly')),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  status text not null default 'pending'
    check (status in ('pending', 'active', 'past_due', 'cancelled', 'expired', 'failed')),
  provider text not null default 'paystack',
  provider_customer_code text,
  provider_subscription_code text,
  provider_reference text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_subscription_period_valid
    check (
      current_period_end is null
      or current_period_start is null
      or current_period_end > current_period_start
    )
);

create index company_subscriptions_user_status_idx
  on public.company_subscriptions(company_user_id, status);

create unique index company_subscriptions_provider_reference_uidx
  on public.company_subscriptions(provider_reference)
  where provider_reference is not null;

create unique index company_subscriptions_provider_code_uidx
  on public.company_subscriptions(provider_subscription_code)
  where provider_subscription_code is not null;


create table public.company_subscription_payments (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null
    references public.company_subscriptions(id) on delete restrict,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  status text not null default 'pending'
    check (status in ('pending', 'successful', 'failed', 'refunded')),
  provider text not null default 'paystack',
  provider_reference text,
  paid_at timestamptz,
  failure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index company_subscription_payments_subscription_idx
  on public.company_subscription_payments(subscription_id, created_at desc);

create unique index company_subscription_payments_reference_uidx
  on public.company_subscription_payments(provider_reference)
  where provider_reference is not null;


-- One versioned installment plan per deal. deal_id intentionally has no
-- guessed foreign key: the existing deal table/schema must not be altered
-- by an unverified assumption.
create table public.deal_installment_plans (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null,
  version integer not null default 1 check (version > 0),
  created_by uuid not null references auth.users(id) on delete restrict,
  buyer_user_id uuid not null references auth.users(id) on delete restrict,
  seller_user_id uuid not null references auth.users(id) on delete restrict,
  total_amount numeric(14,2) not null check (total_amount > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  status text not null default 'pending'
    check (status in ('pending', 'active', 'completed', 'cancelled', 'defaulted')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint installment_plan_parties_differ
    check (buyer_user_id <> seller_user_id),
  constraint installment_plan_version_unique unique (deal_id, version)
);

create index deal_installment_plans_buyer_idx
  on public.deal_installment_plans(buyer_user_id, status);

create index deal_installment_plans_seller_idx
  on public.deal_installment_plans(seller_user_id, status);


create table public.deal_installments (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null
    references public.deal_installment_plans(id) on delete restrict,
  installment_number integer not null check (installment_number > 0),
  amount numeric(14,2) not null check (amount > 0),
  due_date date not null,
  status text not null default 'pending'
    check (status in ('pending', 'partially_paid', 'paid', 'overdue', 'waived')),
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint installment_amount_not_overpaid check (amount_paid <= amount),
  constraint installment_number_unique unique (plan_id, installment_number)
);

create index deal_installments_plan_due_idx
  on public.deal_installments(plan_id, due_date);

create index deal_installments_status_due_idx
  on public.deal_installments(status, due_date);


create table public.deal_installment_payments (
  id uuid primary key default gen_random_uuid(),
  installment_id uuid not null
    references public.deal_installments(id) on delete restrict,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  status text not null default 'pending'
    check (status in ('pending', 'successful', 'failed', 'refunded')),
  provider text not null default 'paystack',
  provider_reference text,
  paid_at timestamptz,
  failure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index deal_installment_payments_installment_idx
  on public.deal_installment_payments(installment_id, created_at desc);

create unique index deal_installment_payments_reference_uidx
  on public.deal_installment_payments(provider_reference)
  where provider_reference is not null;


-- Enable RLS on every new table.
alter table public.company_subscriptions enable row level security;
alter table public.company_subscription_payments enable row level security;
alter table public.deal_installment_plans enable row level security;
alter table public.deal_installments enable row level security;
alter table public.deal_installment_payments enable row level security;


-- Users can read only their own company subscription.
create policy "Company users read their subscriptions"
on public.company_subscriptions
for select
to authenticated
using (company_user_id = auth.uid());


-- Subscription payment history is visible only to its owning company user.
create policy "Company users read their subscription payments"
on public.company_subscription_payments
for select
to authenticated
using (
  exists (
    select 1
    from public.company_subscriptions s
    where s.id = subscription_id
      and s.company_user_id = auth.uid()
  )
);


-- Both parties can view the installment plan for their deal.
create policy "Deal parties read installment plans"
on public.deal_installment_plans
for select
to authenticated
using (
  buyer_user_id = auth.uid()
  or seller_user_id = auth.uid()
);


-- Both parties can view installments belonging to their plan.
create policy "Deal parties read installments"
on public.deal_installments
for select
to authenticated
using (
  exists (
    select 1
    from public.deal_installment_plans p
    where p.id = plan_id
      and (
        p.buyer_user_id = auth.uid()
        or p.seller_user_id = auth.uid()
      )
  )
);


-- Both parties can view installment payment history.
create policy "Deal parties read installment payment history"
on public.deal_installment_payments
for select
to authenticated
using (
  exists (
    select 1
    from public.deal_installments i
    join public.deal_installment_plans p on p.id = i.plan_id
    where i.id = installment_id
      and (
        p.buyer_user_id = auth.uid()
        or p.seller_user_id = auth.uid()
      )
  )
);

-- Intentionally no authenticated INSERT/UPDATE/DELETE policies.
-- Subscription lifecycle and payment confirmation must be performed by
-- trusted backend code after provider verification and deal-party checks.
