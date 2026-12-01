-- Run after the P5 and team-image session ACL migrations on a disposable or preview database.
-- The synthetic fixtures and writes roll back.
BEGIN;

DO $$
DECLARE
  admin_id uuid := gen_random_uuid();
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  team_a uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  competitor_a uuid := gen_random_uuid();
  competitor_b uuid := gen_random_uuid();
  candidate_a uuid := gen_random_uuid();
  candidate_b uuid;
  queued_image_job uuid := gen_random_uuid();
  actor uuid;
  own_team uuid;
  foreign_team uuid;
  own_competitor uuid;
  foreign_competitor uuid;
  foreign_coach uuid;
  affected integer;
  missing_acl text;
BEGIN
  SELECT string_agg(format('%s.%s %s', relation_name, column_name, permission), ', '
       ORDER BY relation_name, permission, column_name)
    INTO missing_acl
  FROM (VALUES
    ('public.teams', 'SELECT', ARRAY['id','name','image_url','coach_id']),
    ('public.teams', 'UPDATE', ARRAY['image_url','updated_at']),
    ('public.team_members', 'SELECT', ARRAY['team_id','competitor_id']),
    ('public.team_image_candidates', 'SELECT',
      ARRAY['id','team_id','candidate_path','prompt_used','regen_instructions',
            'status','error_message','generated_at','reviewed_at']),
    ('public.team_image_candidates', 'INSERT',
      ARRAY['team_id','status','prompt_used','regen_instructions']),
    ('public.team_image_candidates', 'UPDATE',
      ARRAY['status','reviewed_at','reviewed_by','candidate_path','prompt_used',
            'regen_instructions','error_message','generated_at']),
    ('public.profiles', 'SELECT', ARRAY['id','role','school_name','full_name']),
    ('public.competitors', 'SELECT',
      ARRAY['id','first_name','grade','gender','race','ethnicity','level_of_technology',
            'game_platform_id','is_active','status']),
    ('public.job_queue', 'SELECT', ARRAY['id','task_type','status'])
  ) AS contract(relation_name, permission, column_names)
  CROSS JOIN LATERAL unnest(column_names) AS column_name
  WHERE NOT pg_catalog.has_column_privilege('authenticated', relation_name, column_name, permission);

  IF missing_acl IS NOT NULL THEN
    RAISE EXCEPTION 'Missing effective authenticated privileges: %', missing_acl;
  END IF;
  IF NOT pg_catalog.has_schema_privilege('authenticated', 'public', 'USAGE')
     OR NOT pg_catalog.has_function_privilege('authenticated', 'public.is_admin_user()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Missing authenticated schema usage or policy helper execution';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_class
      WHERE relnamespace = 'public'::regnamespace AND relrowsecurity
      AND relname IN ('teams','team_members','team_image_candidates','profiles','competitors','job_queue')) <> 6
  THEN
    RAISE EXCEPTION 'Expected RLS on all six relations';
  END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_a), (coach_b);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES
    (admin_id, admin_id || '@fixture.invalid', 'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture Admin School'),
    (coach_a, coach_a || '@fixture.invalid', 'coach', 'Fixture Coach A', 'Fixture', 'Coach A', 'Fixture School A'),
    (coach_b, coach_b || '@fixture.invalid', 'coach', 'Fixture Coach B', 'Fixture', 'Coach B', 'Fixture School B');

  INSERT INTO public.teams (id,coach_id,name,updated_at)
  VALUES
    (team_a, coach_a, 'Fixture Team A', now() - interval '1 day'),
    (team_b, coach_b, 'Fixture Team B', now() - interval '1 day');
  INSERT INTO public.competitors (id,coach_id,first_name,last_name,game_platform_id,is_active,status)
  VALUES
    (competitor_a, coach_a, 'Fixture Competitor A', 'Synthetic', 'fixture-' || competitor_a, true, 'active'),
    (competitor_b, coach_b, 'Fixture Competitor B', 'Synthetic', 'fixture-' || competitor_b, true, 'active');
  INSERT INTO public.team_members (team_id,competitor_id)
  VALUES (team_a,competitor_a), (team_b,competitor_b);
  INSERT INTO public.team_image_candidates (id,team_id,candidate_path,status)
  VALUES (candidate_a,team_a,'fixture-stage-a','pending');
  INSERT INTO public.job_queue (id,task_type,status,payload)
  VALUES (queued_image_job,'team_image_generate','pending','{}'::jsonb);

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role','authenticated','sub',admin_id)::text, true
  );

  IF NOT EXISTS (SELECT id,role FROM public.profiles WHERE id = admin_id AND role = 'admin')
  THEN
    RAISE EXCEPTION 'Verified admin profile query is unavailable';
  END IF;
  IF (SELECT count(*) FROM (
      SELECT t.id,t.name,t.image_url,t.coach_id,p.full_name,p.school_name
      FROM public.teams t LEFT JOIN public.profiles p ON p.id = t.coach_id
      WHERE t.id IN (team_a,team_b) AND t.image_url IS NULL ORDER BY t.name
    ) listed
    WHERE (listed.id = team_a AND listed.full_name = 'Fixture Coach A' AND listed.school_name = 'Fixture School A')
       OR (listed.id = team_b AND listed.full_name = 'Fixture Coach B' AND listed.school_name = 'Fixture School B')
  ) <> 2 THEN
    RAISE EXCEPTION 'Admin team/coach projection omitted a fixture or embedded coach';
  END IF;
  IF (SELECT count(*) FROM (
      SELECT m.team_id,m.competitor_id,c.first_name,c.grade,c.gender,c.race,c.ethnicity,
             c.level_of_technology,c.game_platform_id,c.is_active,c.status
      FROM public.team_members m LEFT JOIN public.competitors c ON c.id = m.competitor_id
      WHERE m.team_id IN (team_a,team_b)
    ) members
    WHERE members.is_active AND members.status <> 'pending'
      AND ((members.competitor_id = competitor_a AND members.first_name = 'Fixture Competitor A'
             AND members.game_platform_id = 'fixture-' || competitor_a)
        OR (members.competitor_id = competitor_b AND members.first_name = 'Fixture Competitor B'
             AND members.game_platform_id = 'fixture-' || competitor_b))
  ) <> 2 THEN
    RAISE EXCEPTION 'Admin membership projection omitted a fixture or embedded competitor';
  END IF;
  IF NOT EXISTS (
    SELECT c.id,c.team_id,c.candidate_path,c.prompt_used,c.regen_instructions,c.status,
           c.error_message,c.generated_at,c.reviewed_at,t.coach_id,t.image_url
    FROM public.team_image_candidates c LEFT JOIN public.teams t ON t.id = c.team_id
    WHERE c.id = candidate_a AND c.status = 'pending' AND t.coach_id = coach_a AND t.image_url IS NULL
    ORDER BY c.generated_at DESC
  ) THEN
    RAISE EXCEPTION 'Admin candidate projection omitted the pending fixture or embedded team';
  END IF;
  IF (SELECT count(*) FROM (
    SELECT id FROM public.job_queue WHERE id = queued_image_job
    AND task_type IN ('team_image_bulk_generate','team_image_generate') AND status IN ('pending','running')
  ) qualifying) <> 1 THEN
    RAISE EXCEPTION 'Admin image job count omitted the matching fixture';
  END IF;

  INSERT INTO public.team_image_candidates (team_id,status,prompt_used,regen_instructions)
  VALUES (team_b,'pending','Fixture prompt','Fixture revision')
  RETURNING id INTO candidate_b;
  IF candidate_b IS NULL THEN
    RAISE EXCEPTION 'Admin candidate generation must insert and return the new ID';
  END IF;
  UPDATE public.team_image_candidates
  SET prompt_used = 'Fixture updated prompt', regen_instructions = 'Fixture updated revision',
      status = 'pending', error_message = NULL, generated_at = now()
  WHERE id = candidate_b;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admin candidate regeneration update affected zero rows';
  END IF;
  UPDATE public.team_image_candidates
  SET status = 'accepted', reviewed_at = now(), reviewed_by = admin_id, candidate_path = NULL
  WHERE id = candidate_a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admin candidate review update affected zero rows';
  END IF;
  UPDATE public.teams SET image_url = 'fixture-published-a', updated_at = now() - interval '1 day'
  WHERE id = team_a;
  IF NOT FOUND OR NOT EXISTS (SELECT id,image_url FROM public.teams WHERE id = team_a AND image_url = 'fixture-published-a')
  THEN
    RAISE EXCEPTION 'Admin team image metadata update failed';
  END IF;

  FOREACH actor IN ARRAY ARRAY[coach_a,coach_b] LOOP
    IF actor = coach_a THEN
      own_team := team_a;
      foreign_team := team_b;
      own_competitor := competitor_a;
      foreign_competitor := competitor_b;
      foreign_coach := coach_b;
    ELSE
      own_team := team_b;
      foreign_team := team_a;
      own_competitor := competitor_b;
      foreign_competitor := competitor_a;
      foreign_coach := coach_a;
    END IF;
    PERFORM pg_catalog.set_config(
      'request.jwt.claims', pg_catalog.jsonb_build_object('role','authenticated','sub',actor)::text, true
    );

    IF NOT EXISTS (SELECT id FROM public.teams WHERE id = own_team)
      OR NOT EXISTS (SELECT team_id,competitor_id FROM public.team_members
                     WHERE team_id = own_team AND competitor_id = own_competitor)
    THEN
      RAISE EXCEPTION 'Expected owner to retain own team and membership visibility under existing policies';
    END IF;
    IF EXISTS (SELECT id FROM public.teams WHERE id = foreign_team)
      OR EXISTS (SELECT team_id,competitor_id FROM public.team_members WHERE team_id = foreign_team)
      OR EXISTS (SELECT id FROM public.competitors WHERE id = foreign_competitor)
      OR EXISTS (SELECT id FROM public.profiles WHERE id = foreign_coach)
      OR EXISTS (SELECT id FROM public.team_image_candidates WHERE id IN (candidate_a,candidate_b))
      OR EXISTS (SELECT id FROM public.job_queue WHERE id = queued_image_job)
    THEN
      RAISE EXCEPTION 'Ordinary coach must not see foreign team or roster, either candidate, or image job';
    END IF;

    UPDATE public.team_image_candidates SET status = 'rejected' WHERE id IN (candidate_a,candidate_b);
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 0 THEN
      RAISE EXCEPTION 'Ordinary coach candidate update must affect zero rows';
    END IF;
    BEGIN
      INSERT INTO public.team_image_candidates (team_id,status) VALUES (own_team,'pending');
      RAISE EXCEPTION 'Ordinary coach candidate insert must be denied';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    UPDATE public.teams SET image_url = 'fixture-denied', updated_at = now() WHERE id = foreign_team;
    IF FOUND THEN
      RAISE EXCEPTION 'Ordinary coach foreign metadata update must affect zero rows';
    END IF;
    UPDATE public.teams SET image_url = 'fixture-owner-image', updated_at = now() - interval '1 day'
    WHERE id = own_team;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expected existing owner policy to allow own image metadata update';
    END IF;
  END LOOP;

  RESET ROLE;
  IF (SELECT count(*) FROM public.teams WHERE id IN (team_a,team_b)
      AND image_url = 'fixture-owner-image' AND updated_at = now()) <> 2
     OR NOT EXISTS (SELECT id FROM public.team_image_candidates WHERE id = candidate_a
                    AND status = 'accepted' AND reviewed_by = admin_id AND candidate_path IS NULL)
     OR NOT EXISTS (SELECT id FROM public.team_image_candidates WHERE id = candidate_b
                    AND status = 'pending' AND prompt_used = 'Fixture updated prompt')
  THEN
    RAISE EXCEPTION 'Fixture update outcomes or team timestamp trigger did not match';
  END IF;
  RAISE NOTICE 'P6a synthetic ACLs and RLS verified: 2 admin teams, 2 coach embeds, 2 competitor embeds, 1 active job; admin writes passed and both coaches remained owner-scoped.';
END $$;

ROLLBACK;
