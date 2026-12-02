\ir _production-preflight.sql
\ir _production-assertions.sql
SET LOCAL request.jwt.claim.sub = '';
SET LOCAL request.jwt.claim.role = '';

SET LOCAL ROLE coach_app;
SET LOCAL request.jwt.claims = '{"role":"coach_app","sub":"e5b33835-4f37-46e6-96f2-397fe15c92b9"}';
DO $app$
BEGIN
  IF public.phase2_a1_workload_identity() IS DISTINCT FROM
      '{"roleMatches":true,"uidMatches":true,"ownSentinelVisible":true,"otherSentinelHidden":true,"humanSentinelHidden":true}'::jsonb
    OR public.phase2_a1_human_ownership() IS DISTINCT FROM
      '{"roleMatches":true,"uidMatches":true,"ownedSentinelVisible":false}'::jsonb
  THEN RAISE EXCEPTION 'A1 application workload SQL probe failed'; END IF;
END
$app$;
RESET ROLE;

SET LOCAL ROLE coach_admin;
SET LOCAL request.jwt.claims = '{"role":"coach_admin","sub":"5dbdf99b-90f8-457e-bbc6-a02bee8700de"}';
DO $admin$
BEGIN
  IF public.phase2_a1_workload_identity() IS DISTINCT FROM
      '{"roleMatches":true,"uidMatches":true,"ownSentinelVisible":true,"otherSentinelHidden":true,"humanSentinelHidden":true}'::jsonb
    OR public.phase2_a1_human_ownership() IS DISTINCT FROM
      '{"roleMatches":true,"uidMatches":true,"ownedSentinelVisible":false}'::jsonb
  THEN RAISE EXCEPTION 'A1 admin workload SQL probe failed'; END IF;
END
$admin$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
  'role', 'authenticated', 'sub', pg_catalog.current_setting('phase2_a1.human_owner_id')
)::text, true) AS owner_claims
\gset
DO $human$
BEGIN
  IF public.phase2_a1_human_ownership() IS DISTINCT FROM
    '{"roleMatches":true,"uidMatches":true,"ownedSentinelVisible":true}'::jsonb
  THEN RAISE EXCEPTION 'A1 human owner SQL probe failed'; END IF;
END
$human$;
SELECT pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
  'role', 'authenticated', 'sub', pg_catalog.current_setting('phase2_a1.human_opposite_id')
)::text, true) AS opposite_claims
\gset
DO $opposite$
BEGIN
  IF public.phase2_a1_human_ownership() IS DISTINCT FROM
    '{"roleMatches":true,"uidMatches":true,"ownedSentinelVisible":false}'::jsonb
  THEN RAISE EXCEPTION 'A1 opposite human SQL probe failed'; END IF;
END
$opposite$;
RESET ROLE;
ROLLBACK;
\echo A1 production SQL fixture assertions passed.
