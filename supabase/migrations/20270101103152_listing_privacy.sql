-- Listings are public only when approved and live.
create or replace function public.can_view_hidden_property(p_property_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select auth.uid() is not null and (
    public.is_moderator_or_admin()
    or exists (select 1 from public.deals d
      where d.property_id = p_property_id
        and (auth.uid() in (d.tenant_id, d.landlord_id, d.agent_id)
          or public.is_accepted_delegate(d.id, auth.uid())
          or public.is_assigned_lawyer(d.id, auth.uid())))
    or exists (select 1 from public.inspection_bookings b
      where b.property_id = p_property_id
        and b.status::text <> 'pending_payment'
        and auth.uid() in (b.tenant_id, b.landlord_id, b.agent_id))
    or exists (select 1 from public.property_agents a
      where a.property_id = p_property_id and a.agent_id = auth.uid())
    or exists (select 1 from public.properties p
      join public.company_members m on m.company_id = p.company_id
      where p.id = p_property_id and m.member_id = auth.uid() and m.status = 'active')
  );
$$;

revoke all on function public.can_view_hidden_property(uuid) from public;
grant execute on function public.can_view_hidden_property(uuid) to anon, authenticated;

drop policy if exists properties_select on public.properties;
create policy properties_select on public.properties for select using (
  (status::text = 'active' and deleted_at is null and is_delisted is not true)
  or owner_id = auth.uid()
  or agent_id = auth.uid()
  or company_id = auth.uid()
  or public.can_view_hidden_property(id)
);

-- Only live listings can be booked.
create or replace function public.require_live_listing_for_booking()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    return new;
  end if;
  if not exists (select 1 from public.properties p
    where p.id = new.property_id and p.status::text = 'active'
      and p.deleted_at is null and p.is_delisted is not true) then
    raise exception 'This listing is not available for booking.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.require_live_listing_for_booking() from public, anon, authenticated;

drop trigger if exists trg_require_live_listing_for_booking on public.inspection_bookings;
create trigger trg_require_live_listing_for_booking
before insert on public.inspection_bookings
for each row execute function public.require_live_listing_for_booking();
