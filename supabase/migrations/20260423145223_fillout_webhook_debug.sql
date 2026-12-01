-- Reconstructed from production's recorded migration ledger (version 20260423145223)
-- to keep supabase/migrations/ in parity with prod. (Debug table; dropped again in 20260423161515.)
CREATE TABLE IF NOT EXISTS public.fillout_webhook_debug (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  received_at timestamptz NOT NULL DEFAULT now(),
  content_type text,
  header_names text[],
  raw_body text,
  parsed_top_keys text[]
);
ALTER TABLE public.fillout_webhook_debug ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS admins_select_fillout_webhook_debug ON public.fillout_webhook_debug;
CREATE POLICY admins_select_fillout_webhook_debug ON public.fillout_webhook_debug
  FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin'));
COMMENT ON TABLE public.fillout_webhook_debug IS 'Short-lived debug capture of raw Fillout webhook payloads. Remove after diagnosis.';
