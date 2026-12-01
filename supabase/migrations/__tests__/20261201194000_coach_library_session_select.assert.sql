-- Run on a disposable Supabase replay. Fixture rows always roll back.
BEGIN;

DO $$
DECLARE
  document_id uuid := gen_random_uuid();
  library_path text := 'library/phase-1-fixture/' || document_id::text || '.pdf';
  other_bucket text := 'phase-1-private-fixture-' || document_id::text;
  coach_id uuid;
  library_document record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets WHERE id = 'coach-library' AND NOT public
  ) THEN
    RAISE EXCEPTION 'Expected the coach-library bucket to exist and be private';
  END IF;

  INSERT INTO public.coach_library_documents (id, description, file_path, file_name, content_type)
  VALUES (document_id, 'Synthetic session fixture', library_path, 'document.pdf', 'application/pdf');

  INSERT INTO storage.buckets (id, name, public) VALUES (other_bucket, other_bucket, false);
  INSERT INTO storage.objects (bucket_id, name)
  VALUES ('coach-library', library_path), (other_bucket, library_path);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);

  FOREACH coach_id IN ARRAY ARRAY[gen_random_uuid(), gen_random_uuid()] LOOP
    PERFORM set_config(
      'request.jwt.claims',
      jsonb_build_object('role', 'authenticated', 'sub', coach_id)::text,
      true
    );

    SELECT id, description, file_path, file_name, content_type
    INTO library_document
    FROM public.coach_library_documents
    WHERE id = document_id;

    IF NOT FOUND
      OR library_document.description IS DISTINCT FROM 'Synthetic session fixture'
      OR library_document.file_path IS DISTINCT FROM library_path
      OR library_document.file_name IS DISTINCT FROM 'document.pdf'
      OR library_document.content_type IS DISTINCT FROM 'application/pdf'
    THEN
      RAISE EXCEPTION 'Expected an authenticated session to read the shared metadata projection';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM storage.objects WHERE bucket_id = 'coach-library' AND name = library_path
    ) THEN
      RAISE EXCEPTION 'Expected an authenticated session to read the referenced library object';
    END IF;

    IF EXISTS (
      SELECT 1 FROM storage.objects WHERE bucket_id = other_bucket AND name = library_path
    ) THEN
      RAISE EXCEPTION 'An authenticated session read an unrelated private object';
    END IF;
  END LOOP;

  RESET ROLE;
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);

  BEGIN
    IF EXISTS (SELECT id FROM public.coach_library_documents WHERE id = document_id) THEN
      RAISE EXCEPTION 'Anonymous session read library metadata';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    IF EXISTS (
      SELECT 1 FROM storage.objects WHERE bucket_id = 'coach-library' AND name = library_path
    ) THEN
      RAISE EXCEPTION 'Anonymous session read the private library object';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
END $$;

ROLLBACK;
