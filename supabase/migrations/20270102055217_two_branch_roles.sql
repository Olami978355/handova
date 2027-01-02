-- Two branch roles. Money is visible only when the owner switches it on.
create or replace function public.company_user_can_access_branch(p_branch_id uuid, p_permission text)
returns boolean language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  v_company_id uuid; v_is_active boolean; v_role text; v_permissions jsonb;
begin
  if auth.uid() is null or p_branch_id is null or p_permission is null then return false; end if;
  select company_id, is_active into v_company_id, v_is_active
  from public.company_branches where id = p_branch_id;
  if not found then return false; end if;
  if auth.uid() = v_company_id then return true; end if;
  if not v_is_active or not public.company_has_active_pro_max(v_company_id) then return false; end if;
  select bm.role, bm.permissions into v_role, v_permissions
  from public.company_branch_members bm
  join public.company_members cm
    on cm.company_id = v_company_id and cm.member_id = bm.member_id and cm.status = 'active'
  where bm.branch_id = p_branch_id and bm.member_id = auth.uid();
  if not found then return false; end if;
  if p_permission = 'view_financials' then
    return coalesce(v_permissions ->> 'view_financials', 'false') = 'true';
  end if;
  if p_permission in ('view_listings', 'view_deals', 'view_customers', 'manage_crm') then return true; end if;
  return v_role = 'manager'
    and p_permission in ('manage_listings', 'manage_deals', 'manage_inspections', 'view_reports');
end;
$$;
