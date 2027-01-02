-- A payment made on a replaced checkout is honoured or marked for refund.
create or replace function public.handova_revive_replaced_checkout(p_reference text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sub uuid; v_user uuid; v_status text; v_replaced text; v_amount numeric;
begin
  select s.id, s.company_user_id into v_sub, v_user
  from public.company_subscription_payments p
  join public.company_subscriptions s on s.id = p.subscription_id
  where p.provider_reference = p_reference;
  if not found then return jsonb_build_object('revived', false); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));

  select status, metadata ->> 'replaced', amount into v_status, v_replaced, v_amount
  from public.company_subscription_payments where provider_reference = p_reference for update;
  if v_status <> 'failed' or v_replaced is distinct from 'true' then
    return jsonb_build_object('revived', false);
  end if;

  if exists (select 1 from public.company_subscriptions
      where company_user_id = v_user and status in ('active', 'past_due')) then
    update public.company_subscription_payments
    set metadata = metadata || '{"needs_refund": true}'::jsonb
    where provider_reference = p_reference;
    return jsonb_build_object('revived', false, 'needs_refund', true);
  end if;

  update public.company_subscription_payments p
  set status = 'failed', failure_reason = 'Replaced by a paid checkout',
      metadata = p.metadata || '{"replaced": true}'::jsonb
  from public.company_subscriptions s
  where s.id = p.subscription_id and s.company_user_id = v_user
    and s.status = 'pending' and p.status = 'pending';

  update public.company_subscriptions set status = 'failed', updated_at = now()
  where company_user_id = v_user and status = 'pending';

  update public.company_subscriptions
  set status = 'pending', amount = v_amount, updated_at = now() where id = v_sub;

  update public.company_subscription_payments
  set status = 'pending', failure_reason = null where provider_reference = p_reference;

  return jsonb_build_object('revived', true);
end;
$$;

revoke all on function public.handova_revive_replaced_checkout(text) from public, anon, authenticated;
grant execute on function public.handova_revive_replaced_checkout(text) to service_role;
