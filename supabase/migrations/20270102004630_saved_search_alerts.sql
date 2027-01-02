-- Alerts use a private secret. One bad saved search cannot block a listing.
create or replace function public.notify_saved_search_matches()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s record; f jsonb; term text; v_secret text;
begin
  if not (new.status = 'active' and new.is_delisted is not true and new.deleted_at is null) then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'active' and old.is_delisted is not true and old.deleted_at is null then
      return new;
    end if;
  end if;
  begin
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_trigger_secret';
  exception when others then return new;
  end;
  if v_secret is null then return new; end if;

  for s in select * from public.saved_searches loop
    begin
      f := s.filters;
      term := coalesce(f ->> 'search', '');
      if coalesce(f ->> 'state', '') <> '' and new.state::text is distinct from f ->> 'state' then continue; end if;
      if coalesce(f ->> 'type', 'all') not in ('', 'all') and new.listing_type::text is distinct from f ->> 'type' then continue; end if;
      if coalesce(f ->> 'transaction', 'all') not in ('', 'all') and new.transaction_type::text is distinct from f ->> 'transaction' then continue; end if;
      if coalesce(f ->> 'minPrice', '') <> '' and new.price < (f ->> 'minPrice')::numeric then continue; end if;
      if coalesce(f ->> 'maxPrice', '') <> '' and new.price > (f ->> 'maxPrice')::numeric then continue; end if;
      if (f ->> 'verifiedOnly')::boolean is true and new.escrow_verified is not true then continue; end if;
      if coalesce(f ->> 'bedrooms', '') <> '' and coalesce(new.bedrooms, -1) < (f ->> 'bedrooms')::int then continue; end if;
      if term <> '' and position(lower(term) in lower(concat_ws(' ', new.title, new.address, new.lga, new.description))) = 0 then continue; end if;

      perform net.http_post(
        url := 'https://huvczugwcphcptblwbym.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
        body := jsonb_build_object(
          'user_id', s.user_id,
          'title', 'New match for "' || s.name || '"',
          'body', new.title || ' in ' || new.lga || ', ' || new.state,
          'url', '/property/' || new.id));
    exception when others then
      raise warning 'Saved search % skipped', s.id;
    end;
  end loop;
  return new;
end;
$$;
