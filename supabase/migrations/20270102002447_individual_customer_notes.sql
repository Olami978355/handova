-- Private customer notes for agents and landlords on Pro.
create table public.individual_customer_notes (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  deal_id uuid not null references public.deals(id) on delete cascade,
  stage text not null default 'new'
    check (stage in ('new', 'contacted', 'viewing', 'negotiating', 'converted', 'lost')),
  notes text not null default '' check (char_length(notes) <= 10000),
  follow_up_on date,
  updated_at timestamptz not null default now(),
  primary key (owner_id, deal_id)
);

create or replace function public.can_keep_customer_notes(p_deal_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select public.company_has_active_pro(auth.uid()) and exists (
    select 1 from public.deals d
    join public.properties p on p.id = d.property_id
    where d.id = p_deal_id and p.company_id is null
      and auth.uid() in (d.landlord_id, d.agent_id));
$$;

revoke all on function public.can_keep_customer_notes(uuid) from public, anon;
grant execute on function public.can_keep_customer_notes(uuid) to authenticated;

alter table public.individual_customer_notes enable row level security;
revoke all on public.individual_customer_notes from anon, authenticated;
grant select, insert, update on public.individual_customer_notes to authenticated;

create policy individual_customer_notes_own on public.individual_customer_notes
for all to authenticated
using (owner_id = auth.uid() and public.can_keep_customer_notes(deal_id))
with check (owner_id = auth.uid() and public.can_keep_customer_notes(deal_id));
