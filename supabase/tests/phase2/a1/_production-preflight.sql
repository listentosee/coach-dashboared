\ir _connection-preflight.sql
\if :{?phase2_a1_human_owner_id}
\else
\set phase2_a1_human_owner_id ''
\endif
\if :{?phase2_a1_human_opposite_id}
\else
\set phase2_a1_human_opposite_id ''
\endif

SELECT
  pg_catalog.set_config('phase2_a1.human_owner_id', :'phase2_a1_human_owner_id', true) AS owner_setting,
  pg_catalog.set_config('phase2_a1.human_opposite_id', :'phase2_a1_human_opposite_id', true) AS opposite_setting
\gset

DO $production$
DECLARE
  owner_id uuid;
  opposite_id uuid;
  workload_ids constant uuid[] := ARRAY[
    'e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid,
    '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid
  ];
  workload text;
BEGIN
  IF NOT (
    pg_catalog.current_setting('phase2_a1.target') = 'ejoplrkrqvddiklwsfoj'
    OR (pg_catalog.current_setting('phase2_a1.target') = 'local-disposable'
      AND current_database() = 'phase2_a1_production_local')
  ) THEN
    RAISE EXCEPTION 'A1 production fixtures require the exact approved production or disposable local target';
  END IF;

  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles role
    WHERE role.rolname = 'authenticated'
      AND NOT (rolcanlogin OR rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'A1 requires the existing protected authenticated role';
  END IF;

  FOREACH workload IN ARRAY ARRAY['coach_app', 'coach_admin'] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_catalog.pg_roles r
      JOIN pg_catalog.pg_auth_members membership ON membership.roleid = r.oid
      JOIN pg_catalog.pg_roles gateway ON gateway.oid = membership.member
      WHERE r.rolname = workload AND gateway.rolname = 'authenticator'
        AND NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls
          OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
        AND membership.set_option AND NOT membership.inherit_option AND NOT membership.admin_option
    ) THEN
      RAISE EXCEPTION 'A1 requires the existing P2.1 scoped role attributes and SET-only gateway memberships';
    END IF;
    IF pg_catalog.pg_has_role('anon', workload, 'SET')
      OR pg_catalog.pg_has_role('authenticated', workload, 'SET')
      OR NOT pg_catalog.has_schema_privilege(workload, 'public', 'USAGE')
      OR NOT pg_catalog.has_function_privilege(workload, 'auth.uid()', 'EXECUTE')
    THEN
      RAISE EXCEPTION 'A1 requires P2.1 role separation and existing UID/REST access';
    END IF;
  END LOOP;

  BEGIN
    owner_id := pg_catalog.current_setting('phase2_a1.human_owner_id')::uuid;
    opposite_id := pg_catalog.current_setting('phase2_a1.human_opposite_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'A1 requires two explicitly supplied disposable human subjects';
  END;
  IF owner_id = opposite_id
    OR ARRAY[owner_id, opposite_id] && (workload_ids || ARRAY[
      '00000000-0000-0000-0000-000000000000'::uuid,
      '8f71b867-4fad-44a8-b223-faf58f60a113'::uuid
    ])
  THEN
    RAISE EXCEPTION 'A1 human subjects must be distinct from one another and reserved subjects';
  END IF;
END
$production$;
