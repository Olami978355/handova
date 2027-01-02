-- Apply a verified Pro to Pro Max upgrade payment.
create or replace function public.handova_apply_subscription_upgrade(
  p_reference text, p_transaction_id bigint, p_amount_kobo bigint, p_paid_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_pay public.company_subscription_payments%rowtype;
  v_sub public.company_subscriptions%rowtype;
  v_user uuid;
begin
  select s.company_user_id into v_user from public.company_subscription_payments p
  join public.company_subscriptions s on s.id = p.subscription_id
  where p.provider_reference = p_reference and p.metadata ->> 'payment_type' = 'company_upgrade';
  if not found then raise exception 'Upgrade payment not found'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  select * into v_pay from public.company_subscription_payments where provider_reference = p_reference for update;
  select * into v_sub from public.company_subscriptions where id = v_pay.subscription_id for update;
  if v_pay.status = 'successful' and v_pay.provider_transaction_id = p_transaction_id then
    return jsonb_build_object('applied', true);
  end if;
  if v_pay.status not in ('pending', 'failed') or round(v_pay.amount * 100)::bigint <> p_amount_kobo then
    raise exception 'Upgrade payment does not match';
  end if;
  if v_sub.plan_code <> 'pro' or v_sub.status not in ('active', 'past_due')
     or v_sub.current_period_end is distinct from (v_pay.metadata ->> 'period_end')::timestamptz
     or v_sub.current_period_end <= coalesce(p_paid_at, now()) then
    update public.company_subscription_payments
    set status = 'failed', metadata = metadata || '{"needs_refund": true}'::jsonb where id = v_pay.id;
    return jsonb_build_object('applied', false, 'needs_refund', true);
  end if;
  update public.company_subscription_payments
  set status = 'successful', provider_transaction_id = p_transaction_id,
      paid_at = coalesce(p_paid_at, now()), failure_reason = null where id = v_pay.id;
  update public.company_subscription_payments
  set status = 'failed', metadata = metadata || '{"replaced": true}'::jsonb
  where subscription_id = v_sub.id and status = 'pending';
  update public.company_subscriptions
  set plan_code = 'pro_max', amount = (v_pay.metadata ->> 'new_amount')::numeric, updated_at = now()
  where id = v_sub.id;
  return jsonb_build_object('applied', true);
end;
$$;
revoke all on function public.handova_apply_subscription_upgrade(text, bigint, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.handova_apply_subscription_upgrade(text, bigint, bigint, timestamptz) to service_role;
