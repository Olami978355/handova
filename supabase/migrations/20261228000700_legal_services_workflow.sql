-- Handova legal services: request -> proposal -> engagement.
-- No payment collection, escrow, or automatic refunds in this migration.
-- Legacy lawyer_review_bookings remain untouched.

create table public.legal_service_requests (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles(id),
  lawyer_id uuid not null references public.profiles(id),
  property_id uuid references public.properties(id) on delete set null,
  service_type text not null check (service_type in (
    'tenancy_agreement_review',
    'property_title_review',
    'agreement_drafting',
    'property_due_diligence',
    'conveyancing',
    'property_legal_advice',
    'other'
  )),
  title text not null check (length(trim(title)) between 5 and 160),
  description text not null check (length(trim(description)) between 20 and 10000),
  property_location text,
  preferred_completion_date date,
  status text not null default 'awaiting_proposal'
    check (status in (
      'awaiting_proposal',
      'proposal_received',
      'proposal_declined',
      'engaged',
      'cancelled',
      'completed'
    )),
  proposal_declined_at timestamptz,
  proposal_declined_by uuid references public.profiles(id),
  proposal_decline_reason text,
  cancelled_by uuid references public.profiles(id),
  cancellation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (client_id <> lawyer_id)
);

create index legal_service_requests_client_idx
  on public.legal_service_requests(client_id, created_at desc);
create index legal_service_requests_lawyer_idx
  on public.legal_service_requests(lawyer_id, status, created_at desc);

create table public.legal_service_offers (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.legal_service_requests(id),
  lawyer_id uuid not null references public.profiles(id),
  scope_of_work text not null check (length(trim(scope_of_work)) between 20 and 10000),
  fee_ngn numeric(14,2) not null check (fee_ngn > 0),
  delivery_days integer not null check (delivery_days between 1 and 365),
  additional_terms text,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_id),
  unique (id, request_id)
);

create index legal_service_offers_lawyer_idx
  on public.legal_service_offers(lawyer_id, created_at desc);

create table public.legal_engagements (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.legal_service_requests(id),
  offer_id uuid not null unique,
  client_id uuid not null references public.profiles(id),
  lawyer_id uuid not null references public.profiles(id),
  agreed_scope text not null,
  agreed_fee_ngn numeric(14,2) not null check (agreed_fee_ngn > 0),
  delivery_days integer not null check (delivery_days between 1 and 365),
  status text not null default 'active'
    check (status in (
      'active',
      'completion_submitted',
      'completed',
      'cancelled',
      'disputed'
    )),
  completion_submitted_at timestamptz,
  completed_at timestamptz,
  dispute_reason text,
  dispute_raised_by uuid references public.profiles(id),
  dispute_raised_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (offer_id, request_id)
    references public.legal_service_offers(id, request_id)
);

create index legal_engagements_client_idx
  on public.legal_engagements(client_id, status, created_at desc);
create index legal_engagements_lawyer_idx
  on public.legal_engagements(lawyer_id, status, created_at desc);

-- Documents are private and tied to a specific legal request.
create table public.legal_service_documents (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.legal_service_requests(id),
  uploaded_by uuid not null references public.profiles(id),
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null,
  file_size bigint not null check (file_size > 0 and file_size <= 26214400),
  document_type text not null
    check (document_type in ('client_document', 'lawyer_deliverable')),
  created_at timestamptz not null default now(),
  check (
    storage_path like request_id::text || '/' || uploaded_by::text || '/%'
  ),
  check (storage_path !~ '(^|/)\\.\\.?(/|$)')
);

create index legal_service_documents_request_idx
  on public.legal_service_documents(request_id, created_at);

-- A legal request gets one dedicated conversation. Existing property chats
-- remain unchanged and may continue to have a null property_id.
alter table public.conversations
  add column legal_request_id uuid
  references public.legal_service_requests(id) on delete cascade;

create unique index conversations_legal_request_unique
  on public.conversations(legal_request_id)
  where legal_request_id is not null;

-- Prevent a participant from attaching somebody else's legal request to a chat.
create or replace function public.validate_legal_conversation_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_lawyer_id uuid;
begin
  if new.legal_request_id is null then
    return new;
  end if;

  select client_id, lawyer_id
    into v_client_id, v_lawyer_id
  from public.legal_service_requests
  where id = new.legal_request_id;

  if not found
     or new.property_id is not null
     or array_length(new.participant_ids, 1) <> 2
     or not (v_client_id = any(new.participant_ids))
     or not (v_lawyer_id = any(new.participant_ids)) then
    raise exception 'Invalid legal service conversation participants';
  end if;

  return new;
end;
$$;

revoke all on function public.validate_legal_conversation_link() from public;

create trigger validate_legal_conversation_link
before insert or update of legal_request_id, participant_ids, property_id
on public.conversations
for each row execute function public.validate_legal_conversation_link();

-- Create or return the one conversation belonging to this legal request.
create or replace function public.create_legal_service_conversation(p_request_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_lawyer_id uuid;
  v_conversation_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select client_id, lawyer_id
    into v_client_id, v_lawyer_id
  from public.legal_service_requests
  where id = p_request_id
    and (client_id = auth.uid() or lawyer_id = auth.uid());

  if not found then
    raise exception 'Legal request not found or access denied';
  end if;

  insert into public.conversations (
    legal_request_id,
    property_id,
    participant_ids,
    last_message_at
  )
  values (
    p_request_id,
    null,
    array[v_client_id, v_lawyer_id],
    now()
  )
  on conflict (legal_request_id) where legal_request_id is not null
  do nothing;

  select id into v_conversation_id
  from public.conversations
  where legal_request_id = p_request_id;

  if v_conversation_id is null then
    raise exception 'Unable to create legal service conversation';
  end if;

  return v_conversation_id;
end;
$$;

revoke all on function public.create_legal_service_conversation(uuid) from public;
grant execute on function public.create_legal_service_conversation(uuid) to authenticated;

alter table public.legal_service_requests enable row level security;
alter table public.legal_service_offers enable row level security;
alter table public.legal_engagements enable row level security;
alter table public.legal_service_documents enable row level security;

-- Requests: only the client and the specifically selected lawyer can read.
create policy legal_requests_participant_read
on public.legal_service_requests for select
to authenticated
using (auth.uid() = client_id or auth.uid() = lawyer_id);

create policy legal_requests_client_insert
on public.legal_service_requests for insert
to authenticated
with check (
  auth.uid() = client_id
  and exists (
    select 1 from public.lawyer_verifications lv
    where lv.user_id = lawyer_id
      and lv.status = 'approved'
  )
);

-- No direct updates to request status. Lifecycle changes use controlled RPCs.

-- A selected, approved lawyer can create one proposal for the request.
create policy legal_offers_participant_read
on public.legal_service_offers for select
to authenticated
using (
  auth.uid() = lawyer_id
  or exists (
    select 1 from public.legal_service_requests r
    where r.id = request_id and r.client_id = auth.uid()
  )
);

create policy legal_offers_selected_lawyer_insert
on public.legal_service_offers for insert
to authenticated
with check (
  auth.uid() = lawyer_id
  and status = 'pending'
  and exists (
    select 1
    from public.legal_service_requests r
    join public.lawyer_verifications lv
      on lv.user_id = r.lawyer_id and lv.status = 'approved'
    where r.id = request_id
      and r.lawyer_id = auth.uid()
      and r.status = 'awaiting_proposal'
  )
);

-- Offer status and terms cannot be directly edited by clients or lawyers.

create policy legal_engagements_participant_read
on public.legal_engagements for select
to authenticated
using (auth.uid() = client_id or auth.uid() = lawyer_id);

-- No direct insert/update/delete on engagements. RPCs control the lifecycle.

create policy legal_documents_participant_read
on public.legal_service_documents for select
to authenticated
using (
  exists (
    select 1 from public.legal_service_requests r
    where r.id = request_id
      and (r.client_id = auth.uid() or r.lawyer_id = auth.uid())
  )
);

create policy legal_documents_participant_insert
on public.legal_service_documents for insert
to authenticated
with check (
  auth.uid() = uploaded_by
  and exists (
    select 1
    from public.legal_service_requests r
    where r.id = request_id
      and (
        (
          r.client_id = auth.uid()
          and document_type = 'client_document'
          and r.status in (
            'awaiting_proposal',
            'proposal_received',
            'proposal_declined',
            'engaged'
          )
        )
        or (
          r.lawyer_id = auth.uid()
          and document_type = 'lawyer_deliverable'
          and exists (
            select 1 from public.legal_engagements e
            where e.request_id = r.id
              and e.lawyer_id = auth.uid()
              and e.status in ('active', 'completion_submitted')
          )
        )
      )
  )
);

grant select, insert on public.legal_service_requests to authenticated;
grant select, insert on public.legal_service_offers to authenticated;
grant select on public.legal_engagements to authenticated;
grant select, insert on public.legal_service_documents to authenticated;

-- A proposal changes the request's visible lifecycle state.
create or replace function public.mark_legal_request_proposal_received()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.legal_service_requests
  set status = 'proposal_received', updated_at = now()
  where id = new.request_id and status = 'awaiting_proposal';
  return new;
end;
$$;

revoke all on function public.mark_legal_request_proposal_received() from public;

create trigger legal_offer_marks_request_received
after insert on public.legal_service_offers
for each row execute function public.mark_legal_request_proposal_received();

-- Client accepts the selected lawyer's proposal atomically.
create or replace function public.accept_legal_service_offer(p_offer_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer public.legal_service_offers%rowtype;
  v_request public.legal_service_requests%rowtype;
  v_engagement_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select r.* into v_request
  from public.legal_service_requests r
  join public.legal_service_offers o on o.request_id = r.id
  where o.id = p_offer_id
  for update of r;

  if not found or v_request.client_id <> auth.uid() then
    raise exception 'Proposal not found or you are not authorized to accept it';
  end if;

  select * into v_offer
  from public.legal_service_offers
  where id = p_offer_id
    and request_id = v_request.id
  for update;

  if not found then
    raise exception 'Proposal not found';
  end if;

  if v_request.status <> 'proposal_received'
     or v_offer.status <> 'pending'
     or v_offer.lawyer_id <> v_request.lawyer_id then
    raise exception 'This proposal is no longer available';
  end if;

  if not exists (
    select 1 from public.lawyer_verifications lv
    where lv.user_id = v_request.lawyer_id and lv.status = 'approved'
  ) then
    raise exception 'Lawyer is no longer approved';
  end if;

  update public.legal_service_offers
  set status = 'accepted', updated_at = now()
  where id = p_offer_id and status = 'pending';

  if not found then
    raise exception 'Proposal has already been processed';
  end if;

  insert into public.legal_engagements (
    request_id, offer_id, client_id, lawyer_id,
    agreed_scope, agreed_fee_ngn, delivery_days
  )
  values (
    v_request.id, v_offer.id, v_request.client_id, v_request.lawyer_id,
    v_offer.scope_of_work, v_offer.fee_ngn, v_offer.delivery_days
  )
  returning id into v_engagement_id;

  update public.legal_service_requests
  set status = 'engaged', updated_at = now()
  where id = v_request.id;

  return v_engagement_id;
end;
$$;

revoke all on function public.accept_legal_service_offer(uuid) from public;
grant execute on function public.accept_legal_service_offer(uuid) to authenticated;

-- Lawyer submits completed work; client explicitly confirms completion.
create or replace function public.submit_legal_engagement_completion(p_engagement_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.legal_engagements
  set status = 'completion_submitted',
      completion_submitted_at = now(),
      updated_at = now()
  where id = p_engagement_id
    and lawyer_id = auth.uid()
    and status = 'active';

  if not found then
    raise exception 'Engagement not found or cannot be submitted';
  end if;
end;
$$;

revoke all on function public.submit_legal_engagement_completion(uuid) from public;
grant execute on function public.submit_legal_engagement_completion(uuid) to authenticated;

create or replace function public.confirm_legal_engagement_completion(p_engagement_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_id uuid;
begin
  update public.legal_engagements
  set status = 'completed',
      completed_at = now(),
      updated_at = now()
  where id = p_engagement_id
    and client_id = auth.uid()
    and status = 'completion_submitted'
  returning request_id into v_request_id;

  if not found then
    raise exception 'Engagement not found or completion is not awaiting confirmation';
  end if;

  update public.legal_service_requests
  set status = 'completed', updated_at = now()
  where id = v_request_id;
end;
$$;

revoke all on function public.confirm_legal_engagement_completion(uuid) from public;
grant execute on function public.confirm_legal_engagement_completion(uuid) to authenticated;

-- Client declines the single proposal; a new request is needed for another lawyer.
create or replace function public.decline_legal_service_offer(
  p_offer_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer public.legal_service_offers%rowtype;
  v_request public.legal_service_requests%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select * into v_offer
  from public.legal_service_offers
  where id = p_offer_id;

  if not found then
    raise exception 'Proposal not found';
  end if;

  select * into v_request
  from public.legal_service_requests
  where id = v_offer.request_id
  for update;

  if not found or v_request.client_id <> auth.uid() then
    raise exception 'You are not authorized to decline this proposal';
  end if;

  if v_request.status <> 'proposal_received'
     or v_offer.status <> 'pending' then
    raise exception 'This proposal is no longer available';
  end if;

  if p_reason is not null and length(trim(p_reason)) > 1000 then
    raise exception 'Decline reason must not exceed 1000 characters';
  end if;

  update public.legal_service_offers
  set status = 'declined', updated_at = now()
  where id = p_offer_id and status = 'pending';

  if not found then
    raise exception 'This proposal is no longer available';
  end if;

  update public.legal_service_requests
  set status = 'proposal_declined',
      proposal_declined_at = now(),
      proposal_declined_by = auth.uid(),
      proposal_decline_reason = nullif(trim(p_reason), ''),
      updated_at = now()
  where id = v_request.id;
end;
$$;

revoke all on function public.decline_legal_service_offer(uuid, text) from public;
grant execute on function public.decline_legal_service_offer(uuid, text) to authenticated;

-- Client can cancel before an engagement is created.
create or replace function public.cancel_legal_service_request(
  p_request_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.legal_service_requests%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if p_reason is null or length(trim(p_reason)) not between 10 and 1000 then
    raise exception 'Cancellation reason must be between 10 and 1000 characters';
  end if;

  select * into v_request
  from public.legal_service_requests
  where id = p_request_id
  for update;

  if not found or v_request.client_id <> auth.uid() then
    raise exception 'Request not found or you are not authorized to cancel it';
  end if;

  if v_request.status not in ('awaiting_proposal', 'proposal_received') then
    raise exception 'This request can no longer be cancelled directly';
  end if;

  update public.legal_service_offers
  set status = 'withdrawn', updated_at = now()
  where request_id = p_request_id and status = 'pending';

  update public.legal_service_requests
  set status = 'cancelled',
      cancelled_by = auth.uid(),
      cancellation_reason = trim(p_reason),
      updated_at = now()
  where id = p_request_id;
end;
$$;

revoke all on function public.cancel_legal_service_request(uuid, text) from public;
grant execute on function public.cancel_legal_service_request(uuid, text) to authenticated;

-- Either participant can raise a dispute; neither can directly change its status.
create or replace function public.raise_legal_engagement_dispute(
  p_engagement_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if p_reason is null or length(trim(p_reason)) not between 10 and 2000 then
    raise exception 'Dispute reason must be between 10 and 2000 characters';
  end if;

  update public.legal_engagements
  set status = 'disputed',
      dispute_reason = trim(p_reason),
      dispute_raised_by = auth.uid(),
      dispute_raised_at = now(),
      updated_at = now()
  where id = p_engagement_id
    and (client_id = auth.uid() or lawyer_id = auth.uid())
    and status in ('active', 'completion_submitted');

  if not found then
    raise exception 'Engagement not found or cannot be disputed';
  end if;
end;
$$;

revoke all on function public.raise_legal_engagement_dispute(uuid, text) from public;
grant execute on function public.raise_legal_engagement_dispute(uuid, text) to authenticated;

-- Private bucket. Path: request_id/uploader_user_id/filename
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'legal-service-documents',
  'legal-service-documents',
  false,
  26214400,
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]::text[]
)
on conflict (id) do update
set public = false,
    file_size_limit = 26214400,
    allowed_mime_types = excluded.allowed_mime_types;

create policy legal_service_documents_storage_read
on storage.objects for select
to authenticated
using (
  bucket_id = 'legal-service-documents'
  and exists (
    select 1 from public.legal_service_requests r
    where r.id::text = (storage.foldername(name))[1]
      and (r.client_id = auth.uid() or r.lawyer_id = auth.uid())
  )
);

create policy legal_service_documents_storage_insert
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'legal-service-documents'
  and (storage.foldername(name))[2] = auth.uid()::text
  and exists (
    select 1 from public.legal_service_requests r
    where r.id::text = (storage.foldername(name))[1]
      and (
        (
          r.client_id = auth.uid()
          and r.status in (
            'awaiting_proposal',
            'proposal_received',
            'proposal_declined',
            'engaged'
          )
        )
        or (
          r.lawyer_id = auth.uid()
          and exists (
            select 1 from public.legal_engagements e
            where e.request_id = r.id
              and e.lawyer_id = auth.uid()
              and e.status in ('active', 'completion_submitted')
          )
        )
      )
  )
);

-- No client-side update/delete policy: uploaded legal records are immutable
-- through ordinary authenticated storage operations.
