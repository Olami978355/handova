-- A lawyer cannot submit an engagement as complete without uploading
-- at least one deliverable to the private legal documents bucket.

create or replace function public.submit_legal_engagement_completion(
  p_engagement_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_engagement public.legal_engagements%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select *
    into v_engagement
  from public.legal_engagements
  where id = p_engagement_id
  for update;

  if not found
     or v_engagement.lawyer_id <> auth.uid()
     or v_engagement.status <> 'active' then
    raise exception 'Engagement not found or cannot be submitted';
  end if;

  if not exists (
    select 1
    from public.legal_service_documents d
    where d.request_id = v_engagement.request_id
      and d.uploaded_by = auth.uid()
      and d.document_type = 'lawyer_deliverable'
      and exists (
        select 1
        from storage.objects o
        where o.bucket_id = 'legal-service-documents'
          and o.name = d.storage_path
      )
  ) then
    raise exception 'Upload at least one deliverable before submitting work';
  end if;

  update public.legal_engagements
  set status = 'completion_submitted',
      completion_submitted_at = now(),
      updated_at = now()
  where id = v_engagement.id;
end;
$$;

revoke all on function public.submit_legal_engagement_completion(uuid) from public;
grant execute on function public.submit_legal_engagement_completion(uuid) to authenticated;
