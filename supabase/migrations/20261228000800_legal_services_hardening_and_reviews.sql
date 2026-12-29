-- Tighten legal request creation and establish verified-completion reviews.
-- No payment, escrow, or legacy booking changes.

-- Remove the unsupported catch-all service.
alter table public.legal_service_requests
  drop constraint if exists legal_service_requests_service_type_check;

alter table public.legal_service_requests
  add constraint legal_service_requests_service_type_check
  check (service_type in (
    'tenancy_agreement_review',
    'property_title_review',
    'agreement_drafting',
    'property_due_diligence',
    'conveyancing',
    'property_legal_advice'
  ));

-- Clients may only create a fresh request; lifecycle fields remain server-controlled.
drop policy if exists legal_requests_client_insert
  on public.legal_service_requests;

create policy legal_requests_client_insert
on public.legal_service_requests for insert
to authenticated
with check (
  auth.uid() = client_id
  and status = 'awaiting_proposal'
  and proposal_declined_at is null
  and proposal_declined_by is null
  and proposal_decline_reason is null
  and cancelled_by is null
  and cancellation_reason is null
  and exists (
    select 1
    from public.lawyer_verifications lv
    where lv.user_id = lawyer_id
      and lv.status = 'approved'
      and (
        (service_type = 'tenancy_agreement_review'
          and lv.specialty in ('tenancy', 'both'))
        or
        (service_type in ('property_title_review', 'property_due_diligence', 'conveyancing')
          and lv.specialty in ('property_title', 'both'))
        or
        (service_type in ('agreement_drafting', 'property_legal_advice')
          and lv.specialty in ('tenancy', 'property_title', 'both'))
      )
  )
);

-- Enforce the same practice-area rule at the database boundary.
create or replace function public.validate_legal_service_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'awaiting_proposal'
     or new.proposal_declined_at is not null
     or new.proposal_declined_by is not null
     or new.proposal_decline_reason is not null
     or new.cancelled_by is not null
     or new.cancellation_reason is not null then
    raise exception 'A new legal request must start in awaiting_proposal';
  end if;

  if not exists (
    select 1
    from public.lawyer_verifications lv
    where lv.user_id = new.lawyer_id
      and lv.status = 'approved'
      and (
        (new.service_type = 'tenancy_agreement_review'
          and lv.specialty in ('tenancy', 'both'))
        or
        (new.service_type in ('property_title_review', 'property_due_diligence', 'conveyancing')
          and lv.specialty in ('property_title', 'both'))
        or
        (new.service_type in ('agreement_drafting', 'property_legal_advice')
          and lv.specialty in ('tenancy', 'property_title', 'both'))
      )
  ) then
    raise exception 'This lawyer is not approved for the selected legal service';
  end if;

  return new;
end;
$$;

revoke all on function public.validate_legal_service_request() from public;

drop trigger if exists validate_legal_service_request
  on public.legal_service_requests;

create trigger validate_legal_service_request
before insert on public.legal_service_requests
for each row execute function public.validate_legal_service_request();

-- A lawyer must still be approved when submitting a proposal.
create or replace function public.validate_legal_service_offer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.legal_service_requests%rowtype;
begin
  select * into v_request
  from public.legal_service_requests
  where id = new.request_id;

  if not found
     or v_request.lawyer_id <> new.lawyer_id
     or v_request.status <> 'awaiting_proposal'
     or new.status <> 'pending'
     or not exists (
       select 1 from public.lawyer_verifications lv
       where lv.user_id = new.lawyer_id
         and lv.status = 'approved'
     ) then
    raise exception 'This legal request is not available for a proposal';
  end if;

  return new;
end;
$$;

revoke all on function public.validate_legal_service_offer() from public;

drop trigger if exists validate_legal_service_offer
  on public.legal_service_offers;

create trigger validate_legal_service_offer
before insert on public.legal_service_offers
for each row execute function public.validate_legal_service_offer();

-- Public reputation is based only on client-confirmed completed engagements.
create table public.legal_engagement_reviews (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null unique
    references public.legal_engagements(id),
  client_id uuid not null references public.profiles(id),
  lawyer_id uuid not null references public.profiles(id),
  rating integer not null check (rating between 1 and 5),
  review_text text,
  created_at timestamptz not null default now(),
  check (
    review_text is null
    or length(trim(review_text)) between 20 and 2000
  )
);

create index legal_engagement_reviews_lawyer_idx
  on public.legal_engagement_reviews(lawyer_id, created_at desc);

alter table public.legal_engagement_reviews enable row level security;

-- Expose only non-identifying review fields publicly.
revoke all on public.legal_engagement_reviews from anon, authenticated;

create or replace view public.legal_lawyer_reviews as
select lawyer_id, rating, review_text, created_at
from public.legal_engagement_reviews;

revoke all on public.legal_lawyer_reviews from public;
grant select on public.legal_lawyer_reviews to anon, authenticated;

-- No direct review inserts, edits, or deletes. One review per completed engagement.
create or replace function public.submit_legal_engagement_review(
  p_engagement_id uuid,
  p_rating integer,
  p_review_text text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_engagement public.legal_engagements%rowtype;
  v_review_id uuid;
  v_review_text text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'Rating must be between 1 and 5';
  end if;

  v_review_text := nullif(trim(p_review_text), '');

  if v_review_text is not null
     and length(v_review_text) not between 20 and 2000 then
    raise exception 'Review must be between 20 and 2000 characters';
  end if;

  select * into v_engagement
  from public.legal_engagements
  where id = p_engagement_id
  for update;

  if not found
     or v_engagement.client_id <> auth.uid()
     or v_engagement.status <> 'completed' then
    raise exception 'Only the client may review a completed engagement';
  end if;

  insert into public.legal_engagement_reviews (
    engagement_id, client_id, lawyer_id, rating, review_text
  )
  values (
    v_engagement.id,
    v_engagement.client_id,
    v_engagement.lawyer_id,
    p_rating,
    v_review_text
  )
  returning id into v_review_id;

  return v_review_id;
exception
  when unique_violation then
    raise exception 'A review has already been submitted for this engagement';
end;
$$;

revoke all on function public.submit_legal_engagement_review(uuid, integer, text)
  from public;

grant execute on function public.submit_legal_engagement_review(uuid, integer, text)
  to authenticated;
