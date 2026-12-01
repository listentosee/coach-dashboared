BEGIN;

-- Only trusted server operations may delete profile rows and their dependents.
REVOKE DELETE, TRUNCATE ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

-- Preserve existing production service writes when replaying the tracked ledger.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO service_role;

COMMIT;
