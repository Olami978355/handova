-- Atomic Paystack split-payment reservations and completion for installments.
-- Installment payments never mark the entire deal as paid.

alter table public.deal_installment_payments
  add column amount_kobo bigint,
  add column payout_kobo bigint,
  add column handova_charge_kobo bigint,
  add column subaccount_code text,
  add column paystack_transaction_id bigint;

alter table public.deal_installment_payments
  add constraint installment_payment_amount_kobo_positive
    check (amount_kobo is null or amount_kobo > 0),
  add constraint installment_payment_payout_kobo_nonnegative
    check (payout_kobo is null or payout_kobo >= 0),
  add constraint installment_payment_handova_charge_nonnegative
    check (handova_charge_kobo is null or handova_charge_kobo >= 0);

create unique index deal_installment_payments_one_pending_per_installment
  on public.deal_installment_payments(installment_id)
  where status = 'pending';

create unique index deal_installment_payments_transaction_uidx
  on public.deal_installment_payments(paystack_transaction_id)
  where paystack_transaction_id is not null;


-- A pending or failed checkout must not downgrade an already-active plan.
-- Completed plans remain completed and cannot be silently reopened.
create or replace function public.handova_sync_installment_balance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_installment_id uuid;
  v_plan_id uuid;
  v_total_paid numeric(14,2);
  v_installment_amount numeric(14,2);
  v_due_date date;
  v_current_status text;
begin
  v_installment_id := case
    when tg_op = 'DELETE' then old.installment_id
    else new.installment_id
  end;

  select amount, due_date, status, plan_id
    into v_installment_amount, v_due_date, v_current_status, v_plan_id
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
          select 1 from public.deal_installments i where i.plan_id = p.id
        )
        and not exists (
          select 1 from public.deal_installments i
          where i.plan_id = p.id and i.status not in ('paid', 'waived')
        ) then 'completed'
        when exists (
          select 1
          from public.deal_installments i
          join public.deal_installment_payments ip
            on ip.installment_id = i.id
          where i.plan_id = p.id and ip.status = 'successful'
        ) then 'active'
        else p.status
      end,
      updated_at = now()
  where p.id = v_plan_id
    and p.status in ('pending', 'active');

  return null;
end;
$$;


-- Reserve the full outstanding installment. Partial installment checkout is
-- deliberately unsupported until its allocation and reconciliation rules exist.
create or replace function public.handova_reserve_deal_installment_payment(
  p_installment_id uuid,
  p_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_installment record;
  v_deal record;
  v_plan record;
  v_subaccount_code text;
  v_total_kobo bigint;
  v_payout_kobo bigint;
  v_charge_kobo bigint;
  v_amount_kobo bigint;
  v_cumulative_gross bigint;
  v_previous_gross bigint;
  v_cumulative_payout bigint;
  v_previous_payout bigint;
  v_max_installment_number integer;
  v_payment_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if p_reference is null or length(trim(p_reference)) < 10
     or length(p_reference) > 100 then
    raise exception 'A valid payment reference is required';
  end if;

  -- Serialize reservation and completion for this installment.
  perform pg_advisory_xact_lock(hashtextextended(p_installment_id::text, 0));

  select
    i.id as installment_id,
    i.plan_id,
    i.installment_number,
    i.amount as installment_amount,
    i.amount_paid,
    i.status as installment_status,
    p.deal_id,
    p.status as plan_status,
    p.buyer_user_id,
    p.seller_user_id,
    p.total_amount as plan_total
  into v_installment
  from public.deal_installments i
  join public.deal_installment_plans p on p.id = i.plan_id
  where i.id = p_installment_id
  for update of i, p;

  if not found then
    raise exception 'Installment not found';
  end if;

  if v_installment.buyer_user_id <> v_user_id then
    raise exception 'Only the deal tenant can pay an installment';
  end if;

  if v_installment.plan_status <> 'active' then
    raise exception 'The installment plan is not active';
  end if;

  -- Overdue installments remain payable when completely unpaid.
  -- Paid and waived installments cannot be checked out again.
  if v_installment.installment_status in ('paid', 'waived') then
    raise exception 'This installment is not available for payment';
  end if;

  if v_installment.amount_paid <> 0 then
    raise exception 'Partially paid installments require reconciliation before another checkout';
  end if;

  select id, tenant_id, landlord_id, payout_company_id, status,
         fee_model_version, total_payable, payout_amount
  into v_deal
  from public.deals
  where id = v_installment.deal_id
  for update;

  if not found then
    raise exception 'Related deal not found';
  end if;

  if v_deal.tenant_id <> v_user_id
     or v_deal.tenant_id <> v_installment.buyer_user_id
     or v_deal.landlord_id <> v_installment.seller_user_id then
    raise exception 'Installment parties do not match the deal';
  end if;

  if v_deal.status::text <> 'pending_payment'
     or v_deal.fee_model_version <> 2 then
    raise exception 'Deal is not eligible for installment payment';
  end if;

  v_total_kobo := round(v_deal.total_payable * 100)::bigint;
  v_payout_kobo := round(v_deal.payout_amount * 100)::bigint;
  v_charge_kobo := v_total_kobo - v_payout_kobo;
  v_amount_kobo := round(v_installment.installment_amount * 100)::bigint;

  if v_total_kobo <= 0 or v_payout_kobo <= 0
     or v_payout_kobo > v_total_kobo
     or v_charge_kobo < 0 then
    raise exception 'Deal payment snapshots are invalid';
  end if;

  if round(v_installment.plan_total * 100)::bigint <> v_total_kobo then
    raise exception 'Installment plan total does not match the deal payable snapshot';
  end if;

  select max(installment_number)
    into v_max_installment_number
  from public.deal_installments
  where plan_id = v_installment.plan_id;

  select
    round(coalesce(sum(amount), 0) * 100)::bigint
  into v_cumulative_gross
  from public.deal_installments
  where plan_id = v_installment.plan_id
    and installment_number <= v_installment.installment_number;

  select
    round(coalesce(sum(amount), 0) * 100)::bigint
  into v_previous_gross
  from public.deal_installments
  where plan_id = v_installment.plan_id
    and installment_number < v_installment.installment_number;

  -- Cumulative allocation avoids per-installment rounding drift.
  v_cumulative_payout := case
    when v_installment.installment_number = v_max_installment_number
      then v_payout_kobo
    else floor(
      v_cumulative_gross::numeric * v_payout_kobo / v_total_kobo
    )::bigint
  end;

  v_previous_payout := floor(
    v_previous_gross::numeric * v_payout_kobo / v_total_kobo
  )::bigint;

  v_charge_kobo := v_amount_kobo -
    (v_cumulative_payout - v_previous_payout);

  if v_amount_kobo <= 0
     or v_cumulative_payout - v_previous_payout <= 0
     or v_charge_kobo < 0 then
    raise exception 'Installment split allocation is invalid';
  end if;

  if v_deal.payout_company_id is not null then
    select subaccount_code into v_subaccount_code
    from public.deal_paystack_subaccounts
    where company_id = v_deal.payout_company_id
      and currency = 'NGN'
      and verification_status = 'verified';
  else
    select subaccount_code into v_subaccount_code
    from public.deal_paystack_subaccounts
    where owner_user_id = v_deal.landlord_id
      and currency = 'NGN'
      and verification_status = 'verified';
  end if;

  if v_subaccount_code is null then
    raise exception 'Recipient has no verified Paystack split account';
  end if;

  insert into public.deal_installment_payments (
    installment_id, amount, currency, status, provider,
    provider_reference, amount_kobo, payout_kobo,
    handova_charge_kobo, subaccount_code, metadata
  )
  values (
    p_installment_id,
    v_installment.installment_amount,
    'NGN',
    'pending',
    'paystack',
    p_reference,
    v_amount_kobo,
    v_cumulative_payout - v_previous_payout,
    v_charge_kobo,
    v_subaccount_code,
    jsonb_build_object(
      'payment_type', 'deal_installment_payment',
      'deal_id', v_deal.id,
      'plan_id', v_installment.plan_id,
      'installment_number', v_installment.installment_number,
      'fee_model_version', 2
    )
  )
  returning id into v_payment_id;

  return jsonb_build_object(
    'payment_id', v_payment_id,
    'reference', p_reference,
    'amount_kobo', v_amount_kobo,
    'payout_kobo', v_cumulative_payout - v_previous_payout,
    'handova_charge_kobo', v_charge_kobo,
    'subaccount_code', v_subaccount_code,
    'deal_id', v_deal.id,
    'installment_id', p_installment_id
  );
end;
$$;


-- Complete only the installment ledger entry after the webhook independently
-- verifies the Paystack transaction and its complete split.
create or replace function public.handova_complete_deal_installment_payment(
  p_reference text,
  p_amount_kobo bigint,
  p_transaction_id bigint,
  p_subaccount_code text,
  p_split_subaccount_kobo bigint,
  p_split_integration_kobo bigint,
  p_split_paystack_kobo bigint,
  p_paystack_fee_kobo bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment record;
  v_installment record;
  v_plan record;
  v_deal record;
  v_installment_id uuid;
begin
  if p_reference is null or p_transaction_id is null
     or p_transaction_id <= 0 then
    raise exception 'Invalid transaction identity';
  end if;

  -- Read the immutable installment link, then acquire the same lock
  -- used by reservation before locking payment or installment rows.
  select installment_id into v_installment_id
  from public.deal_installment_payments
  where provider_reference = p_reference;

  if not found then
    raise exception 'Matching installment payment reservation not found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_installment_id::text, 0));

  select * into v_payment
  from public.deal_installment_payments
  where provider_reference = p_reference
  for update;

  if not found or v_payment.installment_id <> v_installment_id then
    raise exception 'Installment payment reservation changed during completion';
  end if;

  if v_payment.amount_kobo is null
     or v_payment.payout_kobo is null
     or v_payment.handova_charge_kobo is null
     or v_payment.subaccount_code is null then
    raise exception 'Installment payment reservation is incomplete';
  end if;

  if v_payment.status = 'successful' then
    if v_payment.paystack_transaction_id = p_transaction_id
       and v_payment.amount_kobo = p_amount_kobo
       and v_payment.payout_kobo = p_split_subaccount_kobo
       and v_payment.subaccount_code = p_subaccount_code
       and v_payment.handova_charge_kobo =
           p_split_integration_kobo + p_split_paystack_kobo
       and coalesce(
         (v_payment.metadata->>'verified_split_integration_kobo')::bigint, -1
       ) = p_split_integration_kobo
       and coalesce(
         (v_payment.metadata->>'verified_split_paystack_kobo')::bigint, -1
       ) = p_split_paystack_kobo
       and coalesce(
         (v_payment.metadata->>'verified_paystack_fee_kobo')::bigint, -1
       ) = p_paystack_fee_kobo then
      return jsonb_build_object(
        'completed', true,
        'already_processed', true,
        'payment_id', v_payment.id
      );
    end if;
    raise exception 'Installment payment already completed with different transaction details';
  end if;

  if v_payment.status <> 'pending' then
    raise exception 'Installment payment is not eligible for completion';
  end if;

  if p_amount_kobo <> v_payment.amount_kobo
     or p_split_subaccount_kobo <> v_payment.payout_kobo
     or p_split_integration_kobo + p_split_paystack_kobo <>
        v_payment.handova_charge_kobo
     or p_paystack_fee_kobo <> p_split_paystack_kobo
     or p_split_subaccount_kobo + p_split_integration_kobo +
        p_split_paystack_kobo <> p_amount_kobo
     or p_subaccount_code <> v_payment.subaccount_code then
    raise exception 'Verified Paystack split does not match the reserved installment payment';
  end if;

  select * into v_installment
  from public.deal_installments
  where id = v_payment.installment_id
  for update;

  select * into v_plan
  from public.deal_installment_plans
  where id = v_installment.plan_id
  for update;

  select * into v_deal
  from public.deals
  where id = v_plan.deal_id
  for update;

  if v_plan.status <> 'active'
     or v_deal.status::text <> 'pending_payment'
     or v_deal.fee_model_version <> 2 then
    raise exception 'Deal or installment plan is no longer eligible';
  end if;

  if v_deal.payout_company_id is not null then
    if not exists (
      select 1 from public.deal_paystack_subaccounts s
      where s.company_id = v_deal.payout_company_id
        and s.subaccount_code = p_subaccount_code
        and s.currency = 'NGN'
        and s.verification_status = 'verified'
    ) then
      raise exception 'Verified company subaccount does not match';
    end if;
  else
    if not exists (
      select 1 from public.deal_paystack_subaccounts s
      where s.owner_user_id = v_deal.landlord_id
        and s.subaccount_code = p_subaccount_code
        and s.currency = 'NGN'
        and s.verification_status = 'verified'
    ) then
      raise exception 'Verified landlord subaccount does not match';
    end if;
  end if;

  update public.deal_installment_payments
  set status = 'successful',
      paid_at = now(),
      paystack_transaction_id = p_transaction_id,
      failure_reason = null,
      metadata = metadata || jsonb_build_object(
        'verified_split_subaccount_kobo', p_split_subaccount_kobo,
        'verified_split_integration_kobo', p_split_integration_kobo,
        'verified_split_paystack_kobo', p_split_paystack_kobo,
        'verified_paystack_fee_kobo', p_paystack_fee_kobo
      )
  where id = v_payment.id;

  return jsonb_build_object(
    'completed', true,
    'already_processed', false,
    'payment_id', v_payment.id,
    'installment_id', v_payment.installment_id,
    'deal_id', v_plan.deal_id
  );
end;
$$;

revoke all on function public.handova_reserve_deal_installment_payment(uuid, text)
  from public, anon;
grant execute on function public.handova_reserve_deal_installment_payment(uuid, text)
  to authenticated;

revoke all on function public.handova_complete_deal_installment_payment(
  text, bigint, bigint, text, bigint, bigint, bigint, bigint
) from public, anon, authenticated;
grant execute on function public.handova_complete_deal_installment_payment(
  text, bigint, bigint, text, bigint, bigint, bigint, bigint
) to service_role;

revoke all on function public.handova_sync_installment_balance()
  from public, anon, authenticated;
