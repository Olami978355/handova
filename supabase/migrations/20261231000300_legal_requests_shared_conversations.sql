-- A people-first conversation can serve multiple distinct legal requests.
-- Keep the legacy conversations.legal_request_id column for old records.
alter table public.legal_service_requests
  add column if not exists conversation_id uuid
  references public.conversations(id) on delete set null;

create index if not exists legal_service_requests_conversation_id_idx
  on public.legal_service_requests(conversation_id)
  where conversation_id is not null;

-- Reuse the canonical people-to-people conversation for each legal request.
create or replace function public.create_legal_service_conversation(p_request_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_lawyer_id uuid;
  v_other_user_id uuid;
  v_conversation_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select client_id, lawyer_id
    into v_client_id, v_lawyer_id
  from public.legal_service_requests
  where id = p_request_id
    and (client_id = auth.uid() or lawyer_id = auth.uid())
  for update;

  if not found then
    raise exception 'Legal request not found or access denied';
  end if;

  v_other_user_id := case
    when auth.uid() = v_client_id then v_lawyer_id
    else v_client_id
  end;

  v_conversation_id :=
    public.find_or_create_direct_conversation(v_other_user_id);

  update public.legal_service_requests
  set conversation_id = v_conversation_id
  where id = p_request_id;

  return v_conversation_id;
end;
$$;

revoke all on function public.create_legal_service_conversation(uuid) from public;
grant execute on function public.create_legal_service_conversation(uuid) to authenticated;
