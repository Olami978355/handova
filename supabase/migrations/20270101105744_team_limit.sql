-- Pro includes 5 team members. Pro Max is unlimited.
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
  if public.company_has_active_pro_max(new.company_id) then
    return new;
  end if;
  if not public.company_has_active_pro(new.company_id) then
    raise exception 'This company needs an active plan to add team members.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text, 1));
  if (select count(*) from public.company_members m
      where m.company_id = new.company_id and m.member_id <> new.company_id
        and m.member_id <> new.member_id and m.status in ('invited', 'active')) >= 5 then
    raise exception 'Pro includes up to 5 team members. Upgrade to Pro Max to add more.' using errcode = '42501';
  end if;
  return new;
end;
$$;
