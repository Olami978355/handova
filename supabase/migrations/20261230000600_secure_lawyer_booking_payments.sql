begin;

-- Remove direct customer and lawyer write policies.
drop policy if exists "lawyer_review_bookings_insert_requester"
  on public.lawyer_review_bookings;

drop policy if exists "lawyer_review_bookings_update_requester"
  on public.lawyer_review_bookings;

drop policy if exists "lawyer_review_bookings_update_lawyer"
  on public.lawyer_review_bookings;

-- Recreate the administrative policy.
drop policy if exists "lawyer_review_bookings_admin_all"
  on public.lawyer_review_bookings;

create policy "lawyer_review_bookings_admin_all"
  on public.lawyer_review_bookings
  for all
  using (
    exists (
      select 1
      from public.profiles
      where profiles.id = auth.uid()
        and profiles.role in ('admin', 'moderator')
    )
  )
  with check (
    exists (
      select 1
      from public.profiles
      where profiles.id = auth.uid()
        and profiles.role in ('admin', 'moderator')
    )
  );

-- Keep the existing requester and lawyer SELECT policies.
-- Permit requesters to update only their rating column.
create policy "lawyer_review_bookings_requester_rating"
  on public.lawyer_review_bookings
  for update
  using (auth.uid() = requested_by)
  with check (auth.uid() = requested_by);

-- Remove broad authenticated writes.
revoke insert, update
  on public.lawyer_review_bookings
  from authenticated;

-- Restore only the rating update permission.
grant update (requester_rating)
  on public.lawyer_review_bookings
  to authenticated;

grant select
  on public.lawyer_review_bookings
  to authenticated;

commit;
