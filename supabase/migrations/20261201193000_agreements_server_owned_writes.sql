-- Agreement ownership and file metadata are managed by verified server workflows.
-- Keep existing SELECT grants and RLS policies for user-scoped reads.
BEGIN;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.agreements
FROM PUBLIC, anon, authenticated;

-- The recorded production catalog already has these privileges. The
-- 20251020013638 replay revokes them, so declare the supported contracts.
GRANT SELECT ON TABLE public.agreements TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agreements TO service_role;

COMMIT;
