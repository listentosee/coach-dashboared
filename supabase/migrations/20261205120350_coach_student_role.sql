BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE ROLE coach_student NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT coach_student TO authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA public TO coach_student;

GRANT SELECT (id, first_name, game_handle, coach_id, auth_user_id, status)
  ON TABLE public.competitors TO coach_student;
GRANT SELECT (id, subject, body_markdown)
  ON TABLE public.competitor_announcement_campaigns TO coach_student;
GRANT INSERT ON TABLE public.activity_logs TO coach_student;

CREATE POLICY central_student_select_competitors
  ON public.competitors FOR SELECT TO coach_student USING (true);
CREATE POLICY central_student_select_competitor_announcement_campaigns
  ON public.competitor_announcement_campaigns FOR SELECT TO coach_student USING (true);
CREATE POLICY central_student_insert_activity_logs
  ON public.activity_logs FOR INSERT TO coach_student WITH CHECK (true);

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
  ELSIF v_claim_role IN ('coach_admin', 'coach_app', 'coach_ingress', 'coach_auth', 'coach_student') OR v_set_role IN ('coach_admin', 'coach_app', 'coach_ingress', 'coach_auth', 'coach_student') THEN
    v_expected_iss := CASE v_claim_role
      WHEN 'coach_admin' THEN 'https://kms.vercel.com/4f54d39d-a664-4401-9440-cb3ccfb7e5c3'
      WHEN 'coach_app' THEN 'https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3'
      WHEN 'coach_ingress' THEN 'https://kms.vercel.com/c053a77e-5841-462f-bf1d-35c63d440b3e'
      WHEN 'coach_auth' THEN 'https://kms.vercel.com/bac3f85a-3bc9-4ade-8677-11dc0027b950'
      WHEN 'coach_student' THEN 'https://kms.vercel.com/532cfaa1-5339-435d-ae9d-fa906cc01abb'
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

CREATE OR REPLACE FUNCTION public.get_coach_secret(p_name text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allowed CONSTANT text[] := ARRAY['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth', 'coach_student'];
  v_claim_role text;
  v_secret text;
  effective_role text := pg_catalog.current_setting('role', true);
  claims jsonb;
  trusted_issuer text;
  trusted_subject text;
  starts jsonb;
  ends jsonb;
  not_before jsonb;
  start_time numeric;
  end_time numeric;
  not_before_time numeric;
  now_seconds numeric := EXTRACT(epoch FROM pg_catalog.clock_timestamp());
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator' OR NOT COALESCE(effective_role = ANY(allowed), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  SELECT identity.issuer, identity.subject INTO trusted_issuer, trusted_subject
  FROM (VALUES
      ('coach_admin', 'https://kms.vercel.com/4f54d39d-a664-4401-9440-cb3ccfb7e5c3', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
      ('coach_app', 'https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
      ('coach_ingress', 'https://kms.vercel.com/c053a77e-5841-462f-bf1d-35c63d440b3e', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234'),
      ('coach_auth', 'https://kms.vercel.com/bac3f85a-3bc9-4ade-8677-11dc0027b950', 'c30e9d00-14c6-4abc-bea4-f88360fa96e0'),
      ('coach_student', 'https://kms.vercel.com/532cfaa1-5339-435d-ae9d-fa906cc01abb', '121b82f4-19d9-4aff-86cc-f0376f1da679')
  ) AS identity(role, issuer, subject)
  WHERE identity.role = effective_role;

  BEGIN
    claims := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END;
  starts := COALESCE(claims -> 'iat', claims -> 'nbf');
  ends := claims -> 'exp';
  not_before := claims -> 'nbf';

  IF trusted_issuer IS NULL OR pg_catalog.jsonb_typeof(claims) IS DISTINCT FROM 'object'
    OR claims ->> 'role' IS DISTINCT FROM effective_role
    OR claims ->> 'iss' IS DISTINCT FROM trusted_issuer
    OR claims ->> 'sub' IS DISTINCT FROM trusted_subject
    OR claims -> 'aud' IS DISTINCT FROM pg_catalog.to_jsonb('authenticated'::text)
    OR pg_catalog.jsonb_typeof(starts) IS DISTINCT FROM 'number'
    OR pg_catalog.jsonb_typeof(ends) IS DISTINCT FROM 'number'
    OR (not_before IS NOT NULL AND pg_catalog.jsonb_typeof(not_before) IS DISTINCT FROM 'number')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  start_time := starts::numeric;
  end_time := ends::numeric;
  not_before_time := not_before::numeric;
  IF start_time <= 0 OR start_time <> pg_catalog.trunc(start_time) OR start_time > now_seconds
    OR end_time <> pg_catalog.trunc(end_time) OR end_time <= now_seconds OR end_time - start_time > 300
    OR (not_before_time IS NOT NULL AND (
      not_before_time <= 0 OR not_before_time <> pg_catalog.trunc(not_before_time)
      OR not_before_time > now_seconds
    ))
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  v_claim_role := claims ->> 'role';
  IF NOT EXISTS (
    SELECT 1 FROM public.coach_secret_allowlist AS a
    WHERE a.db_role = v_claim_role AND a.secret_name = p_name
  ) THEN
    RAISE EXCEPTION 'get_coach_secret: % may not read this secret', v_claim_role
      USING ERRCODE = '42501';
  END IF;

  SELECT s.decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets AS s
  WHERE s.name = p_name
  LIMIT 1;

  RETURN v_secret;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.data_api_guard() TO coach_student;

COMMIT;
