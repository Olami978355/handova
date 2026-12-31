-- Handova: conversations belong to people, not properties.
-- Property context belongs to individual messages.
-- Existing conversation rows and messages are preserved.

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS property_id uuid
  REFERENCES public.properties(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS messages_property_id_idx
  ON public.messages(property_id)
  WHERE property_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS conversations_participant_ids_gin_idx
  ON public.conversations USING gin(participant_ids);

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

  v_first := LEAST(v_user_id, p_other_user_id);
  v_second := GREATEST(v_user_id, p_other_user_id);

  -- Serialize creation for this exact participant pair.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_first::text || ':' || v_second::text, 0)
  );

  -- Do not allow a direct chat if either person has blocked the other.
  IF EXISTS (
    SELECT 1
    FROM public.blocked_users b
    WHERE (b.blocker_id = v_user_id AND b.blocked_id = p_other_user_id)
       OR (b.blocker_id = p_other_user_id AND b.blocked_id = v_user_id)
  ) THEN
    RAISE EXCEPTION 'Messaging is unavailable between these users';
  END IF;

  -- Reuse the oldest existing conversation for this pair.
  -- This includes legacy property conversations, preserving their history.
  SELECT c.id
    INTO v_conversation_id
  FROM public.conversations c
  WHERE cardinality(c.participant_ids) = 2
    AND c.participant_ids @> ARRAY[v_user_id, p_other_user_id]::uuid[]
  ORDER BY c.created_at ASC, c.id ASC
  LIMIT 1
  FOR UPDATE;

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
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.find_or_create_direct_conversation(uuid)
  TO authenticated;
