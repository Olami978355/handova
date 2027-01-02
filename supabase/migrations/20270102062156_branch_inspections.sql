-- Branch inspections without any money fields.
create or replace function public.branch_inspections(p_branch_id uuid)
returns table (id uuid, title text, customer text, status text, preferred_date text,
  preferred_time text, confirmed_date text, confirmed_time text, can_manage boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select b.id, p.title::text, pr.full_name::text, b.status::text, b.preferred_date::text,
    b.preferred_time::text, b.confirmed_date::text, b.confirmed_time::text,
    public.company_user_can_access_branch(p_branch_id, 'manage_inspections')
  from public.inspection_bookings b
  join public.properties p on p.id = b.property_id
  left join public.profiles pr on pr.id = b.tenant_id
  where p.branch_id = p_branch_id and b.status::text <> 'pending_payment'
    and public.company_user_can_access_branch(p_branch_id, 'view_listings')
  order by b.created_at desc limit 100;
$$;
revoke all on function public.branch_inspections(uuid) from public, anon;
grant execute on function public.branch_inspections(uuid) to authenticated;
