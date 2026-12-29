-- Company payout accounts and immutable company recipient snapshots.
create table if not exists public.company_payout_accounts (
  company_id uuid primary key references public.companies(id) on delete cascade,
  bank_code text not null,
  account_number text not null,
  account_name_resolved text not null,
  paystack_recipient_code text not null,
  verification_status text not null default 'pending_review'
    check (verification_status in ('pending_review', 'verified', 'rejected')),
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

alter table public.company_payout_accounts enable row level security;
revoke all on public.company_payout_accounts from anon, authenticated;
grant all on public.company_payout_accounts to service_role;

alter table public.deals
  add column if not exists payout_company_id uuid
  references public.companies(id);

create or replace function public.set_deal_payout_company()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select p.company_id
    into new.payout_company_id
  from public.properties p
  where p.id = new.property_id;

  return new;
end;
$$;

revoke execute on function public.set_deal_payout_company()
  from public, anon, authenticated;

drop trigger if exists trg_set_deal_payout_company on public.deals;

create trigger trg_set_deal_payout_company
before insert on public.deals
for each row
execute function public.set_deal_payout_company();
