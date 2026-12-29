-- Atomically validate and complete a v2 Paystack split-payment deal.
-- The deal and attempt are locked so duplicate webhook deliveries cannot
-- independently complete or repair the same payment.

drop function if exists public.complete_split_deal_payment(
  uuid, text, bigint, bigint
);

create or replace function public.complete_split_deal_payment(
  p_deal_id uuid,
  p_reference text,
  p_amount_kobo bigint,
  p_transaction_id bigint,
  p_subaccount_code text,
  p_split_subaccount_kobo bigint,
  p_split_integration_kobo bigint,
  p_split_paystack_kobo bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deal public.deals%rowtype;
  v_attempt public.deal_payment_attempts%rowtype;
  v_expected_amount bigint;
  v_expected_payout bigint;
  v_expected_charge bigint;
begin
  if p_deal_id is null
     or nullif(trim(p_reference), '') is null
     or p_amount_kobo is null
     or p_amount_kobo <= 0
     or p_transaction_id is null
     or p_transaction_id <= 0
     or nullif(trim(p_subaccount_code), '') is null
     or p_split_subaccount_kobo is null
     or p_split_integration_kobo is null
     or p_split_paystack_kobo is null
     or p_split_subaccount_kobo < 0
     or p_split_integration_kobo < 0
     or p_split_paystack_kobo < 0
  then
    raise exception 'Invalid split-payment verification data';
  end if;

  select *
    into v_deal
  from public.deals
  where id = p_deal_id
  for update;

  if not found then
    raise exception 'Deal not found';
  end if;

  if v_deal.fee_model_version is distinct from 2
     or v_deal.paystack_reference is distinct from p_reference
  then
    raise exception 'Deal fee model or payment reference does not match';
  end if;

  if v_deal.total_payable is null
     or v_deal.payout_amount is null
     or v_deal.total_payable <= 0
     or v_deal.payout_amount <= 0
     or v_deal.payout_amount > v_deal.total_payable
  then
    raise exception 'Deal payment amounts are invalid';
  end if;

  v_expected_amount := round(v_deal.total_payable * 100)::bigint;
  v_expected_payout := round(v_deal.payout_amount * 100)::bigint;
  v_expected_charge := v_expected_amount - v_expected_payout;

  if p_amount_kobo <> v_expected_amount
     or p_split_subaccount_kobo <> v_expected_payout
     or p_split_integration_kobo + p_split_paystack_kobo
        <> v_expected_charge
     or p_split_subaccount_kobo
        + p_split_integration_kobo
        + p_split_paystack_kobo <> p_amount_kobo
  then
    raise exception 'Paystack split does not match the saved deal amounts';
  end if;

  select *
    into v_attempt
  from public.deal_payment_attempts
  where deal_id = p_deal_id
    and reference = p_reference
  for update;

  if not found then
    raise exception 'Matching payment attempt not found';
  end if;

  if v_attempt.amount_kobo <> v_expected_amount
     or v_attempt.payout_kobo <> v_expected_payout
     or v_attempt.handova_charge_kobo <> v_expected_charge
     or v_attempt.subaccount_code <> p_subaccount_code
  then
    raise exception 'Payment attempt does not match the verified split';
  end if;

  if v_attempt.status = 'succeeded' then
    if v_deal.status::text = 'payment_received'
       and v_attempt.paystack_transaction_id = p_transaction_id
    then
      return jsonb_build_object(
        'completed', true,
        'already_processed', true,
        'repaired_attempt', false
      );
    end if;

    raise exception 'Payment attempt is already completed with different state';
  end if;

  if v_attempt.status not in ('initialized', 'unknown') then
    raise exception 'Payment attempt is not eligible for completion';
  end if;

  if v_deal.status::text not in ('pending_payment', 'payment_received') then
    raise exception 'Deal status is not eligible for payment completion';
  end if;

  if v_deal.status::text = 'payment_received'
     and v_attempt.status <> 'unknown'
  then
    raise exception 'Only an unknown attempt can repair an already-paid deal';
  end if;

  if v_deal.payout_company_id is not null then
    if not exists (
      select 1
      from public.deal_paystack_subaccounts s
      where s.company_id = v_deal.payout_company_id
        and s.subaccount_code = p_subaccount_code
        and s.currency = 'NGN'
        and s.verification_status = 'verified'
    ) then
      raise exception 'Verified company subaccount does not match this payment';
    end if;
  else
    if not exists (
      select 1
      from public.deal_paystack_subaccounts s
      where s.owner_user_id = v_deal.landlord_id
        and s.subaccount_code = p_subaccount_code
        and s.currency = 'NGN'
        and s.verification_status = 'verified'
    ) then
      raise exception 'Verified landlord subaccount does not match this payment';
    end if;
  end if;

  update public.deal_payment_attempts
  set status = 'succeeded',
      paystack_transaction_id = p_transaction_id,
      failure_reason = null,
      updated_at = now()
  where id = v_attempt.id;

  if v_deal.status::text = 'payment_received' then
    return jsonb_build_object(
      'completed', true,
      'already_processed', false,
      'repaired_attempt', true
    );
  end if;

  update public.deals
  set status = 'payment_received',
      updated_at = now()
  where id = p_deal_id
    and status::text = 'pending_payment';

  if not found then
    raise exception 'Deal payment status changed during completion';
  end if;

  return jsonb_build_object(
    'completed', true,
    'already_processed', false,
    'repaired_attempt', false
  );
end;
$$;

revoke all on function public.complete_split_deal_payment(
  uuid, text, bigint, bigint, text, bigint, bigint, bigint
) from public, anon, authenticated;

grant execute on function public.complete_split_deal_payment(
  uuid, text, bigint, bigint, text, bigint, bigint, bigint
) to service_role;
