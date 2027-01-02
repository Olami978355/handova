-- A new company listing joins the agent's branch when they have exactly one.
create or replace function public.assign_listing_branch()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ids uuid[];
begin
  if auth.uid() is not null or new.company_id is null or new.branch_id is not null or new.agent_id is null then
    return new;
  end if;
  if not public.company_has_active_pro_max(new.company_id) then return new; end if;
  select array_agg(b.id) into v_ids
  from public.company_branch_members bm
  join public.company_branches b on b.id = bm.branch_id
  join public.company_members m
    on m.company_id = b.company_id and m.member_id = bm.member_id and m.status = 'active'
  where b.company_id = new.company_id and b.is_active and bm.member_id = new.agent_id;
  if cardinality(v_ids) = 1 then new.branch_id := v_ids[1]; end if;
  return new;
end;
$$;
revoke all on function public.assign_listing_branch() from public, anon, authenticated;
drop trigger if exists trg_assign_listing_branch on public.properties;
create trigger trg_assign_listing_branch before insert on public.properties
for each row execute function public.assign_listing_branch();
