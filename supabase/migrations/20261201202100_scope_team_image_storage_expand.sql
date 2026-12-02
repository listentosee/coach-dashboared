BEGIN;

INSERT INTO storage.buckets (id, name, public)
VALUES ('team-images', 'team-images', false)
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE SCHEMA IF NOT EXISTS team_image_security;
REVOKE ALL ON SCHEMA team_image_security FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA team_image_security TO authenticated;

-- The name supplies a lookup key. An existing team or candidate row supplies
-- authorization, and managed Storage ownership proves the uploader on writes.
CREATE FUNCTION team_image_security.can_access_object(object_name text, object_owner text, operation text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uuid_pattern constant text := '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  parts text[] := pg_catalog.string_to_array(object_name, '/');
  actor uuid := auth.uid();
  admin boolean;
  target_team uuid;
  owner_coach uuid;
  object_is_upload boolean;
  owner_is_admin boolean := false;
BEGIN
  IF actor IS NULL THEN RETURN false; END IF;
  admin := public.is_admin_user();

  IF pg_catalog.cardinality(parts) = 2 AND parts[1] = '_candidates'
     AND parts[2] ~ ('^' || uuid_pattern || '\.(png|jpg)$') THEN
    RETURN admin AND EXISTS (
      SELECT FROM public.team_image_candidates c
      WHERE c.id = pg_catalog.split_part(parts[2], '.', 1)::uuid
    ) AND (operation <> 'insert' OR object_owner = actor::text);
  END IF;

  IF pg_catalog.cardinality(parts) = 4 AND parts[1] = '_team_uploads'
     AND parts[2] ~ ('^' || uuid_pattern || '$')
     AND parts[3] ~ ('^' || uuid_pattern || '$')
     AND parts[4] ~ ('^' || uuid_pattern || '\.(png|jpg|gif|webp|avif|bmp)$') THEN
    owner_coach := parts[2]::uuid;
    target_team := parts[3]::uuid;
    object_is_upload := true;
  ELSIF pg_catalog.cardinality(parts) = 3 AND parts[1] = '_team_published'
     AND parts[2] ~ ('^' || uuid_pattern || '$')
     AND parts[3] ~ ('^' || uuid_pattern || '\.(png|jpg)$') THEN
    owner_coach := parts[2]::uuid;
    target_team := pg_catalog.split_part(parts[3], '.', 1)::uuid;
    object_is_upload := false;
  ELSE
    RETURN false;
  END IF;

  IF (NOT admin AND actor <> owner_coach) OR NOT EXISTS (
    SELECT FROM public.teams t WHERE t.id = target_team AND t.coach_id = owner_coach
  ) THEN
    RETURN false;
  END IF;

  IF operation = 'insert' THEN
    RETURN object_owner = actor::text AND (admin OR object_is_upload);
  END IF;

  IF object_owner ~ ('^' || uuid_pattern || '$') THEN
    SELECT EXISTS (
      SELECT FROM public.profiles p WHERE p.id = object_owner::uuid AND p.role = 'admin'
    ) INTO owner_is_admin;
  END IF;

  IF operation = 'select' THEN
    RETURN coalesce(object_owner = owner_coach::text, false) OR owner_is_admin;
  END IF;
  IF operation = 'update' THEN
    RETURN admin AND NOT object_is_upload AND owner_is_admin;
  END IF;
  IF operation = 'delete' THEN
    RETURN (coalesce(object_owner = owner_coach::text, false) OR owner_is_admin)
      AND NOT EXISTS (SELECT FROM public.teams t WHERE t.image_url = object_name);
  END IF;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION team_image_security.can_access_object(text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION team_image_security.can_access_object(text,text,text) TO authenticated;

CREATE POLICY team_images_select_owned_team ON storage.objects FOR SELECT TO authenticated
USING (bucket_id = 'team-images' AND team_image_security.can_access_object(name, owner_id, 'select'));

CREATE POLICY team_images_insert_owned_team ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'team-images' AND team_image_security.can_access_object(name, owner_id, 'insert'));

CREATE POLICY team_images_update_admin ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id = 'team-images' AND team_image_security.can_access_object(name, owner_id, 'update'))
WITH CHECK (bucket_id = 'team-images' AND team_image_security.can_access_object(name, owner_id, 'update'));

CREATE POLICY team_images_delete_owned_team ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'team-images' AND team_image_security.can_access_object(name, owner_id, 'delete'));

-- The contract release activates this guard after the new app is verified.
CREATE FUNCTION team_image_security.guard_team_image_pointer()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uuid_pattern constant text := '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  actor uuid := auth.uid();
  upload_prefix text := pg_catalog.format('_team_uploads/%s/%s/', NEW.coach_id, NEW.id);
  published_prefix text := pg_catalog.format('_team_published/%s/%s', NEW.coach_id, NEW.id);
  admin boolean;
BEGIN
  IF NEW.image_url IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.image_url IS NOT DISTINCT FROM OLD.image_url
    AND NEW.id IS NOT DISTINCT FROM OLD.id AND NEW.coach_id IS NOT DISTINCT FROM OLD.coach_id THEN
    RETURN NEW;
  END IF;

  admin := public.is_admin_user();
  IF actor IS NOT NULL AND (actor = NEW.coach_id OR admin) THEN
    IF pg_catalog.starts_with(NEW.image_url, upload_prefix)
      AND pg_catalog.substr(NEW.image_url, pg_catalog.length(upload_prefix) + 1)
        ~ ('^' || uuid_pattern || '\.(png|jpg|gif|webp|avif|bmp)$') AND EXISTS (
        SELECT FROM storage.objects o
        WHERE o.bucket_id = 'team-images' AND o.name = NEW.image_url AND o.owner_id = actor::text
      ) THEN
      RETURN NEW;
    END IF;
    IF admin AND NEW.image_url IN (published_prefix || '.png', published_prefix || '.jpg')
      AND EXISTS (
        SELECT FROM storage.objects o JOIN public.profiles p ON p.id::text = o.owner_id AND p.role = 'admin'
        WHERE o.bucket_id = 'team-images' AND o.name = NEW.image_url
      ) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Team image must reference an authorized object for the same team' USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION team_image_security.guard_team_image_pointer() FROM PUBLIC, anon, authenticated;

COMMIT;
