BEGIN;

SET LOCAL search_path = pg_catalog;

DO $scoped_role_assertions$
DECLARE
  workload text;
  other_workload text;
  workload_id oid;
  gateway_id oid := 'authenticator'::regrole;
  gateway_grantor oid;
  unsafe_object text;
  net_schema oid := to_regnamespace('net');
BEGIN
  -- PostgREST deployment environment can override DB settings. The separate
  -- catalog check also requires the owner-verified exposed schema list.
  IF 'net' = ANY(regexp_split_to_array(lower(coalesce(current_setting('pgrst.db_schemas', true), '')), '\s*,\s*'))
    OR EXISTS (
      SELECT FROM pg_db_role_setting AS settings
      CROSS JOIN LATERAL unnest(settings.setconfig) AS config(value)
      WHERE settings.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
        AND settings.setrole IN (0, gateway_id)
        AND split_part(config.value, '=', 1) = 'pgrst.db_schemas'
        AND 'net' = ANY(regexp_split_to_array(lower(split_part(config.value, '=', 2)), '\s*,\s*'))
    )
  THEN
    RAISE EXCEPTION 'PostgREST database settings expose the managed net schema';
  END IF;

  FOREACH workload IN ARRAY ARRAY['coach_app', 'coach_admin'] LOOP
    other_workload := CASE WHEN workload = 'coach_app' THEN 'coach_admin' ELSE 'coach_app' END;

    SELECT oid INTO workload_id
    FROM pg_roles
    WHERE rolname = workload
      AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND rolconnlimit = -1 AND rolvaliduntil IS NULL;
    IF workload_id IS NULL OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = workload_id) THEN
      RAISE EXCEPTION 'Missing or overprivileged workload role: %', workload;
    END IF;

    SELECT grantor INTO STRICT gateway_grantor
    FROM pg_auth_members
    WHERE roleid = workload_id AND member = gateway_id
      AND NOT admin_option AND NOT inherit_option AND set_option;

    IF EXISTS (
      SELECT FROM pg_auth_members AS membership
      WHERE membership.member = workload_id OR (
        membership.roleid = workload_id
        AND NOT (
          (membership.member = gateway_id AND membership.grantor = gateway_grantor
            AND NOT membership.admin_option AND NOT membership.inherit_option AND membership.set_option)
          OR (membership.member = gateway_grantor AND membership.grantor = 10
            AND membership.admin_option AND NOT membership.inherit_option AND NOT membership.set_option)
        )
      )
    ) OR NOT pg_has_role('authenticator', workload, 'SET')
      OR pg_has_role('authenticator', workload, 'USAGE')
      OR pg_has_role('anon', workload, 'MEMBER')
      OR pg_has_role('authenticated', workload, 'MEMBER')
      OR pg_has_role(other_workload, workload, 'MEMBER')
      OR pg_has_role(workload, 'service_role', 'SET')
    THEN
      RAISE EXCEPTION 'Unexpected workload membership or options: %', workload;
    END IF;

    IF net_schema IS NOT NULL THEN
      -- Existing managed PUBLIC access is permissible only at authenticated
      -- parity. Compare individual privileges rather than aggregate truth.
      IF EXISTS (
        SELECT FROM unnest(ARRAY['USAGE', 'CREATE']) AS privilege(verb)
        WHERE has_schema_privilege(workload, net_schema, privilege.verb)
          AND NOT has_schema_privilege('authenticated', net_schema, privilege.verb)
      ) THEN
        RAISE EXCEPTION 'Workload exceeds authenticated net schema privileges: %', workload;
      END IF;

      IF has_schema_privilege(workload, net_schema, 'USAGE') THEN
        SELECT format('net.%I', relation.relname) INTO unsafe_object
        FROM pg_class AS relation
        CROSS JOIN LATERAL unnest(
          CASE WHEN relation.relkind = 'S' THEN ARRAY['SELECT', 'UPDATE', 'USAGE']
            WHEN current_setting('server_version_num')::integer >= 170000
              THEN ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']
            ELSE ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
          END
        ) AS privilege(verb)
        WHERE relation.relnamespace = net_schema
          AND CASE WHEN relation.relkind = 'S' THEN
            has_sequence_privilege(workload, relation.oid, privilege.verb)
              AND NOT has_sequence_privilege('authenticated', relation.oid, privilege.verb)
          WHEN relation.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
            has_table_privilege(workload, relation.oid, privilege.verb)
              AND NOT has_table_privilege('authenticated', relation.oid, privilege.verb)
          ELSE false END
        ORDER BY relation.relname
        LIMIT 1;
        IF unsafe_object IS NOT NULL THEN
          RAISE EXCEPTION 'Workload exceeds authenticated net relation privileges: % on %', workload, unsafe_object;
        END IF;

        IF EXISTS (
          SELECT FROM pg_class AS relation
          JOIN pg_attribute AS column_info ON column_info.attrelid = relation.oid
          CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS privilege(verb)
          WHERE relation.relnamespace = net_schema AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND column_info.attnum > 0 AND NOT column_info.attisdropped
            AND has_column_privilege(workload, relation.oid, column_info.attnum, privilege.verb)
            AND NOT has_column_privilege('authenticated', relation.oid, column_info.attnum, privilege.verb)
        ) OR EXISTS (
          SELECT FROM pg_proc AS routine
          WHERE routine.pronamespace = net_schema
            AND has_function_privilege(workload, routine.oid, 'EXECUTE')
            AND NOT has_function_privilege('authenticated', routine.oid, 'EXECUTE')
        ) OR EXISTS (
          SELECT FROM pg_type AS datatype
          WHERE datatype.typnamespace = net_schema
            AND has_type_privilege(workload, datatype.oid, 'USAGE')
            AND NOT has_type_privilege('authenticated', datatype.oid, 'USAGE')
        ) THEN
          RAISE EXCEPTION 'Workload exceeds authenticated net column, routine or type privileges: %', workload;
        END IF;
      END IF;
    END IF;

    IF EXISTS (
      SELECT FROM pg_shdepend
      WHERE refclassid = 'pg_authid'::regclass AND refobjid = workload_id
        AND deptype IN ('o', 'a', 'i', 'r')
    ) THEN
      RAISE EXCEPTION 'Workload owns an object or has a direct ACL or policy: %', workload;
    END IF;

    IF NOT has_schema_privilege(workload, 'public', 'USAGE')
      OR NOT has_function_privilege(workload, 'auth.uid()', 'EXECUTE')
    THEN
      RAISE EXCEPTION 'Fixture REST and UID primitives are unavailable: %', workload;
    END IF;

    IF has_database_privilege(workload, current_database(), 'CREATE') OR EXISTS (
      SELECT FROM pg_namespace
      WHERE nspname IN ('public', 'private', 'storage', 'vault', 'auth', 'net')
        AND has_schema_privilege(workload, oid, 'CREATE')
    ) THEN
      RAISE EXCEPTION 'Workload can create application objects: %', workload;
    END IF;

    -- has_*_privilege checks effective access, including PUBLIC and column ACLs.
    SELECT format('%I.%I', ns.nspname, relation.relname) INTO unsafe_object
    FROM pg_class AS relation
    JOIN pg_namespace AS ns ON ns.oid = relation.relnamespace
    WHERE ns.nspname IN ('public', 'private', 'storage', 'vault', 'auth')
      AND has_schema_privilege(workload, ns.oid, 'USAGE')
      AND CASE
        WHEN relation.relkind = 'S' THEN
          has_sequence_privilege(workload, relation.oid, 'USAGE, SELECT, UPDATE')
        WHEN relation.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_table_privilege(workload, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR CASE WHEN current_setting('server_version_num')::integer >= 170000
            THEN has_table_privilege(workload, relation.oid, 'MAINTAIN')
            ELSE false
          END
          OR has_any_column_privilege(workload, relation.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        ELSE false
      END
    ORDER BY ns.nspname, relation.relname
    LIMIT 1;
    IF unsafe_object IS NOT NULL THEN
      RAISE EXCEPTION 'Workload has effective relation access: % on %', workload, unsafe_object;
    END IF;

    -- The replay baseline contains legacy invoker-only public RPCs. No fixture
    -- requires granting them. Trigger functions are not callable as RPCs.
    SELECT routine.oid::regprocedure::text INTO unsafe_object
    FROM pg_proc AS routine
    JOIN pg_namespace AS ns ON ns.oid = routine.pronamespace
    WHERE ns.nspname IN ('public', 'private', 'storage', 'vault', 'auth')
      AND routine.prokind IN ('f', 'p')
      AND routine.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
      AND has_schema_privilege(workload, ns.oid, 'USAGE')
      AND has_function_privilege(workload, routine.oid, 'EXECUTE')
      AND NOT (
        NOT routine.prosecdef
        AND routine.prosrc !~* '\mexecute\M'
        AND regexp_replace(lower(pg_get_functiondef(routine.oid)), '["[:space:]]', '', 'g')
          !~ '(net\.|supabase_functions\.http_request|http_request_queue|_http_response)'
        AND routine.oid::regprocedure::text IN (
          'auth.role()', 'auth.uid()', 'auth.jwt()',
          'public.generate_profile_update_token()',
          'public.is_admin(uuid)',
          'public.job_queue_cleanup(interval)',
          'public.job_queue_enqueue(text,jsonb,timestamp with time zone,integer)',
          'public.fetch_unread_alert_candidates(integer,uuid,boolean)',
          'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])',
          'public.mark_unread_alert_sent(uuid,integer)'
        )
      )
    ORDER BY ns.nspname, routine.proname, routine.oid
    LIMIT 1;
    IF unsafe_object IS NOT NULL THEN
      RAISE EXCEPTION 'Workload has unexpected effective routine EXECUTE: % on %', workload, unsafe_object;
    END IF;
  END LOOP;
END;
$scoped_role_assertions$;

ROLLBACK;
