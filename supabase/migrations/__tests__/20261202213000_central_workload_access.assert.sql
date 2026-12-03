\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable central workload fixture'
  THEN RAISE EXCEPTION 'Central workload behavior requires a marked disposable database'; END IF;
  INSERT INTO auth.users(id) VALUES ('b3c00000-0000-4000-8000-000000000001');
  INSERT INTO public.profiles(id,email,role,first_name,last_name,full_name,school_name)
  VALUES ('b3c00000-0000-4000-8000-000000000001','coach@central.fixture.invalid',
    'coach','Fixture','Coach','Fixture Coach','Fixture School');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name,grade,gender,race,ethnicity,
    years_competing,level_of_technology,is_18_or_over,email_school,status)
  VALUES ('b3c00000-0000-4000-8000-000000000002','b3c00000-0000-4000-8000-000000000001',
    'Fixture','Competitor','12','fixture','fixture','fixture',1,'pc',true,'student@central.fixture.invalid','pending');
  INSERT INTO storage.buckets(id,name,public) VALUES ('central-other-fixture','central-other-fixture',false);
END;
$fixture$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $app$
BEGIN
  IF (public.job_queue_enqueue('fixture_central_workload','{}'::jsonb,now(),5)).id IS NULL
  THEN RAISE EXCEPTION 'Central coach workload cannot enqueue through the existing invoker'; END IF;
  UPDATE public.competitors SET status='profile' WHERE id='b3c00000-0000-4000-8000-000000000002';
  IF NOT FOUND THEN RAISE EXCEPTION 'Central coach workload could not write the server-owned competitor state'; END IF;
  BEGIN
    PERFORM public.run_season_archive('fixture-central',true);
    RAISE EXCEPTION 'Central coach workload called the administrator archive';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM FROM public.nice_framework_work_roles;
    RAISE EXCEPTION 'Central coach workload opened the administrator-only table';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  INSERT INTO storage.objects(bucket_id,name) VALUES ('monday-cache','central-fixture.json');
  IF NOT EXISTS (SELECT FROM storage.objects WHERE bucket_id='monday-cache' AND name='central-fixture.json')
  THEN RAISE EXCEPTION 'Central coach workload could not read its allowed bucket'; END IF;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('central-other-fixture','central-fixture.json');
    RAISE EXCEPTION 'Central coach workload wrote an unlisted bucket';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('competition-certificates','central-fixture.pdf');
    RAISE EXCEPTION 'Central coach workload wrote the administrator-only certificate bucket';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$app$;

SET LOCAL ROLE coach_admin;
DO $admin$
BEGIN
  PERFORM FROM public.nice_framework_work_roles;
  PERFORM FROM public.coach_competitor_counts;
  UPDATE public.competitors SET status='complete' WHERE id='b3c00000-0000-4000-8000-000000000002';
  IF NOT FOUND THEN RAISE EXCEPTION 'Central admin workload could not write server-owned competitor state'; END IF;
  INSERT INTO storage.objects(bucket_id,name) VALUES ('competition-certificates','central-fixture.pdf');
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('central-other-fixture','central-fixture.json');
    RAISE EXCEPTION 'Central admin workload wrote an unlisted bucket';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$admin$;

SET LOCAL ROLE coach_app;
DO $read_certificate$
BEGIN
  IF NOT EXISTS (SELECT FROM storage.objects WHERE bucket_id='competition-certificates' AND name='central-fixture.pdf')
  THEN RAISE EXCEPTION 'Central coach workload could not read the certificate bucket'; END IF;
END;
$read_certificate$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
