create or replace function public.company_has_active_pro_max(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.company_subscriptions s
    where s.company_user_id = p_company_id
      and s.plan_code = 'pro_max'
      and s.status = 'active'
      and s.current_period_end > now()
  );
$$;

revoke all on function public.company_has_active_pro_max(uuid) from public, anon;
grant execute on function public.company_has_active_pro_max(uuid) to authenticated;

create table if not exists public.company_branches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  name text not null,
  address text,
  city text,
  state text,
  manager_user_id uuid references auth.users(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_branches_name_length check (char_length(trim(name)) between 2 and 100),
  constraint company_branches_unique_name unique (company_id, name)
);

create table if not exists public.company_branch_members (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.company_branches(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'staff',
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_branch_members_role check (role in ('manager', 'staff')),
  constraint company_branch_members_unique unique (branch_id, member_id)
);

create index if not exists idx_company_branches_company
  on public.company_branches(company_id);

create index if not exists idx_company_branch_members_member
  on public.company_branch_members(member_id);

create or replace function public.guard_company_branch_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company_id uuid;
begin
  if tg_op = 'DELETE' then
    v_company_id := old.company_id;
  else
    v_company_id := new.company_id;
  end if;

  if auth.uid() is distinct from v_company_id
     or not public.company_has_active_pro_max(v_company_id) then
    raise exception 'An active Pro Max subscription and company-owner access are required for branch management.'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' and new.company_id <> old.company_id then
    raise exception 'A branch cannot be transferred to another company.'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.guard_company_branch_write() from public, anon, authenticated;

drop trigger if exists trg_guard_company_branch_write on public.company_branches;
create trigger trg_guard_company_branch_write
before insert or update or delete on public.company_branches
for each row execute function public.guard_company_branch_write();

create or replace function public.guard_company_branch_member_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company_id uuid;
begin
  select company_id into v_company_id
  from public.company_branches
  where id = case when tg_op = 'DELETE' then old.branch_id else new.branch_id end;

  if v_company_id is null
     or auth.uid() is distinct from v_company_id
     or not public.company_has_active_pro_max(v_company_id) then
    raise exception 'An active Pro Max subscription and company-owner access are required to manage branch assignments.'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.guard_company_branch_member_write() from public, anon, authenticated;

drop trigger if exists trg_guard_company_branch_member_write on public.company_branch_members;
create trigger trg_guard_company_branch_member_write
before insert or update or delete on public.company_branch_members
for each row execute function public.guard_company_branch_member_write();

alter table public.company_branches enable row level security;
alter table public.company_branch_members enable row level security;

drop policy if exists company_branches_select on public.company_branches;
create policy company_branches_select
on public.company_branches for select to authenticated
using (
  company_id = auth.uid()
  or exists (
    select 1
    from public.company_branch_members bm
    where bm.branch_id = company_branches.id
      and bm.member_id = auth.uid()
  )
);

drop policy if exists company_branches_insert on public.company_branches;
create policy company_branches_insert
on public.company_branches for insert to authenticated
with check (
  company_id = auth.uid()
  and public.company_has_active_pro_max(company_id)
);

drop policy if exists company_branches_update on public.company_branches;
create policy company_branches_update
on public.company_branches for update to authenticated
using (
  company_id = auth.uid()
  and public.company_has_active_pro_max(company_id)
)
with check (
  company_id = auth.uid()
  and public.company_has_active_pro_max(company_id)
);

drop policy if exists company_branches_delete on public.company_branches;
create policy company_branches_delete
on public.company_branches for delete to authenticated
using (
  company_id = auth.uid()
  and public.company_has_active_pro_max(company_id)
);

drop policy if exists company_branch_members_select on public.company_branch_members;
create policy company_branch_members_select
on public.company_branch_members for select to authenticated
using (
  member_id = auth.uid()
  or exists (
    select 1
    from public.company_branches b
    where b.id = company_branch_members.branch_id
      and b.company_id = auth.uid()
  )
);

drop policy if exists company_branch_members_insert on public.company_branch_members;
create policy company_branch_members_insert
on public.company_branch_members for insert to authenticated
with check (
  exists (
    select 1
    from public.company_branches b
    where b.id = company_branch_members.branch_id
      and b.company_id = auth.uid()
      and public.company_has_active_pro_max(b.company_id)
  )
);

drop policy if exists company_branch_members_update on public.company_branch_members;
create policy company_branch_members_update
on public.company_branch_members for update to authenticated
using (
  exists (
    select 1
    from public.company_branches b
    where b.id = company_branch_members.branch_id
      and b.company_id = auth.uid()
      and public.company_has_active_pro_max(b.company_id)
  )
)
with check (
  exists (
    select 1
    from public.company_branches b
    where b.id = company_branch_members.branch_id
      and b.company_id = auth.uid()
      and public.company_has_active_pro_max(b.company_id)
  )
);

drop policy if exists company_branch_members_delete on public.company_branch_members;
create policy company_branch_members_delete
on public.company_branch_members for delete to authenticated
using (
  exists (
    select 1
    from public.company_branches b
    where b.id = company_branch_members.branch_id
      and b.company_id = auth.uid()
      and public.company_has_active_pro_max(b.company_id)
  )
);

grant select, insert, update, delete on public.company_branches to authenticated;
grant select, insert, update, delete on public.company_branch_members to authenticated;
