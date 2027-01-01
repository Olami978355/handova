-- Visibility edge follows the plan of whoever the listing belongs to.
create or replace function public.property_has_boost_views(p_property_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.properties p
    join public.company_subscriptions s
      on s.company_user_id = coalesce(p.company_id, p.owner_id)
    where p.id = p_property_id
      and p.status::text = 'active'
      and p.deleted_at is null
      and p.is_delisted = false
      and s.plan_code in ('pro', 'pro_max')
      and s.status in ('active', 'past_due')
      and s.current_period_end > now()
  );
$$;

-- Inviting and joining both require Pro Max.
create or replace function public.require_pro_max_for_company_invites()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if new.status not in ('invited', 'active') or new.member_id = new.company_id then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.status = old.status then
      return new;
    end if;
  end if;
  if not public.company_has_active_pro_max(new.company_id) then
    raise exception 'This company needs an active Pro Max plan to add team members.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Branch staff lose access when Pro Max ends.
create or replace function public.company_user_can_access_branch(
  p_branch_id uuid,
  p_permission text
)
returns boolean language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  v_company_id uuid;
  v_is_active boolean;
  v_role text;
  v_permissions jsonb;
begin
  if auth.uid() is null
     or p_branch_id is null
     or p_permission is null
     or p_permission not in (
       'view_listings', 'manage_listings', 'view_deals', 'manage_deals',
       'view_customers', 'manage_crm', 'view_financials', 'manage_financials',
       'view_reports', 'manage_staff', 'manage_inspections'
     ) then
    return false;
  end if;

  select company_id, is_active into v_company_id, v_is_active
  from public.company_branches where id = p_branch_id;

  if not found then return false; end if;
  if auth.uid() = v_company_id then return true; end if;
  if not v_is_active then return false; end if;
  if not public.company_has_active_pro_max(v_company_id) then return false; end if;

  select bm.role, bm.permissions into v_role, v_permissions
  from public.company_branch_members bm
  join public.company_members cm
    on cm.company_id = v_company_id
   and cm.member_id = bm.member_id
   and cm.status = 'active'
  where bm.branch_id = p_branch_id and bm.member_id = auth.uid();

  if not found then return false; end if;

  if v_role = 'manager' and p_permission in (
    'view_listings', 'manage_listings', 'view_deals', 'manage_deals',
    'view_customers', 'view_reports', 'manage_inspections'
  ) then
    return true;
  end if;

  return coalesce((v_permissions ->> p_permission)::boolean, false);
end;
$$;
