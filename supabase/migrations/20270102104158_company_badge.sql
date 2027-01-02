-- Company logo badge. Logos must be uploaded to Handova.
create or replace function public.guard_company_logo()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or coalesce(public.is_admin(), false) or new.logo_url is null then return new; end if;
  if tg_op = 'UPDATE' then
    if new.logo_url is not distinct from old.logo_url then return new; end if;
  end if;
  if position('https://huvczugwcphcptblwbym.supabase.co/storage/v1/object/public/avatars/' || new.id || '/' in new.logo_url) <> 1
     or position('..' in new.logo_url) > 0 then
    raise exception 'Upload the logo through Handova' using errcode = '42501';
  end if;
  if new.verification_status = 'verified' then
    insert into public.notifications (user_id, title, body, type, link)
    select id, 'Company logo changed', left(new.name, 80) || ' changed its logo. Check it.', 'info', '/admin'
    from public.profiles where role::text = 'admin';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_company_logo() from public, anon, authenticated;
drop trigger if exists trg_guard_company_logo on public.companies;
create trigger trg_guard_company_logo before insert or update on public.companies
for each row execute function public.guard_company_logo();

create or replace function public.company_affiliations(p_member_id uuid)
returns table (name text, username text, logo_url text)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.name::text, p.username::text, c.logo_url::text
  from public.company_members m
  join public.companies c on c.id = m.company_id
  left join public.profiles p on p.id = c.id
  where m.member_id = p_member_id and m.member_id <> m.company_id and m.status = 'active'
    and c.verification_status = 'verified' and c.logo_url is not null
    and public.company_has_active_pro_max(c.id)
  limit 2;
$$;
revoke all on function public.company_affiliations(uuid) from public;
grant execute on function public.company_affiliations(uuid) to anon, authenticated;

update storage.buckets set file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
where id = 'avatars';
