-- Renewal reminders at 7 days and 1 day.
create table public.subscription_reminders (
  subscription_id uuid not null references public.company_subscriptions(id) on delete cascade,
  period_end timestamptz not null,
  kind int not null,
  sent_at timestamptz not null default now(),
  primary key (subscription_id, period_end, kind)
);
alter table public.subscription_reminders enable row level security;
revoke all on public.subscription_reminders from anon, authenticated;

create or replace function public.send_subscription_reminders()
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare s record; v_count integer := 0; v_days integer;
begin
  for s in
    select id, company_user_id, plan_code, current_period_end
    from public.company_subscriptions
    where status in ('active', 'past_due') and auto_renew_enabled is not true
      and current_period_end > now() and current_period_end < now() + interval '8 days'
  loop
    v_days := (s.current_period_end at time zone 'Africa/Lagos')::date - (now() at time zone 'Africa/Lagos')::date;
    if v_days > 7 then continue; end if;
    insert into public.subscription_reminders (subscription_id, period_end, kind)
    values (s.id, s.current_period_end, case when v_days <= 1 then 1 else 7 end)
    on conflict do nothing;
    if not found then continue; end if;
    insert into public.notifications (user_id, title, body, type, link)
    values (s.company_user_id,
      case v_days when 0 then 'Plan ends today' when 1 then 'Plan ends tomorrow' else 'Plan ends in ' || v_days || ' days' end,
      'Renew ' || case s.plan_code when 'pro_max' then 'Pro Max' else 'Pro' end || ' by '
        || to_char(s.current_period_end at time zone 'Africa/Lagos', 'FMDD FMMonth') || ' to keep your access.',
      'subscription_reminder', '/subscription');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.send_subscription_reminders() from public, anon, authenticated;

select cron.schedule('subscription-reminders', '0 7 * * *', 'select public.send_subscription_reminders()');
