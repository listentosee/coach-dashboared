\ir _connection-preflight.sql
DO $preview$
DECLARE
  target text := pg_catalog.current_setting('phase2_a1.target');
BEGIN
  IF NOT (
    (target ~ '^[a-z0-9]{20}$' AND target NOT IN ('ejoplrkrqvddiklwsfoj', 'hwgfajpdicynvxqpbszk'))
    OR (target = 'local-disposable' AND current_database() = 'phase2_a1_preview_local')
  ) THEN
    RAISE EXCEPTION 'A1 preview control requires the separately confirmed fresh preview or disposable local target';
  END IF;
END
$preview$;
