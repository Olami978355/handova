-- Keep agreement documents private and enforce upload restrictions.
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 20971520,
  allowed_mime_types = ARRAY[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp'
  ]
WHERE id = 'agreements';

-- Browser clients must upload through the authenticated Edge Function.
-- The service-role function performs the actual storage upload.
DROP POLICY IF EXISTS "Landlords/Agents can upload agreement docs"
ON storage.objects;

DROP POLICY IF EXISTS "Landlords/Agents can update agreement docs"
ON storage.objects;

-- Intentionally preserve all existing SELECT policies:
-- deal participants and assigned lawyers retain their existing read access.

-- Allow accepted delegates with signing authority to view deal agreements.
DROP POLICY IF EXISTS "Authorised delegates can view agreement docs"
ON storage.objects;

CREATE POLICY "Authorised delegates can view agreement docs"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'agreements'
  AND EXISTS (
    SELECT 1
    FROM public.deal_delegates dd
    WHERE dd.deal_id::text = (storage.foldername(name))[1]
      AND dd.delegate_id = auth.uid()
      AND dd.can_sign = true
      AND dd.status = 'accepted'
  )
);
