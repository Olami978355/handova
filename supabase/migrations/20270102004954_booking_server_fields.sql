-- Users cannot set server fields on a new booking.
create or replace function public.require_live_listing_for_booking()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    return new;
  end if;
  if not exists (select 1 from public.properties p
    where p.id = new.property_id and p.status::text = 'active'
      and p.deleted_at is null and p.is_delisted is not true) then
    raise exception 'This listing is not available for booking.' using errcode = '42501';
  end if;
  new.paystack_refund_reference := null;
  new.refund_percentage := null;
  new.refund_amount := null;
  new.processed_at := null;
  new.dispute_reason := null;
  new.dispute_evidence_urls := '{}';
  new.dispute_resolution := null;
  new.resolved_by := null;
  new.tenant_decision_deadline := null;
  new.paystack_transfer_reference := null;
  new.paystack_transfer_code := null;
  return new;
end;
$$;

-- The old inspections table is no longer used.
revoke insert, update, delete, truncate on public.inspections from anon, authenticated;
