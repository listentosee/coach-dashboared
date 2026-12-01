BEGIN;

-- Provision readiness on fresh replays and preserve any existing operator pause.
INSERT INTO public.job_queue_settings (id, processing_enabled)
VALUES (1, true)
ON CONFLICT (id) DO NOTHING;

-- The existing worker reads the pause state before claiming jobs.
GRANT SELECT ON TABLE public.job_queue_settings TO service_role;

COMMIT;
