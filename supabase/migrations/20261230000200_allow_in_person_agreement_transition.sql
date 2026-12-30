-- Permit only verified in-person acknowledgement transitions.
-- The trigger checks the persisted acknowledgement records instead of
-- trusting a session-level bypass flag.

CREATE OR REPLACE FUNCTION public.guard_deal_client_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_role text := coalesce(auth.jwt() ->> 'role', '');
  v_key text;
  v_has_own_ack boolean := false;
  v_tenant_confirmed boolean := false;
  v_landlord_confirmed boolean := false;
BEGIN
  IF v_uid IS NULL OR v_jwt_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF public.is_moderator_or_admin() THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.deal_agreement_acknowledgements a
    WHERE a.deal_id = OLD.id
      AND a.user_id = v_uid
      AND (
        (a.side = 'tenant' AND OLD.tenant_id = v_uid)
        OR
        (a.side = 'landlord' AND v_uid IN (OLD.landlord_id, OLD.agent_id))
      )
  )
  INTO v_has_own_ack;

  IF v_has_own_ack THEN
    -- Acknowledgements may only authorize the original agreement-stage
    -- transition. They must never authorize later deal-status changes.
    IF OLD.status::text NOT IN (
      'agreement_draft',
      'agreement_sent'
    ) THEN
      RAISE EXCEPTION 'In-person acknowledgements cannot modify a deal after the agreement stage'
        USING errcode = '42501';
    END IF;

    FOR v_key IN
      SELECT n.key
      FROM jsonb_each(to_jsonb(NEW)) n
      FULL JOIN jsonb_each(to_jsonb(OLD)) o USING (key)
      WHERE n.value IS DISTINCT FROM o.value
    LOOP
      IF v_key NOT IN (
        'agreement_source',
        'agreement_skipped',
        'status',
        'updated_at'
      ) THEN
        RAISE EXCEPTION 'Not allowed to modify deal field: %', v_key
          USING errcode = '42501';
      END IF;
    END LOOP;

    IF NEW.agreement_source IS DISTINCT FROM 'in_person' THEN
      RAISE EXCEPTION 'Invalid in-person agreement source'
        USING errcode = '42501';
    END IF;

    SELECT
      EXISTS (
        SELECT 1 FROM public.deal_agreement_acknowledgements
        WHERE deal_id = OLD.id AND side = 'tenant'
      ),
      EXISTS (
        SELECT 1 FROM public.deal_agreement_acknowledgements
        WHERE deal_id = OLD.id AND side = 'landlord'
      )
    INTO v_tenant_confirmed, v_landlord_confirmed;

    IF NEW.agreement_skipped IS DISTINCT FROM
       (v_tenant_confirmed AND v_landlord_confirmed) THEN
      RAISE EXCEPTION 'Agreement acknowledgement state does not match recorded confirmations'
        USING errcode = '42501';
    END IF;

    IF v_tenant_confirmed AND v_landlord_confirmed THEN
      IF NEW.status::text <> 'pending_payment' THEN
        RAISE EXCEPTION 'Both acknowledgements require pending_payment status'
          USING errcode = '42501';
      END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Deal status cannot advance before both parties acknowledge'
        USING errcode = '42501';
    END IF;

    RETURN NEW;
  END IF;

  FOR v_key IN
    SELECT n.key
    FROM jsonb_each(to_jsonb(NEW)) n
    FULL JOIN jsonb_each(to_jsonb(OLD)) o USING (key)
    WHERE n.value IS DISTINCT FROM o.value
  LOOP
    IF v_key NOT IN (
      'agreement_url',
      'agreement_path',
      'notes',
      'status',
      'updated_at'
    ) THEN
      RAISE EXCEPTION 'Not allowed to modify deal field: %', v_key
        USING errcode = '42501';
    END IF;
  END LOOP;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status::text NOT IN (
      'pending_payment',
      'agreement_draft',
      'agreement_sent'
    )
    OR NEW.status::text NOT IN (
      'agreement_draft',
      'agreement_sent'
    ) THEN
      RAISE EXCEPTION 'Not allowed to change deal status from % to %',
        OLD.status, NEW.status
        USING errcode = '42501';
    END IF;

    IF NEW.status::text = 'agreement_sent'
       AND v_uid <> OLD.tenant_id THEN
      RAISE EXCEPTION 'Only the tenant can approve the agreement draft'
        USING errcode = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
