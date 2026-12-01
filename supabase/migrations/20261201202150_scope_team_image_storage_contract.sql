BEGIN;

-- Apply only after the additive runtime and its authenticated Storage workflows
-- have passed the release preview. The pointer guard and closed policies take
-- effect together.
CREATE TRIGGER guard_team_image_pointer
BEFORE INSERT OR UPDATE OF id, coach_id, image_url ON public.teams
FOR EACH ROW EXECUTE FUNCTION team_image_security.guard_team_image_pointer();

DROP POLICY IF EXISTS "Authenticated User Access jrj208_0" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated User Access jrj208_1" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated User Access jrj208_2" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated User Access jrj208_3" ON storage.objects;

-- A historical setup script used these equivalent bucket-wide labels.
DROP POLICY IF EXISTS "Allow authenticated access to team-images" ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated uploads to team-images" ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated updates to team-images" ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated deletes to team-images" ON storage.objects;

COMMIT;
