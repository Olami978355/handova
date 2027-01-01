-- Only active Pro Max companies can create or re-create invitations.
-- Existing memberships and invitations remain valid after subscription expiry.

create or replace function public.require_pro_max_for_company_invites()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'invited' then
    if tg_op = 'INSERT' then
      if not exists (
        select 1
        from public.company_subscriptions s
        where s.company_user_id = new.company_id
          and s.plan_code = 'pro_max'
          and s.status = 'active'
          and s.current_period_end > now()
      ) then
        raise exception 'An active Pro Max subscription is required to invite team members.'
          using errcode = '42501';
      end if;
    elsif tg_op = 'UPDATE' and old.status = 'removed' then
      if not exists (
        select 1
        from public.company_subscriptions s
        where s.company_user_id = new.company_id
          and s.plan_code = 'pro_max'
          and s.status = 'active'
          and s.current_period_end > now()
      ) then
        raise exception 'An active Pro Max subscription is required to invite team members.'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.require_pro_max_for_company_invites()
  from public, anon, authenticated;

drop trigger if exists trg_require_pro_max_for_company_invites
  on public.company_members;

create trigger trg_require_pro_max_for_company_invites
  before insert or update on public.company_members
  for each row
  execute function public.require_pro_max_for_company_invites();
