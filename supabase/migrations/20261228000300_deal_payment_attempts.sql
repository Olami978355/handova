-- Persistent records for direct Paystack deal-payment initialization.
create table public.deal_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals(id) on delete restrict,
  reference text not null unique,
  status text not null default 'initializing'
    check (status in (
      'initializing',
      'initialized',
      'unknown',
      'failed',
      'succeeded'
    )),
  amount_kobo bigint not null check (amount_kobo > 0),
  payout_kobo bigint not null check (payout_kobo > 0),
  handova_charge_kobo bigint not null check (handova_charge_kobo >= 0),
  subaccount_code text not null,
  authorization_url text,
  access_code text,
  paystack_transaction_id bigint,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index deal_payment_attempts_deal_created_idx
  on public.deal_payment_attempts(deal_id, created_at desc);

create unique index deal_payment_attempts_one_active_per_deal
  on public.deal_payment_attempts(deal_id)
  where status in ('initializing', 'initialized', 'unknown');

alter table public.deal_payment_attempts enable row level security;
revoke all on public.deal_payment_attempts from anon, authenticated;
grant all on public.deal_payment_attempts to service_role;
