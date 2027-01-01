create or replace function public.guard_company_branch_member_write()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_company_id uuid;
begin
  select company_id into v_company_id from public.company_branches
  where id = case when tg_op = 'DELETE' then old.branch_id else new.branch_id end;

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.company_members
        where company_id = v_company_id and member_id = old.member_id and status = 'active') then
      return old;
    end if;
  end if;

  if v_company_id is null or auth.uid() is distinct from v_company_id
     or not public.company_has_active_pro_max(v_company_id) then
    raise exception 'An active Pro Max subscription and company-owner access are required to manage branch assignments.'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  new.updated_at := now();
  return new;
end $$;

create or replace function public.handova_remove_branch_access()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.company_branch_members bm using public.company_branches b
  where bm.branch_id = b.id and b.company_id = new.company_id and bm.member_id = new.member_id;
  return new;
end $$;

drop trigger if exists trg_remove_branch_access on public.company_members;
create trigger trg_remove_branch_access after update of status on public.company_members
for each row when (new.status = 'removed') execute function public.handova_remove_branch_access();

delete from public.company_branch_members bm using public.company_branches b
where bm.branch_id = b.id and not exists (select 1 from public.company_members cm
  where cm.company_id = b.company_id and cm.member_id = bm.member_id and cm.status = 'active');
