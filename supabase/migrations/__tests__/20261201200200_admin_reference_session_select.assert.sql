-- Run on a disposable Supabase database. All fixtures roll back.
BEGIN;

DO $$
DECLARE
  admin_id uuid := gen_random_uuid();
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  log_a uuid := gen_random_uuid();
  log_b uuid := gen_random_uuid();
  system_log uuid := gen_random_uuid();
  nice_a text := 'fixture-' || gen_random_uuid()::text;
  nice_b text := 'fixture-' || gen_random_uuid()::text;
  older timestamptz := '2026-10-01T00:00:00Z';
  newer timestamptz := '2026-10-02T00:00:00Z';
  expected_metadata jsonb := jsonb_build_object('source', 'fixture', 'count', 3);
  actor_email text;
  read_count bigint;
  seen_at timestamptz;
BEGIN
  INSERT INTO auth.users (id) VALUES (admin_id), (coach_a), (coach_b);
  INSERT INTO public.profiles
    (id, email, full_name, first_name, last_name, school_name, role, monday_coach_id, school_geo)
  VALUES
    (admin_id, admin_id::text || '@fixture.invalid', 'Fixture Admin', 'Fixture', 'Admin',
      'Fixture School', 'admin', NULL, NULL),
    (coach_a, coach_a::text || '@fixture.invalid', 'Fixture Coach A', 'Fixture', 'A',
      'Fixture School A', 'coach', 'fixture-monday', '{"city":"Fixture City","lat":12.5}'),
    (coach_b, coach_b::text || '@fixture.invalid', 'Fixture Coach B', 'Fixture', 'B',
      'Fixture School B', 'coach', NULL, '{"city":"Fixture Town","lat":-12.5}');

  INSERT INTO public.activity_logs (id, user_id, action, entity_type, entity_id, metadata, ip_address, created_at)
  VALUES
    (log_a, coach_a, 'create', 'team', coach_a, expected_metadata, '192.0.2.1', older),
    (log_b, coach_b, 'update', 'team', coach_b, expected_metadata, '192.0.2.2', newer),
    (system_log, NULL, 'system', 'team', NULL, NULL, NULL, newer);

  INSERT INTO public.nice_framework_work_roles (work_role_id, title, category, created_at)
  VALUES
    (nice_a, 'Fixture Role A', 'fixture', older),
    (nice_b, 'Fixture Role B', 'fixture', newer);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true);

  -- Use the exact returned activity fields and actor relation; the route's
  -- HTTP test separately pins the PostgREST embed expression and filters.
  SELECT p.email INTO actor_email
  FROM public.activity_logs AS a
  LEFT JOIN public.profiles AS p ON p.id = a.user_id
  WHERE a.id = log_b AND a.action = 'update' AND a.entity_type = 'team'
    AND a.entity_id = coach_b AND a.metadata = expected_metadata
    AND a.ip_address = '192.0.2.2' AND a.created_at = newer;
  IF actor_email IS DISTINCT FROM coach_b::text || '@fixture.invalid' THEN
    RAISE EXCEPTION 'Admin activity lookup lost the stored payload or actor relation';
  END IF;

  SELECT count(*) INTO read_count
  FROM public.activity_logs AS a
  LEFT JOIN public.profiles AS p ON p.id = a.user_id
  WHERE a.id IN (log_a, log_b, system_log);
  IF read_count <> 3 THEN
    RAISE EXCEPTION 'Admin cannot see both coaches and the actorless activity row';
  END IF;

  SELECT count(*) INTO read_count
  FROM public.profiles
  WHERE role = 'coach' AND id IN (coach_a, coach_b)
    AND full_name IS NOT NULL AND email IS NOT NULL AND school_name IS NOT NULL
    AND school_geo->>'city' IS NOT NULL
    AND (id <> coach_a OR monday_coach_id = 'fixture-monday');
  IF read_count <> 2 THEN
    RAISE EXCEPTION 'Admin school geography projection is missing expected coach fields';
  END IF;

  SELECT count(work_role_id) INTO read_count
  FROM public.nice_framework_work_roles WHERE work_role_id IN (nice_a, nice_b);
  SELECT created_at INTO seen_at
  FROM public.nice_framework_work_roles WHERE work_role_id IN (nice_a, nice_b)
  ORDER BY created_at DESC LIMIT 1;
  IF read_count <> 2 OR seen_at IS DISTINCT FROM newer THEN
    RAISE EXCEPTION 'Admin session cannot read the reference count and latest timestamp';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', coach_a)::text, true);
  IF NOT EXISTS (SELECT id FROM public.activity_logs WHERE id = log_a)
    OR EXISTS (SELECT id FROM public.activity_logs WHERE id IN (log_b, system_log))
    OR NOT EXISTS (SELECT id FROM public.profiles WHERE id = coach_a)
    OR EXISTS (SELECT id FROM public.profiles WHERE id = coach_b)
  THEN
    RAISE EXCEPTION 'Coach reads leaked another actor or lost existing own-row access';
  END IF;

  SELECT count(work_role_id) INTO read_count
  FROM public.nice_framework_work_roles WHERE work_role_id IN (nice_a, nice_b);
  IF read_count <> 2 THEN
    RAISE EXCEPTION 'Shared NICE reference reads should remain available to authenticated coaches';
  END IF;

  RESET ROLE;
END $$;

ROLLBACK;
