\set ON_ERROR_STOP on
-- Run only on an isolated replay. Read-only.
DO $test$
BEGIN
  IF EXISTS (
    SELECT FROM pg_attribute
    WHERE attrelid = 'public.competitors'::regclass AND attnum > 0 AND NOT attisdropped
      AND has_column_privilege('coach_student', attrelid, attnum, 'SELECT')
          IS DISTINCT FROM (attname IN ('id', 'first_name', 'game_handle', 'coach_id', 'auth_user_id', 'status', 'is_active'))
  ) THEN
    RAISE EXCEPTION 'coach_student competitor SELECT columns differ';
  END IF;

  IF has_table_privilege('coach_student', 'public.competitors', 'SELECT')
    OR has_any_column_privilege('coach_student', 'public.competitors', 'INSERT')
    OR has_any_column_privilege('coach_student', 'public.competitors', 'UPDATE')
    OR has_table_privilege('coach_student', 'public.competitors', 'DELETE') THEN
    RAISE EXCEPTION 'coach_student holds more than column SELECT on competitors';
  END IF;
END
$test$;
