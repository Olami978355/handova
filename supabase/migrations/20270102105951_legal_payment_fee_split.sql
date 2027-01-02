create or replace function public.complete_legal_service_payment(p_reference text, p_transaction_id bigint, p_subaccount_code text,
  p_split_subaccount_kobo bigint, p_split_integration_kobo bigint, p_split_paystack_kobo bigint, p_paystack_fee_kobo bigint, p_processing_fee_kobo bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare p public.legal_service_payments%rowtype;
begin
  select * into p from public.legal_service_payments where paystack_reference = p_reference for update;
  if not found then raise exception 'Legal-service payment not found'; end if;
  if p.status = 'successful' then return true; end if;
  if p.status <> 'pending' or p_transaction_id <= 0 or p_subaccount_code <> p.subaccount_code
     or p_split_subaccount_kobo <> round(p.lawyer_fee_ngn * 100)::bigint
     or p_split_integration_kobo + p_split_paystack_kobo <> round((p.platform_fee_ngn + p.processing_fee_ngn) * 100)::bigint
     or p_split_paystack_kobo <> p_paystack_fee_kobo
     or p_split_subaccount_kobo + p_split_integration_kobo + p_split_paystack_kobo <> p.amount_kobo then
    raise exception 'Legal-service payment split does not match saved payment';
  end if;
  update public.legal_service_payments set status = 'successful', paystack_transaction_id = p_transaction_id, updated_at = now() where id = p.id;
  update public.legal_engagements set status = 'active', updated_at = now() where id = p.engagement_id and status = 'awaiting_payment';
  if not found then raise exception 'Engagement is not awaiting payment'; end if;
  return true;
end $$;
