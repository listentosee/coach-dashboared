BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.data_api_guard()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_claims jsonb;
  v_claim_role text;
  v_set_role text;
  v_iss text;
  v_expected_iss text;
  v_reason text;
  v_code text;
  v_status integer;
  v_message text;
BEGIN
  v_claims := COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  v_claim_role := v_claims ->> 'role';
  -- Inside SECURITY DEFINER the request role comes from PostgREST's SET ROLE.
  v_set_role := NULLIF(pg_catalog.current_setting('role', true), 'none');
  v_iss := v_claims ->> 'iss';

  IF v_claim_role = 'service_role' OR v_set_role = 'service_role' THEN
    v_reason := 'service_role';
    v_code := 'CD403';
    v_status := 403;
    v_message := 'service_role may not use the Data API';
  ELSIF v_claim_role IN ('coach_admin', 'coach_app', 'coach_ingress', 'coach_auth') OR v_set_role IN ('coach_admin', 'coach_app', 'coach_ingress', 'coach_auth') THEN
    v_expected_iss := CASE v_claim_role
      WHEN 'coach_admin' THEN 'https://kms.vercel.com/4f54d39d-a664-4401-9440-cb3ccfb7e5c3'
      WHEN 'coach_app' THEN 'https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3'
      WHEN 'coach_ingress' THEN 'https://kms.vercel.com/c053a77e-5841-462f-bf1d-35c63d440b3e'
      WHEN 'coach_auth' THEN 'https://kms.vercel.com/bac3f85a-3bc9-4ade-8677-11dc0027b950'
    END;
    IF v_claim_role IS DISTINCT FROM v_set_role OR v_expected_iss IS NULL OR v_iss IS DISTINCT FROM v_expected_iss THEN
      v_reason := 'coach_role_issuer';
    ELSIF (v_claims ->> 'exp') IS NULL OR COALESCE(v_claims ->> 'iat', v_claims ->> 'nbf') IS NULL
        OR (v_claims ->> 'exp')::numeric - COALESCE(v_claims ->> 'iat', v_claims ->> 'nbf')::numeric > 300 THEN
      v_reason := 'coach_role_lifetime';
    END IF;
    IF v_reason IS NOT NULL THEN
      v_code := 'CD401';
      v_status := 401;
      v_message := 'coach role token not issued by its pinned issuer for at most 300 s';
    END IF;
  ELSIF v_set_role = 'authenticated'
      AND v_claims -> 'app_metadata' ->> 'account_type' = 'student' THEN
    v_reason := 'student';
    v_code := 'CD403';
    v_status := 403;
    v_message := 'Student accounts may not use the Data API';
  END IF;

  IF v_reason IS NULL THEN
    RETURN;
  END IF;

  RAISE SQLSTATE 'PGRST' USING
    MESSAGE = pg_catalog.json_build_object('code', v_code, 'message', v_message,
                                           'details', v_reason, 'hint', NULL)::text,
    DETAIL = pg_catalog.json_build_object('status', v_status,
                                          'headers', pg_catalog.json_build_object('X-CD-Guard', v_reason))::text;
END;
$function$;

COMMENT ON FUNCTION public.data_api_guard() IS
  'PostgREST pre-request hook. Denies service_role and student sessions (CD403) and mismatched or overlong workload identities (CD401).';

CREATE POLICY student_no_storage ON storage.objects
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (coalesce(auth.jwt() -> 'app_metadata' ->> 'account_type', '') <> 'student')
  WITH CHECK (coalesce(auth.jwt() -> 'app_metadata' ->> 'account_type', '') <> 'student');

ALTER POLICY coach_library_select ON public.coach_library_documents
  USING (EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.id = auth.uid()));

ALTER POLICY coach_library_read ON storage.objects
  USING (
    bucket_id = 'coach-library'
    AND EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.id = auth.uid())
  );

COMMIT;
