-- Reconstructed from production's recorded migration ledger (version 20260423151434)
-- to keep supabase/migrations/ in parity with prod. Idempotent.
ALTER TABLE public.fillout_webhook_debug ADD COLUMN IF NOT EXISTS request_url text;
