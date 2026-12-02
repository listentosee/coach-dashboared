\ir _production-preflight.sql
\ir _production-assertions.sql

DROP FUNCTION public.phase2_a1_human_ownership() RESTRICT;
DROP FUNCTION public.phase2_a1_workload_identity() RESTRICT;
DROP TABLE phase2_a1_production.sentinels RESTRICT;
DROP SCHEMA phase2_a1_production RESTRICT;
NOTIFY pgrst, 'reload schema';
COMMIT;
\echo A1 production fixture cleanup committed.
