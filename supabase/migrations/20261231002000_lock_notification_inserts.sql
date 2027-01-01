create or replace function public.handova_notify_deal_owner(p_deal_id uuid, p_approved boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v record; v_title text; v_link text := '/deals/' || p_deal_id;
begin
  select landlord_id, tenant_id into v from public.deals where id = p_deal_id;
  if not found or auth.uid() is distinct from v.tenant_id then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  v_title := case when p_approved then 'Agreement approved' else 'Agreement changes requested' end;
  if exists (select 1 from public.notifications where user_id = v.landlord_id and link = v_link
             and title = v_title and created_at > now() - interval '5 minutes') then return; end if;
  insert into public.notifications (user_id, title, body, type, link) values (v.landlord_id, v_title,
    case when p_approved then 'The tenant approved the agreement.'
         else left(coalesce(p_note, 'The tenant requested changes.'), 300) end,
    'deal_state_change', v_link);
end $$;
revoke all on function public.handova_notify_deal_owner(uuid, boolean, text) from public, anon;
grant execute on function public.handova_notify_deal_owner(uuid, boolean, text) to authenticated;

create or replace function public.handova_notify_free_inspection()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications (user_id, title, body, type, link)
  values (new.landlord_id, 'New inspection booking', 'A free inspection was booked.', 'inspection_booked', '/dashboard');
  return new;
end $$;
drop trigger if exists trg_notify_free_inspection on public.inspection_bookings;
create trigger trg_notify_free_inspection after insert on public.inspection_bookings
for each row when (new.inspection_fee = 0) execute function public.handova_notify_free_inspection();

grant execute on function public.is_moderator_or_admin() to authenticated;
drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications for insert to authenticated
with check (user_id = auth.uid() or public.is_moderator_or_admin());
