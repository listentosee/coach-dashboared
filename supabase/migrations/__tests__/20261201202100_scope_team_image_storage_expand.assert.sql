-- Discardable synthetic evidence for the additive release.
BEGIN;
-- Let fixture DELETE statements reach the Storage policies on hosted previews.
SELECT pg_catalog.set_config('storage.allow_delete_query', 'true', true);

DO $$
DECLARE
  coach_id uuid := gen_random_uuid();
  team_id uuid := gen_random_uuid();
  object_key text := format('_team_uploads/%s/%s/%s.png', coach_id, team_id, gen_random_uuid());
BEGIN
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'team-images' AND NOT public) THEN
    RAISE EXCEPTION 'Expected a private team-images bucket';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname IN ('team_images_select_owned_team','team_images_insert_owned_team',
                         'team_images_update_admin','team_images_delete_owned_team',
                         'Authenticated User Access jrj208_0','Authenticated User Access jrj208_1',
                         'Authenticated User Access jrj208_2','Authenticated User Access jrj208_3')) <> 8
  THEN
    RAISE EXCEPTION 'Expected additive team image policies while the four preceding policies coexist';
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger
             WHERE tgrelid = 'public.teams'::regclass AND tgname = 'guard_team_image_pointer') THEN
    RAISE EXCEPTION 'Pointer enforcement must wait for the contract migration';
  END IF;
  IF pg_catalog.has_schema_privilege('anon', 'team_image_security', 'USAGE')
    OR pg_catalog.has_function_privilege('authenticated', 'team_image_security.guard_team_image_pointer()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Unexpected access to the internal team-image guard';
  END IF;

  INSERT INTO auth.users (id) VALUES (coach_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES (coach_id,coach_id || '@fixture.invalid','coach','Fixture Coach','Fixture','Coach','Fixture School');
  INSERT INTO public.teams (id,coach_id,name) VALUES (team_id,coach_id,'Fixture Team');

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub','',true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role','',true);
  PERFORM pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('role','authenticated','sub',coach_id)::text,true);

  IF NOT team_image_security.can_access_object(object_key,coach_id::text,'insert')
     OR team_image_security.can_access_object(object_key,coach_id::text,'update')
     OR team_image_security.can_access_object(object_key,gen_random_uuid()::text,'insert')
  THEN
    RAISE EXCEPTION 'Candidate policy predicates must recognize the immutable authorized key';
  END IF;
  INSERT INTO storage.objects (bucket_id,name,owner_id) VALUES ('team-images',object_key,coach_id::text);
  UPDATE public.teams SET image_url = object_key WHERE id = team_id AND image_url IS NULL;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM storage.objects WHERE bucket_id='team-images' AND name=object_key)
  THEN
    RAISE EXCEPTION 'Additive release must support linking and reading the new object';
  END IF;
  RESET ROLE;
END $$;

ROLLBACK;
