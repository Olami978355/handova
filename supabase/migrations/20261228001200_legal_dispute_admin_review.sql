-- Administrative review of legal-service disputes.
-- This records platform guidance only. It does not decide legal merits,
-- change engagement status, access private files, or move/refund funds.

create table public.legal_dispute_reviews (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null unique
    references public.legal_engagements(id) on delete restrict,
  reviewed_by uuid not null references public.profiles(id),
  outcome text not null check (outcome in (
    'platform_guidance',
    'external_resolution_recommended',
    'no_platform_action',
    'insufficient_information'
  )),
  resolution_note text not null
    check (length(trim(resolution_note)) between 20 and 2000),
  created_at timestamptz not null default now()
);

alter table public.legal_dispute_reviews enable row level security;
revoke all on public.legal_dispute_reviews from anon, authenticated;

create or replace function public.admin_list_legal_disputes()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null or not public.is_moderator_or_admin() then
    raise exception 'Admin or moderator access required';
  end if;

  select coalesce(jsonb_agg(to_jsonb(q) order by q.dispute_raised_at desc), '[]'::jsonb)
  into v_result
  from (
    select
      e.id,
      e.request_id,
      e.client_id,
      e.lawyer_id,
      e.status,
      e.agreed_scope,
      e.agreed_fee_ngn,
      e.delivery_days,
      e.dispute_reason,
      e.dispute_raised_by,
      e.dispute_raised_at,
      e.created_at,
      r.title as request_title,
      r.description as request_description,
      r.service_type,
      r.property_location,
      cp.full_name as client_name,
      lp.full_name as lawyer_name,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'file_name', d.file_name,
          'mime_type', d.mime_type,
          'file_size', d.file_size,
          'document_type', d.document_type,
          'uploaded_at', d.created_at
        ) order by d.created_at desc)
        from public.legal_service_documents d
        where d.request_id = e.request_id
      ), '[]'::jsonb) as documents,
      (
        select jsonb_build_object(
          'outcome', rev.outcome,
          'resolution_note', rev.resolution_note,
          'reviewed_at', rev.created_at
        )
        from public.legal_dispute_reviews rev
        where rev.engagement_id = e.id
      ) as review
    from public.legal_engagements e
    join public.legal_service_requests r on r.id = e.request_id
    join public.profiles cp on cp.id = e.client_id
    join public.profiles lp on lp.id = e.lawyer_id
    where e.status = 'disputed'
  ) q;

  return v_result;
end;
$$;

create or replace function public.admin_resolve_legal_dispute(
  p_engagement_id uuid,
  p_outcome text,
  p_resolution_note text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_lawyer_id uuid;
  v_request_id uuid;
  v_title text;
begin
  if auth.uid() is null or not public.is_moderator_or_admin() then
    raise exception 'Admin or moderator access required';
  end if;

  if p_outcome not in (
    'platform_guidance',
    'external_resolution_recommended',
    'no_platform_action',
    'insufficient_information'
  ) then
    raise exception 'Invalid review outcome';
  end if;

  if p_resolution_note is null
     or length(trim(p_resolution_note)) not between 20 and 2000 then
    raise exception 'Explanation must be between 20 and 2000 characters';
  end if;

  select e.client_id, e.lawyer_id, e.request_id, r.title
  into v_client_id, v_lawyer_id, v_request_id, v_title
  from public.legal_engagements e
  join public.legal_service_requests r on r.id = e.request_id
  where e.id = p_engagement_id
    and e.status = 'disputed'
  for update of e;

  if not found then
    raise exception 'Disputed legal engagement not found or already reviewed';
  end if;

  insert into public.legal_dispute_reviews (
    engagement_id, reviewed_by, outcome, resolution_note
  ) values (
    p_engagement_id, auth.uid(), p_outcome, trim(p_resolution_note)
  );

  insert into public.notifications (user_id, title, body, type, link)
  values
    (
      v_client_id,
      'Legal dispute review completed',
      'Handova has completed an administrative review of "' || v_title ||
      '". Review outcome: ' || replace(p_outcome, '_', ' ') ||
      '. Administrative explanation: ' || trim(p_resolution_note),
      'legal_dispute_reviewed',
      '/dashboard'
    ),
    (
      v_lawyer_id,
      'Legal dispute review completed',
      'Handova has completed an administrative review of "' || v_title ||
      '". Review outcome: ' || replace(p_outcome, '_', ' ') ||
      '. Administrative explanation: ' || trim(p_resolution_note),
      'legal_dispute_reviewed',
      '/dashboard'
    );

  -- Deliberately leave legal_engagements.status as 'disputed'.
end;
$$;

revoke all on function public.admin_list_legal_disputes() from public, anon;
revoke all on function public.admin_resolve_legal_dispute(uuid, text, text) from public, anon;
grant execute on function public.admin_list_legal_disputes() to authenticated;
grant execute on function public.admin_resolve_legal_dispute(uuid, text, text) to authenticated;
