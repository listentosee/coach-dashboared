-- Reconstructed from production's recorded migration ledger (version 20260423161515)
-- to keep supabase/migrations/ in parity with prod.
ALTER PUBLICATION supabase_realtime ADD TABLE public.survey_results;
DROP TABLE IF EXISTS public.fillout_webhook_debug;
