-- A deal's payout company is a creation-time snapshot.
-- Privileged code must not redirect an existing deal's payout.
create or replace function public.prevent_deal_payout_company_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payout_company_id is distinct from old.payout_company_id then
    raise exception 'Deal payout company snapshot is immutable'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke execute on function public.prevent_deal_payout_company_change()
  from public, anon, authenticated;

drop trigger if exists trg_prevent_deal_payout_company_change on public.deals;
create trigger trg_prevent_deal_payout_company_change
before update of payout_company_id on public.deals
for each row execute function public.prevent_deal_payout_company_change();
