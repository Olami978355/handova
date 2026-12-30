-- Separate Handova agreement-generation payments from property transactions.

create table public.agreement_payments (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  amount_kobo bigint not null default 1000000
    check (amount_kobo = 1000000),
  currency text not null default 'NGN'
    check (currency = 'NGN'),
  status text not null default 'initializing'
    check (status in (
      'initializing',
      'initialized',
      'unknown',
      'failed',
      'succeeded'
    )),
  provider text not null default 'paystack',
  provider_reference text not null unique,
  provider_transaction_id bigint unique,
  authorization_url text,
  access_code text,
  paid_at timestamptz,
  generated_at timestamptz,
  failure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One active checkout and one successful generation payment per deal.
create unique index agreement_payments_one_open_per_deal
  on public.agreement_payments(deal_id)
  where status in ('initializing', 'initialized', 'unknown');

create unique index agreement_payments_one_success_per_deal
  on public.agreement_payments(deal_id)
  where status = 'succeeded';

create index agreement_payments_requester_created
  on public.agreement_payments(requested_by, created_at desc);

alter table public.agreement_payments enable row level security;

revoke all on public.agreement_payments from anon, authenticated;
grant all on public.agreement_payments to service_role;

-- Agreement generation is billed separately. It must never enter
-- the property transaction total or the recipient payout calculation.
create or replace function public.compute_deal_fees_v2()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  if new.fee_model_version is distinct from 2 then
    return new;
  end if;

  new.agreement_fee := 0;

  -- Preserve financial terms once a deal has progressed beyond
  -- the editable agreement draft stage.
  if tg_op = 'UPDATE' and old.status::text <> 'agreement_draft' then
    if new.status = 'payment_received'
       and old.status <> 'payment_received' then
      new.fee_snapshot := jsonb_build_object(
        'amount', new.amount,
        'handova_fee', new.platform_fee,
        'agency_fee', coalesce(new.agency_fee, 0),
        'agreement_fee', 0,
        'inspection_credit', coalesce(new.inspection_fee_credit, 0),
        'total_payable', new.total_payable,
        'payout_amount', new.payout_amount,
        'captured_at', now()
      );
    end if;

    return new;
  end if;

  select p.company_id
    into v_company_id
  from public.properties p
  where p.id = new.property_id;

  if not found then
    raise exception 'Cannot determine listing ownership for deal fee calculation';
  end if;

  new.platform_fee := case
    when v_company_id is null then round(new.amount * 0.02)
    else 0
  end;

  new.agency_fee := 0;
  new.agent_fee := 0;
  new.agent_commission_rate := 0;

  new.total_payable :=
    new.amount
    + coalesce(new.platform_fee, 0)
    - coalesce(new.inspection_fee_credit, 0);

  new.payout_amount := greatest(
    0,
    new.amount - coalesce(new.inspection_fee_credit, 0)
  );

  new.landlord_payout := new.amount;

  if tg_op = 'UPDATE'
     and new.status::text = 'payment_received'
     and old.status::text <> 'payment_received' then
    new.fee_snapshot := jsonb_build_object(
      'amount', new.amount,
      'handova_fee', new.platform_fee,
      'agency_fee', 0,
      'agreement_fee', 0,
      'inspection_credit', coalesce(new.inspection_fee_credit, 0),
      'total_payable', new.total_payable,
      'payout_amount', new.payout_amount,
      'captured_at', now()
    );
  end if;

  return new;
end;
$$;

-- Correct unpaid deals created under the previous fee calculation.
-- Completed transactions and historical fee snapshots are left untouched.
update public.deals
set
  agreement_fee = 0,
  total_payable = amount
    + coalesce(platform_fee, 0)
    - coalesce(inspection_fee_credit, 0)
where fee_model_version = 2
  and status::text in ('agreement_draft', 'pending_payment')
  and coalesce(agreement_fee, 0) <> 0;
