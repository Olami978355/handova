-- The company's profile photo is its logo.
create or replace function public.sync_company_logo()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.role::text = 'company' and (new.avatar_url is null or position('/storage/v1/object/public/avatars/' || new.id || '/' in new.avatar_url) > 0) then
    begin
      update public.companies set logo_url = new.avatar_url where id = new.id and logo_url is distinct from new.avatar_url;
    exception when others then raise warning 'Logo not synced';
    end;
  end if;
  return new;
end;
$$;
revoke all on function public.sync_company_logo() from public, anon, authenticated;
drop trigger if exists trg_sync_company_logo on public.profiles;
create trigger trg_sync_company_logo after insert or update of avatar_url on public.profiles
for each row execute function public.sync_company_logo();

update public.companies c set logo_url = p.avatar_url from public.profiles p
where p.id = c.id and position('/storage/v1/object/public/avatars/' || p.id || '/' in p.avatar_url) > 0;

-- Branch reports. Value only for those allowed to see money.
create or replace function public.branch_stats(p_branch_id uuid)
returns json language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.company_user_can_access_branch(p_branch_id, 'view_reports') then json_build_object(
    'listings', (select count(*) from public.properties where branch_id = p_branch_id and deleted_at is null),
    'inspections', (select count(*) from public.inspection_bookings b join public.properties p on p.id = b.property_id
      where p.branch_id = p_branch_id and b.status::text <> 'pending_payment'),
    'deals', (select count(*) from public.deals where branch_id = p_branch_id and status::text not in ('cancelled', 'refunded', 'rejected')),
    'completed', (select count(*) from public.deals where branch_id = p_branch_id and status::text = 'completed'),
    'value', case when public.company_user_can_access_branch(p_branch_id, 'view_financials') then
      (select coalesce(sum(coalesce(total_payable, amount)), 0) from public.deals
       where branch_id = p_branch_id and status::text not in ('cancelled', 'refunded', 'rejected')) end
  ) end;
$$;
revoke all on function public.branch_stats(uuid) from public, anon;
grant execute on function public.branch_stats(uuid) to authenticated;
