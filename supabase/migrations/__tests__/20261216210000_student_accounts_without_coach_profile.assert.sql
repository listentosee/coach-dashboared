-- Supabase Auth's admin createUser inserts the user first and writes app_metadata
-- in a later UPDATE of the same transaction. These fixtures follow that order.
BEGIN;

INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('a1000000-0000-4000-8000-000000000001', 'cg-ab2cd3@cyber-guild.org', NULL,
    '{"provider":"email","providers":["email"]}', '{}'),
  ('a1000000-0000-4000-8000-000000000002', 'fixture-coach@example.invalid', NULL,
    '{"provider":"email","providers":["email"]}', '{}'),
  ('a1000000-0000-4000-8000-000000000003', 'staff@cyber-guild.org', NULL,
    '{"provider":"email","providers":["email"]}', '{}'),
  ('a1000000-0000-4000-8000-000000000004', 'cg-ab2cd4@cyber-guild.org.example.invalid', NULL,
    '{"provider":"email","providers":["email"]}', '{}');
UPDATE auth.users
SET raw_app_meta_data = raw_app_meta_data || '{"account_type":"student"}', email_confirmed_at = now()
WHERE id = 'a1000000-0000-4000-8000-000000000001';

DO $test$
BEGIN
  IF EXISTS (SELECT FROM public.profiles WHERE id = 'a1000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'Student account creation left a coach profile';
  END IF;
  IF (SELECT count(*) FROM public.profiles WHERE role = 'coach' AND id IN (
    'a1000000-0000-4000-8000-000000000002',
    'a1000000-0000-4000-8000-000000000003',
    'a1000000-0000-4000-8000-000000000004')) <> 3 THEN
    RAISE EXCEPTION 'An ordinary account lost its coach profile';
  END IF;
  IF EXISTS (
    SELECT FROM public.profiles p JOIN auth.users u ON u.id = p.id
    WHERE u.raw_app_meta_data->>'account_type' = 'student'
  ) THEN
    RAISE EXCEPTION 'A student account still has a coach profile';
  END IF;
END;
$test$;

ROLLBACK;
