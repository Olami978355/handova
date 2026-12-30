-- In-person agreements require independent acknowledgement from both parties.
-- This is an acknowledgement record, not an electronic signature.

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS agreement_source text;

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS agreement_skipped boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.deal_agreement_acknowledgements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('tenant', 'landlord')),
  user_id uuid NOT NULL REFERENCES auth.users(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deal_id, side)
);

ALTER TABLE public.deal_agreement_acknowledgements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Deal parties can view agreement acknowledgements"
ON public.deal_agreement_acknowledgements;

CREATE POLICY "Deal parties can view agreement acknowledgements"
ON public.deal_agreement_acknowledgements
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.deals d
    WHERE d.id = deal_id
      AND (
        d.tenant_id = auth.uid()
        OR d.landlord_id = auth.uid()
        OR d.agent_id = auth.uid()
      )
  )
);

REVOKE INSERT, UPDATE, DELETE
ON public.deal_agreement_acknowledgements
FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.acknowledge_in_person_agreement(
  p_deal_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_deal public.deals%ROWTYPE;
  v_side text;
  v_tenant_confirmed boolean;
  v_landlord_confirmed boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO v_deal
  FROM public.deals
  WHERE id = p_deal_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deal not found';
  END IF;

  IF v_deal.tenant_id = v_user_id THEN
    v_side := 'tenant';
  ELSIF v_deal.landlord_id = v_user_id OR v_deal.agent_id = v_user_id THEN
    v_side := 'landlord';
  ELSE
    RAISE EXCEPTION 'You are not authorised to acknowledge this agreement';
  END IF;

  IF v_deal.status NOT IN ('agreement_draft', 'agreement_sent') THEN
    RAISE EXCEPTION 'This deal is no longer accepting agreement acknowledgements';
  END IF;

  IF v_deal.agreement_url IS NOT NULL OR v_deal.agreement_path IS NOT NULL THEN
    RAISE EXCEPTION 'This deal already has a document agreement';
  END IF;

  IF v_deal.agreement_source IN ('generated', 'uploaded') THEN
    RAISE EXCEPTION 'This deal already has a document agreement';
  END IF;

  INSERT INTO public.deal_agreement_acknowledgements (
    deal_id, side, user_id
  )
  VALUES (
    p_deal_id, v_side, v_user_id
  )
  ON CONFLICT (deal_id, side) DO NOTHING;

  IF NOT EXISTS (
    SELECT 1
    FROM public.deal_agreement_acknowledgements
    WHERE deal_id = p_deal_id
      AND side = v_side
      AND user_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'This side has already been acknowledged by another authorised user';
  END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.deal_agreement_acknowledgements
      WHERE deal_id = p_deal_id AND side = 'tenant'
    ),
    EXISTS (
      SELECT 1 FROM public.deal_agreement_acknowledgements
      WHERE deal_id = p_deal_id AND side = 'landlord'
    )
  INTO v_tenant_confirmed, v_landlord_confirmed;

  -- Lock this deal to the in-person route as soon as the first
  -- party acknowledges. This prevents switching agreement methods midway.
  UPDATE public.deals
  SET
    agreement_source = 'in_person',
    agreement_skipped = (v_tenant_confirmed AND v_landlord_confirmed),
    status = CASE
      WHEN v_tenant_confirmed AND v_landlord_confirmed
        THEN 'pending_payment'
      ELSE status
    END,
    updated_at = now()
  WHERE id = p_deal_id;

  RETURN jsonb_build_object(
    'success', true,
    'your_side', v_side,
    'tenant_confirmed', v_tenant_confirmed,
    'landlord_confirmed', v_landlord_confirmed,
    'complete', v_tenant_confirmed AND v_landlord_confirmed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_in_person_agreement(uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.acknowledge_in_person_agreement(uuid)
TO authenticated;

GRANT SELECT ON public.deal_agreement_acknowledgements
TO authenticated;
