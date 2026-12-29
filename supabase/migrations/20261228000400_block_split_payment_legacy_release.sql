-- Split-payment deals settle through the original Paystack charge.
-- They must never enter the legacy transfer/release workflow.
create or replace function public.claim_deal_release(p_deal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempt integer;
begin
  update public.deals
     set release_status = 'submitted',
         release_submitted_at = now(),
         release_attempts = release_attempts + 1,
         release_failure_reason = null,
         updated_at = now()
   where id = p_deal_id
     and coalesce(fee_model_version, 1) <> 2
     and (
       (status::text = 'move_in_confirmed'
         and release_status in ('not_started', 'failed', 'held_for_review'))
       or
       (status::text = 'funds_released' and release_status = 'failed')
     )
  returning release_attempts into v_attempt;

  if v_attempt is null then
    return jsonb_build_object('claimed', false);
  end if;

  return jsonb_build_object('claimed', true, 'attempt', v_attempt);
end;
$$;

revoke execute on function public.claim_deal_release(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_deal_release(uuid)
  to service_role;
