alter table public.conversations add column if not exists legal_lawyer_id uuid references public.profiles(id);
alter table public.messages add column if not exists legal_offer_id uuid references public.legal_service_offers(id);
create unique index if not exists conversations_legal_chat on public.conversations
  (legal_lawyer_id, least(participant_ids[1], participant_ids[2]), greatest(participant_ids[1], participant_ids[2]))
  where legal_lawyer_id is not null;

create or replace function public.handova_guard_conversation() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated','anon') then return new; end if;
  if tg_op = 'INSERT' then
    if new.legal_lawyer_id is not null or new.legal_request_id is not null then raise exception 'Not allowed'; end if;
  elsif new.participant_ids is distinct from old.participant_ids or new.legal_lawyer_id is distinct from old.legal_lawyer_id
     or new.legal_request_id is distinct from old.legal_request_id then
    raise exception 'Not allowed';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_conversation on public.conversations;
create trigger trg_guard_conversation before insert or update on public.conversations
for each row execute function public.handova_guard_conversation();

create or replace function public.handova_guard_message() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated','anon') then return new; end if;
  if tg_op = 'INSERT' then
    if new.legal_offer_id is not null then raise exception 'Not allowed'; end if;
    return new;
  end if;
  if new.sender_id is distinct from old.sender_id or new.conversation_id is distinct from old.conversation_id
     or new.legal_offer_id is distinct from old.legal_offer_id then raise exception 'Not allowed'; end if;
  if old.sender_id <> auth.uid() and (
       (to_jsonb(new) - 'read' - 'deleted_for') <> (to_jsonb(old) - 'read' - 'deleted_for')
       or array_remove(coalesce(new.deleted_for::text[], '{}'), auth.uid()::text)
          <> array_remove(coalesce(old.deleted_for::text[], '{}'), auth.uid()::text)) then
    raise exception 'Not allowed';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_message on public.messages;
create trigger trg_guard_message before insert or update on public.messages
for each row execute function public.handova_guard_message();

create or replace function public.find_or_create_direct_conversation(p_other_user_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); v uuid;
begin
  if me is null or p_other_user_id is null or p_other_user_id = me
     or not exists (select 1 from auth.users where id = p_other_user_id) then
    raise exception 'Invalid conversation participant'; end if;
  perform pg_advisory_xact_lock(hashtextextended(least(me, p_other_user_id)::text || ':' || greatest(me, p_other_user_id)::text, 0));
  if exists (select 1 from blocked_users where (blocker_id = me and blocked_id = p_other_user_id)
      or (blocker_id = p_other_user_id and blocked_id = me)) then
    raise exception 'Messaging is unavailable between these users'; end if;
  select id into v from conversations
  where participant_ids @> array[me, p_other_user_id] and legal_lawyer_id is null and legal_request_id is null
  order by created_at, id limit 1;
  if v is null then
    insert into conversations (participant_ids, last_message_at) values (array[me, p_other_user_id], now()) returning id into v;
  end if;
  return v;
end $$;

create or replace function public.handova_open_legal_chat(p_lawyer uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); v uuid;
begin
  if me is null or me = p_lawyer
     or not exists (select 1 from lawyer_verifications where user_id = p_lawyer and status = 'approved')
     or exists (select 1 from blocked_users where (blocker_id = me and blocked_id = p_lawyer)
       or (blocker_id = p_lawyer and blocked_id = me)) then
    raise exception 'This lawyer is unavailable'; end if;
  insert into conversations (participant_ids, legal_lawyer_id, last_message_at)
  values (array[me, p_lawyer], p_lawyer, now()) on conflict do nothing;
  select id into v from conversations where legal_lawyer_id = p_lawyer and participant_ids @> array[me, p_lawyer];
  return v;
end $$;

alter table public.legal_service_requests drop constraint if exists legal_service_requests_service_type_check;
alter table public.legal_service_requests add constraint legal_service_requests_service_type_check check (service_type in
  ('general','tenancy_agreement_review','property_title_review','agreement_drafting','property_due_diligence','conveyancing','property_legal_advice'));

create or replace function public.validate_legal_service_request() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'awaiting_proposal' or new.proposal_declined_at is not null or new.proposal_declined_by is not null
     or new.proposal_decline_reason is not null or new.cancelled_by is not null or new.cancellation_reason is not null then
    raise exception 'A new legal request must start in awaiting_proposal'; end if;
  if not exists (select 1 from lawyer_verifications lv where lv.user_id = new.lawyer_id and lv.status = 'approved' and (
      new.service_type in ('general','agreement_drafting','property_legal_advice')
      or (new.service_type = 'tenancy_agreement_review' and lv.specialty in ('tenancy','both'))
      or (new.service_type in ('property_title_review','property_due_diligence','conveyancing') and lv.specialty in ('property_title','both')))) then
    raise exception 'This lawyer is not approved for the selected legal service'; end if;
  return new;
end $$;

create or replace function public.handova_send_legal_quote(p_conversation uuid, p_title text, p_scope text, p_fee numeric, p_days int)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); client uuid; r uuid; o uuid;
begin
  select case when participant_ids[1] = me then participant_ids[2] else participant_ids[1] end into client
  from conversations where id = p_conversation and legal_lawyer_id = me for update;
  if client is null then raise exception 'Only the lawyer can send a quote here'; end if;
  if p_fee is null or p_fee <> trunc(p_fee) or p_fee < 1000 or p_fee > 100000000 then
    raise exception 'Enter a fee in whole naira, from 1,000'; end if;
  if not exists (select 1 from lawyer_payout_accounts where lawyer_id = me and verification_status = 'approved'
      and paystack_subaccount_code is not null) then
    raise exception 'Your payout account must be approved first'; end if;
  if exists (select 1 from legal_service_offers f join legal_service_requests q on q.id = f.request_id
      where q.conversation_id = p_conversation and f.status = 'pending' and f.created_at > now() - interval '7 days') then
    raise exception 'A quote is already waiting for a reply'; end if;
  insert into legal_service_requests (client_id, lawyer_id, service_type, title, description, status)
  values (client, me, 'general', trim(p_title), trim(p_scope), 'awaiting_proposal') returning id into r;
  update legal_service_requests set conversation_id = p_conversation where id = r;
  insert into legal_service_offers (request_id, lawyer_id, scope_of_work, fee_ngn, delivery_days, status)
  values (r, me, trim(p_scope), p_fee, p_days, 'pending') returning id into o;
  insert into messages (conversation_id, sender_id, content, message_type, legal_offer_id)
  values (p_conversation, me, 'Quote: ' || trim(p_title), 'text', o);
  update conversations set last_message = 'Quote: ' || trim(p_title), last_message_at = now() where id = p_conversation;
  return o;
end $$;

create or replace function public.handova_expire_legal_quote() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'accepted' and old.status = 'pending' and old.created_at < now() - interval '7 days' then
    raise exception 'This quote has expired'; end if;
  return new;
end $$;
drop trigger if exists trg_expire_legal_quote on public.legal_service_offers;
create trigger trg_expire_legal_quote before update on public.legal_service_offers
for each row execute function public.handova_expire_legal_quote();

revoke all on function public.handova_open_legal_chat(uuid), public.handova_send_legal_quote(uuid,text,text,numeric,int) from public, anon;
grant execute on function public.handova_open_legal_chat(uuid), public.handova_send_legal_quote(uuid,text,text,numeric,int) to authenticated;
