create or replace function public.handova_lawyer_payout_from_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' then
    insert into public.lawyer_payout_accounts (lawyer_id, account_name, account_number, bank_code, verification_status)
    select id, bank_account_name, bank_account_number, bank_code, 'pending_review' from public.profiles
    where id = new.user_id and bank_account_name is not null and bank_account_number is not null and bank_code is not null
    on conflict (lawyer_id) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists trg_lawyer_payout_from_profile on public.lawyer_verifications;
create trigger trg_lawyer_payout_from_profile after insert or update of status on public.lawyer_verifications
for each row execute function public.handova_lawyer_payout_from_profile();

insert into public.lawyer_payout_accounts (lawyer_id, account_name, account_number, bank_code, verification_status)
select p.id, p.bank_account_name, p.bank_account_number, p.bank_code, 'pending_review'
from public.profiles p join public.lawyer_verifications v on v.user_id = p.id and v.status = 'approved'
where p.bank_account_name is not null and p.bank_account_number is not null and p.bank_code is not null
on conflict (lawyer_id) do nothing;
