-- Synthetic disposable preview only. All fixtures are rolled back.
BEGIN;
-- Let fixture DELETE statements reach the Storage policies on hosted previews.
SELECT pg_catalog.set_config('storage.allow_delete_query', 'true', true);

DO $$
DECLARE
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  team_a uuid := gen_random_uuid();
  team_shared uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  candidate_id uuid := gen_random_uuid();
  upload_a text := format('_team_uploads/%s/%s/%s.png', coach_a, team_a, gen_random_uuid());
  upload_b text := format('_team_uploads/%s/%s/%s.png', coach_b, team_b, gen_random_uuid());
  staged text := format('_candidates/%s.png', candidate_id);
  final_a text := format('_team_published/%s/%s.png', coach_a, team_a);
  old_final_a text := format('%s/%s.png', coach_a, team_a);
  legacy_a text := format('%s/fixture-old.png', coach_a);
  unproven_legacy text := format('%s/fixture-unproven.png', coach_a);
  changed integer;
BEGIN
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'team-images' AND NOT public) THEN
    RAISE EXCEPTION 'Expected a private team-images bucket';
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (policyname LIKE 'Authenticated User Access jrj208_%'
        OR policyname IN ('Allow authenticated access to team-images','Allow authenticated uploads to team-images',
                          'Allow authenticated updates to team-images','Allow authenticated deletes to team-images'))
  ) THEN
    RAISE EXCEPTION 'Unscoped historic team-image policies are still active';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname IN ('team_images_select_owned_team','team_images_insert_owned_team',
                         'team_images_update_admin','team_images_delete_owned_team')) <> 4
  THEN
    RAISE EXCEPTION 'Expected four scoped team-image operation policies';
  END IF;

  INSERT INTO auth.users (id) VALUES (coach_a),(coach_b),(admin_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES
    (coach_a, coach_a || '@fixture.invalid','coach','Fixture Coach A','Fixture','Coach A','Fixture School'),
    (coach_b, coach_b || '@fixture.invalid','coach','Fixture Coach B','Fixture','Coach B','Fixture School'),
    (admin_id, admin_id || '@fixture.invalid','admin','Fixture Admin','Fixture','Admin','Fixture School');

  -- Simulate legacy pointers that predate the new database guard.
  ALTER TABLE public.teams DISABLE TRIGGER guard_team_image_pointer;
  INSERT INTO public.teams (id,coach_id,name,image_url)
  VALUES (team_a,coach_a,'Fixture Team A',legacy_a),
         (team_shared,coach_a,'Fixture Shared Team',legacy_a),
         (team_b,coach_b,'Fixture Team B',unproven_legacy);
  ALTER TABLE public.teams ENABLE TRIGGER guard_team_image_pointer;

  INSERT INTO public.team_image_candidates (id,team_id,status) VALUES (candidate_id,team_a,'pending');
  INSERT INTO storage.objects (bucket_id,name,owner_id)
  VALUES ('team-images',legacy_a,coach_a::text),
         ('team-images',old_final_a,admin_id::text),
         ('team-images',unproven_legacy,coach_b::text);

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub','',true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role','',true);
  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',coach_a)::text,true);

  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name IN (legacy_a,unproven_legacy,old_final_a))
  THEN
    RAISE EXCEPTION 'Historical flat keys must remain outside the new namespace even if referenced';
  END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = legacy_a;
  IF FOUND THEN RAISE EXCEPTION 'A shared legacy object must be retained'; END IF;
  BEGIN
    INSERT INTO storage.objects (bucket_id,name,owner_id) VALUES ('team-images',upload_b,coach_a::text);
    RAISE EXCEPTION 'Coach must not upload to another team';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO storage.objects (bucket_id,name,owner_id) VALUES ('team-images',upload_a,coach_a::text);
  IF NOT EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name = upload_a) THEN
    RAISE EXCEPTION 'Coach cannot read own pending immutable image';
  END IF;
  BEGIN
    UPDATE public.teams SET image_url = upload_a WHERE id = team_shared;
    RAISE EXCEPTION 'A valid object must not be linked to a different team';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.teams SET image_url = unproven_legacy WHERE id = team_a;
    RAISE EXCEPTION 'A browser cannot bind a legacy or unproven pointer';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.teams SET image_url = upload_b WHERE id = team_a;
    RAISE EXCEPTION 'A browser cannot bind a foreign or missing image';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF NOT EXISTS (SELECT FROM public.teams WHERE id = team_a AND image_url = legacy_a) THEN
    RAISE EXCEPTION 'A rejected replacement must preserve the previous pointer';
  END IF;
  UPDATE public.teams SET image_url = upload_a WHERE id = team_a AND image_url = legacy_a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Coach cannot bind an owned upload'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = upload_a;
  IF FOUND THEN RAISE EXCEPTION 'An active image must not be removed directly'; END IF;
  UPDATE storage.objects SET owner_id = coach_a::text WHERE bucket_id = 'team-images' AND name = upload_a;
  IF FOUND THEN RAISE EXCEPTION 'Coach upload keys must be immutable'; END IF;
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name = legacy_a) THEN
    RAISE EXCEPTION 'Replacing a pointer granted historical storage access';
  END IF;

  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',coach_b)::text,true);
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name IN (legacy_a,upload_a)) THEN
    RAISE EXCEPTION 'Coach must not see another coach’s objects';
  END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = upload_a;
  IF FOUND THEN RAISE EXCEPTION 'Coach must not delete another team’s object'; END IF;
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name = unproven_legacy) THEN
    RAISE EXCEPTION 'An exact pointer and different namespace must not grant access';
  END IF;

  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',admin_id)::text,true);
  INSERT INTO storage.objects (bucket_id,name,owner_id)
  VALUES ('team-images',staged,admin_id::text),('team-images',final_a,admin_id::text);
  INSERT INTO storage.objects (bucket_id,name,owner_id)
  VALUES ('team-images',staged,admin_id::text),('team-images',final_a,admin_id::text)
  ON CONFLICT (bucket_id,name) DO UPDATE SET owner_id = EXCLUDED.owner_id;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 2 THEN RAISE EXCEPTION 'Verified admin cannot upsert existing staged and final paths'; END IF;
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'team-images' AND name IN (staged,final_a,upload_a)) <> 3
    OR EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name IN (legacy_a,old_final_a))
  THEN
    RAISE EXCEPTION 'Admin read must expose current staged, published and uploaded keys only';
  END IF;
  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',coach_a)::text,true);
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name = staged) THEN
    RAISE EXCEPTION 'Coach must not see the stage for their own team';
  END IF;
  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',admin_id)::text,true);
  UPDATE public.teams SET image_url = final_a WHERE id = team_a AND image_url = upload_a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Admin cannot link a verified published object'; END IF;
  UPDATE public.team_image_candidates SET status = 'accepted', candidate_path = NULL WHERE id = candidate_id;
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = staged;
  IF NOT FOUND THEN RAISE EXCEPTION 'Admin cannot remove a staged object after saving review'; END IF;

  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',coach_a)::text,true);
  IF NOT EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name = final_a) THEN
    RAISE EXCEPTION 'The team owner cannot read an accepted published object';
  END IF;
  UPDATE public.teams SET image_url = NULL WHERE id = team_a AND image_url = final_a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Coach cannot unlink their accepted image'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name IN (final_a,upload_a);
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 2 THEN RAISE EXCEPTION 'Coach cannot clean up team-bound objects after unlink'; END IF;

  RESET ROLE;
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'team-images' AND name IN (legacy_a,unproven_legacy,old_final_a)) <> 3
  THEN
    RAISE EXCEPTION 'Historical bytes must be retained';
  END IF;
  SET LOCAL ROLE anon;
  PERFORM pg_catalog.set_config('request.jwt.claims','{"role":"anon"}',true);
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'team-images' AND name = legacy_a) THEN
    RAISE EXCEPTION 'Anonymous access to a team image must be denied';
  END IF;
  RESET ROLE;

  RAISE NOTICE 'Team image ACLs: private bucket, scoped writes, preserved historical bytes, admin and coach workflow, denied anonymous/foreign reads.';
END $$;

ROLLBACK;
