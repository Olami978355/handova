-- Handova: people-first messaging security.
-- Preserve historical conversations and messages.
-- New direct conversations reuse the oldest conversation for a participant pair.

BEGIN;

-- Property context belongs to an individual message.
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS property_id uuid
  REFERENCES public.properties(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS messages_property_id_idx
  ON public.messages(property_id)
  WHERE property_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS conversations_participant_ids_gin_idx
  ON public.conversations USING gin(participant_ids);

-- Prevent users from changing the identity or participants of an existing chat.
CREATE OR REPLACE FUNCTION public.protect_conversation_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.participant_ids IS DISTINCT FROM OLD.participant_ids
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.legal_request_id IS DISTINCT FROM OLD.legal_request_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Conversation identity and participants cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_conversation_identity_trigger
  ON public.conversations;

CREATE TRIGGER protect_conversation_identity_trigger
BEFORE UPDATE ON public.conversations
FOR EACH ROW
EXECUTE FUNCTION public.protect_conversation_identity();

-- Protect message identity and content changes.
-- Senders may edit their own content; participants may update read/deletion state.
CREATE OR REPLACE FUNCTION public.protect_message_updates()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.message_type IS DISTINCT FROM OLD.message_type
     OR NEW.custom_deal_offer_id IS DISTINCT FROM OLD.custom_deal_offer_id
     OR NEW.quoted_message_id IS DISTINCT FROM OLD.quoted_message_id
     OR NEW.media_url IS DISTINCT FROM OLD.media_url
     OR NEW.media_type IS DISTINCT FROM OLD.media_type
     OR NEW.property_id IS DISTINCT FROM OLD.property_id THEN
    RAISE EXCEPTION 'Message identity and attachments cannot be changed';
  END IF;

  IF NEW.content IS DISTINCT FROM OLD.content
     OR NEW.edited_at IS DISTINCT FROM OLD.edited_at THEN
    IF auth.uid() IS DISTINCT FROM OLD.sender_id THEN
      RAISE EXCEPTION 'Only the sender can edit message content';
    END IF;
  END IF;

  -- A participant may change only their own message visibility entry.
  IF NEW.deleted_for IS DISTINCT FROM OLD.deleted_for THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = OLD.conversation_id
        AND auth.uid() = ANY(c.participant_ids)
    ) THEN
      RAISE EXCEPTION 'Only conversation participants can change message visibility';
    END IF;

    IF array_remove(NEW.deleted_for, auth.uid()::text)
       IS DISTINCT FROM
       array_remove(OLD.deleted_for, auth.uid()::text) THEN
      RAISE EXCEPTION 'You can only change your own message visibility';
    END IF;
  END IF;

  IF NEW.deleted_for_everyone IS DISTINCT FROM OLD.deleted_for_everyone
     AND auth.uid() IS DISTINCT FROM OLD.sender_id THEN
    RAISE EXCEPTION 'Only the sender can delete a message for everyone';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_message_updates_trigger
  ON public.messages;

CREATE TRIGGER protect_message_updates_trigger
BEFORE UPDATE ON public.messages
FOR EACH ROW
EXECUTE FUNCTION public.protect_message_updates();

-- Canonical direct-chat resolver.
CREATE OR REPLACE FUNCTION public.find_or_create_direct_conversation(
  p_other_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_conversation_id uuid;
  v_first uuid;
  v_second uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_other_user_id IS NULL OR p_other_user_id = v_user_id THEN
    RAISE EXCEPTION 'Invalid conversation participant';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users u WHERE u.id = p_other_user_id
  ) THEN
    RAISE EXCEPTION 'Conversation participant does not exist';
  END IF;

  v_first := LEAST(v_user_id, p_other_user_id);
  v_second := GREATEST(v_user_id, p_other_user_id);

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_first::text || ':' || v_second::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.blocked_users b
    WHERE (b.blocker_id = v_user_id AND b.blocked_id = p_other_user_id)
       OR (b.blocker_id = p_other_user_id AND b.blocked_id = v_user_id)
  ) THEN
    RAISE EXCEPTION 'Messaging is unavailable between these users';
  END IF;

  SELECT c.id
    INTO v_conversation_id
  FROM public.conversations c
  WHERE cardinality(c.participant_ids) = 2
    AND c.participant_ids @> ARRAY[v_user_id, p_other_user_id]::uuid[]
  ORDER BY c.created_at ASC, c.id ASC
  LIMIT 1;

  IF v_conversation_id IS NOT NULL THEN
    RETURN v_conversation_id;
  END IF;

  INSERT INTO public.conversations (
    participant_ids,
    property_id,
    last_message_at
  )
  VALUES (
    ARRAY[v_user_id, p_other_user_id]::uuid[],
    NULL,
    now()
  )
  RETURNING id INTO v_conversation_id;

  RETURN v_conversation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.find_or_create_direct_conversation(uuid)
  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.find_or_create_direct_conversation(uuid)
  TO authenticated;

-- Conversations: exactly two distinct participants; creator must be one of them.
DROP POLICY IF EXISTS conversations_insert ON public.conversations;

CREATE POLICY conversations_insert
ON public.conversations
FOR INSERT
TO authenticated
WITH CHECK (
  cardinality(participant_ids) = 2
  AND participant_ids[1] <> participant_ids[2]
  AND auth.uid() = ANY(participant_ids)
  AND NOT EXISTS (
    SELECT 1
    FROM public.blocked_users b
    WHERE (
      b.blocker_id = auth.uid()
      AND b.blocked_id = ANY(participant_ids)
    ) OR (
      b.blocked_id = auth.uid()
      AND b.blocker_id = ANY(participant_ids)
    )
  )
);

DROP POLICY IF EXISTS conversations_select ON public.conversations;

CREATE POLICY conversations_select
ON public.conversations
FOR SELECT
TO authenticated
USING (auth.uid() = ANY(participant_ids));

DROP POLICY IF EXISTS conversations_update ON public.conversations;

CREATE POLICY conversations_update
ON public.conversations
FOR UPDATE
TO authenticated
USING (auth.uid() = ANY(participant_ids))
WITH CHECK (auth.uid() = ANY(participant_ids));

-- Messages: sender must be a participant in the target conversation.
DROP POLICY IF EXISTS messages_insert ON public.messages;

CREATE POLICY messages_insert
ON public.messages
FOR INSERT
TO authenticated
WITH CHECK (
  sender_id = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.conversations c
    WHERE c.id = conversation_id
      AND auth.uid() = ANY(c.participant_ids)
  )
);

DROP POLICY IF EXISTS messages_select ON public.messages;

CREATE POLICY messages_select
ON public.messages
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.conversations c
    WHERE c.id = conversation_id
      AND auth.uid() = ANY(c.participant_ids)
  )
);

DROP POLICY IF EXISTS messages_update ON public.messages;

CREATE POLICY messages_update
ON public.messages
FOR UPDATE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.conversations c
    WHERE c.id = conversation_id
      AND auth.uid() = ANY(c.participant_ids)
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.conversations c
    WHERE c.id = conversation_id
      AND auth.uid() = ANY(c.participant_ids)
  )
);

-- Deal offers: only the two people in the linked conversation can see them.
DROP POLICY IF EXISTS cdo_select ON public.custom_deal_offers;

CREATE POLICY cdo_select
ON public.custom_deal_offers
FOR SELECT
TO authenticated
USING (
  offered_by = auth.uid()
  OR offered_to = auth.uid()
);

-- A new offer must identify the authenticated sender and the other participant.
DROP POLICY IF EXISTS cdo_insert ON public.custom_deal_offers;

CREATE POLICY cdo_insert
ON public.custom_deal_offers
FOR INSERT
TO authenticated
WITH CHECK (
  offered_by = auth.uid()
  AND offered_to IS NOT NULL
  AND offered_to <> auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.conversations c
    WHERE (conversation_id IS NOT NULL AND c.id = conversation_id)
      AND cardinality(c.participant_ids) = 2
      AND auth.uid() = ANY(c.participant_ids)
      AND offered_to = ANY(c.participant_ids)
  )
);

-- Only the sender or recipient may update an offer.
-- The trigger below prevents changing the offer's parties or financial terms.
DROP POLICY IF EXISTS cdo_update ON public.custom_deal_offers;

CREATE POLICY cdo_update
ON public.custom_deal_offers
FOR UPDATE
TO authenticated
USING (
  offered_by = auth.uid()
  OR offered_to = auth.uid()
)
WITH CHECK (
  offered_by = auth.uid()
  OR offered_to = auth.uid()
);

CREATE OR REPLACE FUNCTION public.protect_custom_deal_offer_terms()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.offered_by IS DISTINCT FROM OLD.offered_by
     OR NEW.offered_to IS DISTINCT FROM OLD.offered_to
     OR NEW.agreed_price IS DISTINCT FROM OLD.agreed_price
     OR NEW.duration IS DISTINCT FROM OLD.duration
     OR NEW.move_in_date IS DISTINCT FROM OLD.move_in_date
     OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.caution_fee IS DISTINCT FROM OLD.caution_fee THEN
    RAISE EXCEPTION 'Deal offer terms and participants cannot be changed';
  END IF;

  IF auth.uid() <> OLD.offered_to
     AND auth.uid() <> OLD.offered_by THEN
    RAISE EXCEPTION 'Only offer participants can update an offer';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_custom_deal_offer_terms_trigger
  ON public.custom_deal_offers;

CREATE TRIGGER protect_custom_deal_offer_terms_trigger
BEFORE UPDATE ON public.custom_deal_offers
FOR EACH ROW
EXECUTE FUNCTION public.protect_custom_deal_offer_terms();

COMMIT;
