\ir _preview-preflight.sql
\ir _preview-assertions.sql
DROP FUNCTION public.phase2_a1_preview_no_rows() RESTRICT;
NOTIFY pgrst, 'reload schema';
COMMIT;
\echo A1 preview no-row control cleanup committed.
