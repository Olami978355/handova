create or replace function public.handova_block_self_approval()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not public.is_moderator_or_admin() and new.status::text = 'approved' then
    raise exception 'Only staff can approve' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists trg_block_self_approval on public.lawyer_verifications;
create trigger trg_block_self_approval before insert or update on public.lawyer_verifications
for each row execute function public.handova_block_self_approval();
drop trigger if exists trg_block_self_approval on public.verification_requests;
create trigger trg_block_self_approval before insert or update on public.verification_requests
for each row execute function public.handova_block_self_approval();

create or replace function public.handova_guard_lawyer_booking()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or public.is_moderator_or_admin() then return new; end if;
  if exists (select 1 from jsonb_each(to_jsonb(new)) n join jsonb_each(to_jsonb(old)) o using (key)
    where n.value is distinct from o.value and (n.key like '%verdict%' or n.key in
      ('status','lawyer_fee','platform_fee','lawyer_id','requested_by','deal_id','booking_type','paystack_reference','refund_status'))) then
    raise exception 'Not allowed to change this booking' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_lawyer_booking on public.lawyer_review_bookings;
create trigger trg_guard_lawyer_booking before update on public.lawyer_review_bookings
for each row execute function public.handova_guard_lawyer_booking();
