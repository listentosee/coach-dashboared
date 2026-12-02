-- Catalog-only postconditions plus actual permission checks as anon.
-- LIMIT 0 keeps relation permission checks from reading rows.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
BEGIN
  IF EXISTS (SELECT FROM pg_extension WHERE extname = 'pg_graphql')
    OR (SELECT count(*) FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace
      AND r.relname IN ('coach_competitor_counts','comp_team_view','release_eligible_competitors',
        'v_conversation_members_with_profile','v_messages_with_sender')
      AND r.relkind = 'v' AND r.relowner = 'postgres'::regrole
      AND EXISTS (SELECT FROM pg_options_to_table(r.reloptions) opt
        WHERE opt.option_name = 'security_invoker' AND opt.option_value::boolean)) <> 5
  THEN
    RAISE EXCEPTION 'GraphQL extension or reviewed public view configuration differs';
  END IF;

  IF EXISTS (
    SELECT FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace AND CASE
      WHEN r.relkind = 'S' THEN has_sequence_privilege('anon',r.oid,'USAGE,SELECT,UPDATE')
      WHEN r.relkind IN ('r','p','v','m','f') THEN has_table_privilege('anon',r.oid,
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        OR has_any_column_privilege('anon',r.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      ELSE false END
  ) OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND (has_function_privilege('anon',p.oid,'EXECUTE') OR EXISTS (
        SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl WHERE acl.grantee = 0
      ))
  ) OR EXISTS (
    SELECT FROM pg_policy p JOIN pg_class r ON r.oid = p.polrelid
    WHERE r.relnamespace = 'public'::regnamespace AND p.polroles && ARRAY[0::oid,'anon'::regrole::oid]
  ) OR EXISTS (
    SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
    WHERE d.defaclnamespace = 'public'::regnamespace AND d.defaclrole = 'postgres'::regrole
      AND d.defaclobjtype IN ('r','S','f') AND acl.grantee = 'anon'::regrole
  ) THEN
    RAISE EXCEPTION 'Anonymous application privileges or policy targets remain';
  END IF;
END;
$catalog$;

SET LOCAL ROLE anon;
DO $anon$
DECLARE
  target record;
  checked integer := 0;
BEGIN
  IF current_user <> 'anon' THEN RAISE EXCEPTION 'Assert must select the anonymous role'; END IF;
  FOR target IN SELECT r.relname FROM pg_class r
    WHERE r.relnamespace = 'public'::regnamespace AND r.relkind IN ('r','p','v','m','f','S')
    ORDER BY r.relname
  LOOP
    checked := checked + 1;
    BEGIN
      EXECUTE format('SELECT 1 FROM public.%I LIMIT 0',target.relname);
      RAISE EXCEPTION 'Anonymous SELECT was accepted for public.%',target.relname;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  IF checked = 0 THEN RAISE EXCEPTION 'There are no public relations to assert'; END IF;
  RAISE NOTICE 'Anonymous SELECT denied on all % public relations and sequences', checked;
END;
$anon$;
ROLLBACK;
