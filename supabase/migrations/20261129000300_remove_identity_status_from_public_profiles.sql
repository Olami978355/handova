BEGIN;

-- Remove individual identity-review status from the public profile view.
-- Preserve public directory fields and the conditional phone visibility.

DROP VIEW IF EXISTS public.public_profiles;

CREATE VIEW public.public_profiles AS
SELECT
  id,
  full_name,
  username,
  avatar_url,
  role,
  lasrera_id,
  created_at,
  CASE
    WHEN phone_public AND auth.uid() IS NOT NULL THEN phone
    ELSE NULL::text
  END AS phone,
  is_system_account
FROM public.profiles
WHERE account_status IS DISTINCT FROM 'suspended'::text;

ALTER VIEW public.public_profiles OWNER TO postgres;

REVOKE ALL ON public.public_profiles FROM PUBLIC;

GRANT SELECT ON public.public_profiles
TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
