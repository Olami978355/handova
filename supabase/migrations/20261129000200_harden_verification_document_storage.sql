-- Keep verification evidence private and immutable to ordinary users.
-- Existing INSERT and SELECT policies are intentionally preserved.

DROP POLICY IF EXISTS "Users can update verification docs"
ON storage.objects;

-- Enforce upload limits at the Storage layer, not only in the frontend.
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/*']::text[]
WHERE id = 'verification-docs';

-- Fail rather than silently succeeding if the expected bucket is missing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM storage.buckets
    WHERE id = 'verification-docs'
  ) THEN
    RAISE EXCEPTION 'Required storage bucket verification-docs does not exist';
  END IF;
END;
$$;
