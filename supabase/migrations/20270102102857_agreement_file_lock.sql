-- Users cannot replace a deal's agreement file or link.
create or replace function public.block_client_agreement_file()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated')
     and (new.agreement_url is distinct from old.agreement_url
       or new.agreement_path is distinct from old.agreement_path) then
    raise exception 'The agreement file can only be changed by Handova' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_block_client_agreement_file on public.deals;
create trigger trg_block_client_agreement_file before update on public.deals
for each row execute function public.block_client_agreement_file();
