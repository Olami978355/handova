-- Handova fee model correction:
-- Independent property listings: 2% customer-paid platform fee.
-- Company-originated listings: 0% platform transaction fee.
-- Agent commissions are private arrangements and are not charged through Handova.

create or replace function public.apply_fee_model_on_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  if exists (
    select 1
    from public.feature_flags
    where key = 'fee_model_v2'
      and enabled = true
  ) then
    select p.company_id
      into v_company_id
    from public.properties p
    where p.id = new.property_id;

    if not found then
      raise exception 'Cannot determine listing ownership for deal fee calculation';
    end if;

    new.fee_model_version := 2;

    new.platform_fee := case
      when v_company_id is null then round(new.amount * 0.02)
      else 0
    end;

    -- Agent commission is not calculated, collected, or distributed by Handova.
    new.agent_fee := 0;
    new.agent_commission_rate := 0;
    new.agency_fee := 0;
    new.landlord_payout := new.amount;
  end if;

  return new;
end;
$$;


create or replace function public.compute_deal_fees_v2()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  if new.fee_model_version is distinct from 2 then
    return new;
  end if;

  -- Preserve financial terms once a deal has progressed beyond
  -- the editable agreement draft stage.
  if tg_op = 'UPDATE' and old.status::text <> 'agreement_draft' then
    if new.status = 'payment_received'
       and old.status <> 'payment_received' then
      new.fee_snapshot := jsonb_build_object(
        'amount', new.amount,
        'handova_fee', new.platform_fee,
        'agency_fee', coalesce(new.agency_fee, 0),
        'agreement_fee', coalesce(new.agreement_fee, 0),
        'inspection_credit', coalesce(new.inspection_fee_credit, 0),
        'total_payable', new.total_payable,
        'payout_amount', new.payout_amount,
        'captured_at', now()
      );
    end if;

    return new;
  end if;

  -- Determine the fee from the property's company ownership,
  -- never from the role of the person who created the deal.
  select p.company_id
    into v_company_id
  from public.properties p
  where p.id = new.property_id;

  if not found then
    raise exception 'Cannot determine listing ownership for deal fee calculation';
  end if;

  new.platform_fee := case
    when v_company_id is null then round(new.amount * 0.02)
    else 0
  end;

  -- Agent commissions are private arrangements, not Handova checkout fees.
  new.agency_fee := 0;
  new.agent_fee := 0;
  new.agent_commission_rate := 0;

  new.total_payable :=
    new.amount
    + coalesce(new.platform_fee, 0)
    + coalesce(new.agreement_fee, 0)
    - coalesce(new.inspection_fee_credit, 0);

  new.payout_amount := greatest(
    0,
    new.amount - coalesce(new.inspection_fee_credit, 0)
  );

  -- The landlord receives the full property amount.
  -- Agent commissions are private arrangements outside Handova.
  new.landlord_payout := new.amount;

  -- Capture financial terms when an editable draft
  -- transitions directly into payment_received.
  if tg_op = 'UPDATE'
     and new.status::text = 'payment_received'
     and old.status::text <> 'payment_received' then
    new.fee_snapshot := jsonb_build_object(
      'amount', new.amount,
      'handova_fee', new.platform_fee,
      'agency_fee', coalesce(new.agency_fee, 0),
      'agreement_fee', coalesce(new.agreement_fee, 0),
      'inspection_credit', coalesce(new.inspection_fee_credit, 0),
      'total_payable', new.total_payable,
      'payout_amount', new.payout_amount,
      'captured_at', now()
    );
  end if;

  return new;
end;
$$;


create or replace function public.guard_deal_client_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_jwt_role text := coalesce(auth.jwt() ->> 'role', '');
  v_key text;
begin
  if v_uid is null or v_jwt_role = 'service_role' then
    return new;
  end if;

  if public.is_moderator_or_admin() then
    return new;
  end if;

  for v_key in
    select n.key
    from jsonb_each(to_jsonb(new)) n
    full join jsonb_each(to_jsonb(old)) o using (key)
    where n.value is distinct from o.value
  loop
    if v_key not in (
      'agreement_url',
      'agreement_path',
      'notes',
      'status',
      'updated_at'
    ) then
      raise exception 'Not allowed to modify deal field: %', v_key
        using errcode = '42501';
    end if;
  end loop;

  if new.status is distinct from old.status then
    if old.status::text not in (
      'pending_payment',
      'agreement_draft',
      'agreement_sent'
    )
    or new.status::text not in (
      'agreement_draft',
      'agreement_sent'
    ) then
      raise exception 'Not allowed to change deal status from % to %',
        old.status, new.status;
    end if;

    if new.status::text = 'agreement_sent'
       and v_uid <> old.tenant_id then
      raise exception 'Only the tenant can approve the agreement draft'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;
