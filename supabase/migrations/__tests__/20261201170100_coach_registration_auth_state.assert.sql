-- Use only synthetic identities. The fixtures are rolled back.
BEGIN;

DO $$
DECLARE
  v_registrant uuid := gen_random_uuid();
  v_existing uuid := gen_random_uuid();
  v_other_provider uuid := gen_random_uuid();
  v_email_app_metadata constant jsonb := '{"provider":"email","providers":["email"]}';
  v_registration_data constant jsonb := '{"organization_type":"Other","registration_meta":{"experience":["Cyber Coach"]}}';
BEGIN
  INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES (v_registrant, v_registrant::text || '@coach-registration.invalid', v_email_app_metadata, v_registration_data);

  IF NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id = v_registrant
      AND raw_app_meta_data @> '{"provider":"email","providers":["email"],"coach_registration_pending":true,"must_change_password":true}'
  ) THEN
    RAISE EXCEPTION 'New coach registration must be marked pending and require a password';
  END IF;

  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_existing, v_existing::text || '@coach-registration.invalid', v_email_app_metadata);
  UPDATE auth.users SET raw_user_meta_data = v_registration_data ||
    '{"coach_registration_pending":true,"must_change_password":true}'::jsonb WHERE id = v_existing;

  IF EXISTS (
    SELECT 1 FROM auth.users WHERE id = v_existing AND raw_app_meta_data <> v_email_app_metadata
  ) THEN
    RAISE EXCEPTION 'Updating existing user metadata must leave trusted signup flags untouched';
  END IF;

  INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES (v_other_provider, v_other_provider::text || '@coach-registration.invalid', '{"provider":"google"}', v_registration_data);

  IF EXISTS (
    SELECT 1 FROM auth.users WHERE id = v_other_provider
      AND (raw_app_meta_data ? 'coach_registration_pending' OR raw_app_meta_data ? 'must_change_password')
  ) THEN
    RAISE EXCEPTION 'Non-email account creation must leave trusted signup flags untouched';
  END IF;
END
$$;

ROLLBACK;
