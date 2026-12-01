-- Reconstructed from production's recorded migration ledger (version 20260423032805)
-- to keep supabase/migrations/ in parity with prod. Applied in prod; idempotent.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'competition-certificates',
  'competition-certificates',
  false,
  5242880,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO NOTHING;
