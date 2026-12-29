
-- Keep installment balances derived from verified payment records.
-- Payment records are created/updated by trusted backend processes only.

create or replace function public.handova_validate_installment_payment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_installment_amount numeric(14,2);
  v_existing_successful numeric(14,2);
  v_exclude_payment_id uuid;
begin
  if tg_op = 'UPDATE' then
    v_exclude_payment_id := old.id;
    if new.installment_id <> old.installment_id
       or new.amount <> old.amount
       or new.currency <> old.currency
       or new.provider <> old.provider
       or new.provider_reference is distinct from old.provider_reference then
      raise exception 'Installment payment identity and amount cannot be changed';
    end if;
  end if;

  select amount
    into v_installment_amount
  from public.deal_installments
  where id = new.installment_id
  for update;

  if not found then
    raise exception 'Installment does not exist';
  end if;

  select coalesce(sum(amount), 0)
    into v_existing_successful
  from public.deal_installment_payments
  where installment_id = new.installment_id
    and status = 'successful'
    and (v_exclude_payment_id is null or id <> v_exclude_payment_id);

  if new.status = 'successful'
     and v_existing_successful + new.amount > v_installment_amount then
    raise exception 'Successful installment payments cannot exceed the installment amount';
  end if;

  return new;
end;
$$;


create or replace function public.handova_sync_installment_balance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_installment_id uuid;
  v_total_paid numeric(14,2);
  v_installment_amount numeric(14,2);
  v_due_date date;
  v_current_status text;
begin
  v_installment_id := case
    when tg_op = 'DELETE' then old.installment_id
    else new.installment_id
  end;

  select amount, due_date, status
    into v_installment_amount, v_due_date, v_current_status
  from public.deal_installments
  where id = v_installment_id
  for update;

  if not found then
    return null;
  end if;

  select coalesce(sum(amount), 0)
    into v_total_paid
  from public.deal_installment_payments
  where installment_id = v_installment_id
    and status = 'successful';

  update public.deal_installments
  set amount_paid = v_total_paid,
      status = case
        when v_current_status = 'waived' then 'waived'
        when v_total_paid >= v_installment_amount then 'paid'
        when v_total_paid > 0 then 'partially_paid'
        when v_due_date < current_date then 'overdue'
        else 'pending'
      end,
      paid_at = case
        when v_total_paid >= v_installment_amount then coalesce(paid_at, now())
        else null
      end,
      updated_at = now()
  where id = v_installment_id;

  update public.deal_installment_plans p
  set status = case
        when exists (
          select 1
          from public.deal_installments i
          where i.plan_id = p.id
        )
        and not exists (
          select 1
          from public.deal_installments i
          where i.plan_id = p.id
            and i.status not in ('paid', 'waived')
        ) then 'completed'
        when exists (
          select 1
          from public.deal_installments i
          join public.deal_installment_payments ip
            on ip.installment_id = i.id
          where i.plan_id = p.id
            and ip.status = 'successful'
        ) then 'active'
        else 'pending'
      end,
      updated_at = now()
  where p.id = (
    select plan_id
    from public.deal_installments
    where id = v_installment_id
  )
  and p.status in ('pending', 'active', 'completed');

  return null;
end;
$$;


drop trigger if exists handova_validate_installment_payment
  on public.deal_installment_payments;

create trigger handova_validate_installment_payment
before insert or update
on public.deal_installment_payments
for each row
execute function public.handova_validate_installment_payment();


drop trigger if exists handova_sync_installment_balance
  on public.deal_installment_payments;

create trigger handova_sync_installment_balance
after insert or update or delete
on public.deal_installment_payments
for each row
execute function public.handova_sync_installment_balance();


-- A plan cannot become active unless its schedule exactly matches
-- the agreed total. A completed plan must have every installment settled.
create or replace function public.handova_validate_installment_plan_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schedule_total numeric(14,2);
  v_installment_count integer;
  v_unsettled_count integer;
begin
  if new.status not in ('active', 'completed') then
    return new;
  end if;

  select coalesce(sum(amount), 0), count(*),
         count(*) filter (where status not in ('paid', 'waived'))
    into v_schedule_total, v_installment_count, v_unsettled_count
  from public.deal_installments
  where plan_id = new.id;

  if v_installment_count = 0 then
    raise exception 'An installment plan must contain at least one installment';
  end if;

  if v_schedule_total <> new.total_amount then
    raise exception 'Installment schedule total must equal the agreed deal amount';
  end if;

  if new.status = 'completed' and v_unsettled_count > 0 then
    raise exception 'An installment plan cannot complete while installments remain unsettled';
  end if;

  return new;
end;
$$;


drop trigger if exists handova_validate_installment_plan_status
  on public.deal_installment_plans;

create trigger handova_validate_installment_plan_status
before update of status
on public.deal_installment_plans
for each row
execute function public.handova_validate_installment_plan_status();


revoke all on function public.handova_validate_installment_payment() from public, anon, authenticated;
revoke all on function public.handova_sync_installment_balance() from public, anon, authenticated;
revoke all on function public.handova_validate_installment_plan_status() from public, anon, authenticated;
