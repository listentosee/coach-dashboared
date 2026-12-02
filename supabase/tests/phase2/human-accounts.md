# Disposable coach accounts for the Phase 2 human probes

Use production Supabase project `ejoplrkrqvddiklwsfoj` only when the release owner has approved the human probe window. These three accounts belong exclusively to the A1-H ownership and A3 Storage checks.

## Supabase Dashboard and sign-in

1. Scott opens the selected project's **Authentication → Users → Add user → Create new user**. Create these three accounts using the per-user **Auto Confirm User** option. Fable recorded that Scott already created these accounts using owner-chosen addresses and that all three passed the marker check. Use those exact Auth users for this run. [Supabase Auth users](https://supabase.com/docs/guides/auth/users) · [Admin creation and per-user confirmation](https://supabase.com/docs/reference/javascript/auth-admin-createuser)
2. For a future run, Scott chooses distinct disposable addresses and retains distinct passwords privately. Reserved `example.com` addresses are an option. Use the creation form with password and auto-confirm. The invitation, reset, magic-link, SSO and self-registration flows are outside this fixture. If an address matches a pre-existing account beyond the recorded fixture, stop and report the collision as a boolean. [RFC 2606](https://www.rfc-editor.org/rfc/rfc2606.html#section-3)

3. Scott verifies the three Auth UUIDs against their Dashboard accounts. Record the role-to-UUID mapping privately in this order for the SQL and Production allowlist configuration.

   1. A1-H owner
   2. A1-H opposite
   3. A3 Storage subject

   Mark new fixture users before signing in. Match the owner and opposite UUIDs to `PHASE2_A1_HUMAN_OWNER_ID` and `PHASE2_A1_HUMAN_OPPOSITE_ID`, and the third to `PHASE2_A3_HUMAN_SUBJECT`. The release operator arms the deployed routes for the test window with Production-only `PHASE2_HUMAN_PROBES_ARMED=1`.
4. Scott signs in directly on the production coach app at plain `/auth/login` in a dedicated private browser session. Let its ordinary redirect complete. Hand over only the authenticated pane so Fable can navigate directly to the probe GET. For A1-H use `/api/internal/phase2/a1/human-ownership`. Use the A3 operator procedure for its corresponding route. Sign out or close the private session before switching users and verify the next session matches the assigned fixture. Probe navigation uses the verified session. Keep passwords, cookies, tokens and account UUIDs out of receipts and shared messages.

### What creation and first sign-in do

The Auth BEFORE INSERT trigger only sets the pending and forced-password flags for unconfirmed self-signups with registration metadata. Dashboard auto-confirm skips that branch. The AFTER INSERT trigger creates a matching `public.profiles` row with coach role, `is_approved=true`, no Monday ID and empty registration metadata for these inputs. It can attach an existing unlinked `public.coaches` row by email. Fable confirmed the two triggers in production. The tracked definitions contain no Monday, MetaCTF or SendGrid calls. [Pending trigger](../../migrations/20261201170100_coach_registration_auth_state.sql) · [Profile trigger function](../../migrations/20261201170000_coach_self_registration.sql)

Plain password sign-in sets the session and redirects to `/dashboard`. Without the pending and forced-password flags the coach does not reach the password-setup flow or registration finalizer. The registration finalizer is where the application can create Monday and MetaCTF records. The approved-coach dashboard mount checks Auth and profile, reads competitors, teams and unread counts, and subscribes to Realtime changes. The initial path has no app-level Monday verification, MetaCTF provisioning, welcome mail, or `public.activity_logs` write. Supabase Auth can retain platform sign-in audit events. In the dashboard, leave other controls untouched and navigate directly to the probe. [Login](../../../app/auth/login/page.tsx#L34) · [Middleware](../../../middleware.ts#L10) · [Registration API](../../../app/api/coaches/register/route.ts#L115) · [Dashboard page](../../../app/dashboard/page.tsx#L128) · [Dashboard layout](../../../app/dashboard/layout.tsx#L42) · [Auth Audit Logs](https://supabase.com/docs/guides/auth/audit-logs)

## Mark the three fixture users

Fable runs this in a single Supabase management SQL call on the selected production project. Replace the three angle-bracket placeholders with the owner-verified Auth UUIDs in the order above. Check each placeholder against the private role-to-UUID mapping before submitting. The SQL compares Auth and profile addresses internally for those UUIDs. Keep the mapping and input out of the repository and run receipt. This uses one boolean marker in `auth.users.raw_app_meta_data` and `public.profiles.registration_meta`. It preserves the profile's trigger-generated approval and the rest of both metadata objects. The managed profile timestamp can advance on a new mark. A repeated run with the exact same marks succeeds without updating those metadata fields or the timestamp.

```sql
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DO $mark$
DECLARE
  ids CONSTANT uuid[] := ARRAY[
    '<A1-H owner Auth UUID>'::uuid,
    '<A1-H opposite Auth UUID>'::uuid,
    '<A3 Storage Auth UUID>'::uuid
  ];
  marker CONSTANT jsonb := '{"phase2_probe_fixture":true}';
  expected_auth jsonb;
  expected_profiles jsonb;
  actual_auth jsonb;
  actual_profiles jsonb;
  legacy_link boolean;
BEGIN
  IF current_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'Use the project-bound management operator';
  END IF;
  IF (SELECT count(DISTINCT id) FROM unnest(ids) AS account(id)) <> 3
    OR '00000000-0000-0000-0000-000000000000'::uuid = ANY(ids)
    OR NOT pg_try_advisory_xact_lock(20261202, 25)
  THEN
    RAISE EXCEPTION 'Expected three distinct fixture IDs and an available operation lock';
  END IF;

  -- Allow the tracked profile timestamp trigger and field guard.
  IF EXISTS (
    SELECT FROM pg_trigger
    WHERE tgrelid IN ('auth.users'::regclass, 'public.profiles'::regclass)
      AND NOT tgisinternal AND tgenabled <> 'D' AND (tgtype & 16) <> 0
      AND NOT (tgrelid = 'public.profiles'::regclass AND (
        (tgname = 'update_profiles_updated_at'
          AND tgfoid = 'public.update_updated_at_column()'::regprocedure)
        OR (tgname = 'guard_profile_privileged_columns'
          AND tgfoid = 'public.guard_profile_privileged_columns()'::regprocedure)
      ))
  ) THEN
    RAISE EXCEPTION 'An unexpected Auth or profile update trigger needs operator review';
  END IF;

  PERFORM u.id
  FROM auth.users AS u JOIN public.profiles AS p ON p.id = u.id
  WHERE u.id = ANY(ids)
  ORDER BY u.id FOR UPDATE OF u, p;

  IF (
    SELECT count(*)
    FROM auth.users AS u
    JOIN public.profiles AS p ON p.id = u.id AND p.email = u.email
    WHERE u.id = ANY(ids) AND nullif(btrim(u.email), '') IS NOT NULL
      AND u.role = 'authenticated' AND u.email_confirmed_at IS NOT NULL
      AND p.role::text = 'coach' AND p.is_approved IS TRUE
      AND p.monday_coach_id IS NULL AND p.game_platform_user_id IS NULL
      AND p.game_platform_last_synced_at IS NULL
      AND u.raw_app_meta_data->>'provider' = 'email'
      AND coalesce(u.raw_app_meta_data->'providers', '["email"]'::jsonb) = '["email"]'::jsonb
      AND coalesce(u.raw_app_meta_data->>'role', 'coach') = 'coach'
      AND coalesce(u.raw_app_meta_data->'must_change_password', 'false'::jsonb) = 'false'::jsonb
      AND coalesce(u.raw_app_meta_data->'coach_registration_pending', 'false'::jsonb) = 'false'::jsonb
      AND jsonb_typeof(u.raw_app_meta_data) = 'object'
      AND coalesce(jsonb_typeof(p.registration_meta), 'object') = 'object'
      AND coalesce(u.raw_app_meta_data->'phase2_probe_fixture', 'true'::jsonb) = 'true'::jsonb
      AND coalesce(p.registration_meta->'phase2_probe_fixture', 'true'::jsonb) = 'true'::jsonb
  ) <> 3
    OR EXISTS (SELECT FROM public.game_platform_profiles WHERE coach_id = ANY(ids))
    OR EXISTS (SELECT FROM public.competitors WHERE coach_id = ANY(ids))
    OR EXISTS (SELECT FROM public.teams WHERE coach_id = ANY(ids))
  THEN
    RAISE EXCEPTION 'Fixture account, profile or existing ownership state failed validation';
  END IF;

  IF to_regclass('public.coaches') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT FROM public.coaches AS coach
      WHERE coach.auth_user_id = ANY($1) OR EXISTS (
        SELECT FROM auth.users AS u
        WHERE u.id = ANY($1) AND lower(u.email) = lower(coach.email)
      ))'
      INTO legacy_link USING ids;
    IF legacy_link THEN
      RAISE EXCEPTION 'An existing legacy coach link or email matched';
    END IF;
  END IF;

  SELECT jsonb_object_agg(id::text, raw_app_meta_data || marker)
    INTO expected_auth FROM auth.users WHERE id = ANY(ids);
  SELECT jsonb_object_agg(p.id::text,
    (to_jsonb(p) - 'updated_at') ||
    jsonb_build_object('registration_meta', coalesce(p.registration_meta, '{}'::jsonb) || marker))
    INTO expected_profiles FROM public.profiles AS p WHERE p.id = ANY(ids);

  UPDATE auth.users
    SET raw_app_meta_data = raw_app_meta_data || marker
    WHERE id = ANY(ids) AND NOT raw_app_meta_data @> marker;
  UPDATE public.profiles
    SET registration_meta = coalesce(registration_meta, '{}'::jsonb) || marker
    WHERE id = ANY(ids) AND NOT coalesce(registration_meta, '{}'::jsonb) @> marker;

  SELECT jsonb_object_agg(id::text, raw_app_meta_data)
    INTO actual_auth FROM auth.users WHERE id = ANY(ids);
  SELECT jsonb_object_agg(p.id::text, to_jsonb(p) - 'updated_at')
    INTO actual_profiles FROM public.profiles AS p WHERE p.id = ANY(ids);

  IF actual_auth IS DISTINCT FROM expected_auth
    OR actual_profiles IS DISTINCT FROM expected_profiles
  THEN
    RAISE EXCEPTION 'Marker or unchanged-field verification failed';
  END IF;
END;
$mark$;

COMMIT;
```

Use the receipt below immediately after marking. Expect `authUsers=3`, `profiles=3`, `authMarked=3`, `profilesMarked=3`, `matchedProfiles=3`, and zero in the app-data counts. The marker transaction rolls back on error. Retain only the aggregate receipt.

## Disposal and count-only receipt

1. Finish the A1-H and A3 probe checks, then close or sign out of the three browser sessions and disarm the human routes. Remove the three Production allowlist entries after the window. Confirm the routes are disarmed on the active deployment.
2. Run the A1-H and A3 cleanup procedures. Remove any A3 scratch bytes through the approved Storage surface before its management SQL cleanup. That script refuses to delete a nonempty bucket. The two human ownership fixtures and the A3 scratch bucket should then be absent. Use each probe's cleanup receipt to cover its fixture-specific records. [A1-H cleanup](a1/mcp/human-cleanup.sql) · [A3 cleanup](../production/phase2-a3/mcp/cleanup.sql)
3. Run the query below while the users still exist. Expect the same five account counts to stay at three and the remaining counts to be zero. Stop on app-data residue and reconcile it with the fixture cleanup owner before deleting the accounts. Some Auth or profile foreign keys set their reference to null on delete, so a post-deletion query alone would miss previously linked app activity or conversations.
4. In the selected Supabase Dashboard project, open **Authentication → Users**. For each of the three privately recorded UUIDs, verify the matching owner-chosen account and choose **Delete user** in the row actions. Confirm permanent deletion for these three fixture users. If Storage ownership blocks deletion, remove the fixture object via Storage and recheck before retrying. [Deleting users and Storage ownership](https://supabase.com/docs/guides/auth/managing-user-data#deleting-users)
5. Rerun the query with the same three UUIDs. All returned counts should be zero. Supabase Auth's managed audit trail retains lifecycle events under its configured retention. The app-log count below measures application activity associated with the fixtures. Record platform audit retention separately and allow any issued token to expire under normal Auth settings. Closing sessions and disarming the routes limit fixture access during that interval. [Auth audit retention](https://supabase.com/docs/guides/auth/audit-logs) · [Auth token lifetime after deletion](https://supabase.com/docs/guides/auth/managing-user-data#deleting-users)

Run the receipt through the project-bound management SQL tool. Use the same owner-verified Auth UUIDs and private role order for all three stages. The message Storage check also covers subject-namespaced files without ownership metadata. The A3 cleanup procedure verifies its separate, fixture-only bucket, including objects for which Storage ownership is unset.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '15s';

DO $receipt$
BEGIN
  IF current_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'Use the project-bound management operator';
  END IF;
END;
$receipt$;

WITH fixture(id) AS (VALUES
  ('<A1-H owner Auth UUID>'::uuid),
  ('<A1-H opposite Auth UUID>'::uuid),
  ('<A3 Storage Auth UUID>'::uuid)
),
competitor AS (SELECT id FROM public.competitors WHERE coach_id IN (SELECT id FROM fixture)),
team AS (SELECT id FROM public.teams WHERE coach_id IN (SELECT id FROM fixture)),
conversation AS (SELECT id FROM public.conversations WHERE created_by IN (SELECT id FROM fixture)),
message AS (
  SELECT id FROM public.messages
  WHERE sender_id IN (SELECT id FROM fixture) OR conversation_id IN (SELECT id FROM conversation)
),
attachment AS (
  SELECT object_key FROM public.message_attachment_objects
  WHERE uploader_id IN (SELECT id FROM fixture)
),
related_entity AS (
  SELECT id FROM fixture
  UNION SELECT id FROM competitor
  UNION SELECT id FROM team
  UNION SELECT id FROM conversation
  UNION SELECT id FROM message
)
SELECT
  (SELECT count(*) FROM auth.users WHERE id IN (SELECT id FROM fixture)) AS "authUsers",
  (SELECT count(*) FROM public.profiles WHERE id IN (SELECT id FROM fixture)) AS "profiles",
  (SELECT count(*) FROM auth.users WHERE id IN (SELECT id FROM fixture)
    AND raw_app_meta_data @> '{"phase2_probe_fixture":true}') AS "authMarked",
  (SELECT count(*) FROM public.profiles WHERE id IN (SELECT id FROM fixture)
    AND registration_meta @> '{"phase2_probe_fixture":true}') AS "profilesMarked",
  (SELECT count(*) FROM auth.users AS u
    JOIN public.profiles AS p ON p.id = u.id AND p.email = u.email
    WHERE u.id IN (SELECT id FROM fixture) AND nullif(btrim(u.email), '') IS NOT NULL) AS "matchedProfiles",
  (SELECT count(*) FROM competitor) AS "competitors",
  (SELECT count(*) FROM team) AS "teams",
  (SELECT count(*) FROM public.team_members
    WHERE team_id IN (SELECT id FROM team) OR competitor_id IN (SELECT id FROM competitor)) AS "teamMembers",
  (SELECT count(*) FROM public.agreements WHERE competitor_id IN (SELECT id FROM competitor)) AS "agreements",
  (SELECT count(*) FROM public.game_platform_profiles
    WHERE coach_id IN (SELECT id FROM fixture) OR competitor_id IN (SELECT id FROM competitor)) AS "providerBindings",
  (SELECT count(*) FROM conversation) AS "conversations",
  (SELECT count(*) FROM public.conversation_members WHERE user_id IN (SELECT id FROM fixture)
    OR conversation_id IN (SELECT id FROM conversation)) AS "conversationMembers",
  (SELECT count(*) FROM message) AS "messages",
  (SELECT count(*) FROM public.message_read_receipts WHERE user_id IN (SELECT id FROM fixture)
    OR message_id IN (SELECT id FROM message)) AS "messageReadReceipts",
  (SELECT count(*) FROM public.message_user_state WHERE user_id IN (SELECT id FROM fixture)
    OR message_id IN (SELECT id FROM message)) AS "messageUserStates",
  (SELECT count(*) FROM public.archived_messages
    WHERE user_id IN (SELECT id FROM fixture)) AS "archivedMessages",
  (SELECT count(*) FROM attachment) AS "messageAttachments",
  (SELECT count(*) FROM public.message_attachment_conversations
    WHERE object_key IN (SELECT object_key FROM attachment)
    OR conversation_id IN (SELECT id FROM conversation)) AS "messageAttachmentLinks",
  (SELECT count(*) FROM storage.objects AS object
    WHERE to_jsonb(object)->>'owner_id' IN (SELECT id::text FROM fixture)
      OR to_jsonb(object)->>'owner' IN (SELECT id::text FROM fixture)
      OR (object.bucket_id = 'messages' AND (
        split_part(object.name, '/', 1) IN (SELECT id::text FROM fixture)
        OR object.name IN (SELECT object_key FROM attachment)
      ))
      OR (object.bucket_id = 'team-images' AND (
        (split_part(object.name, '/', 1) = '_team_uploads' AND
          split_part(object.name, '/', 2) IN (SELECT id::text FROM fixture))
        OR split_part(object.name, '/', 1) IN (SELECT id::text FROM team)
      ))
      OR object.bucket_id = 'phase2-a3-scratch') AS "storageObjects",
  (SELECT count(*) FROM storage.buckets WHERE id = 'phase2-a3-scratch') AS "scratchBuckets",
  (SELECT count(*) FROM public.activity_logs WHERE user_id IN (SELECT id FROM fixture)
    OR entity_id IN (SELECT id FROM related_entity)) AS "applicationActivityLogs";

COMMIT;
```

Keep the deployment commit, test date, project match, marker-success and cleanup booleans, and aggregate row counts. The receipts exclude names, addresses, UUIDs, cookie and token values, Storage object keys, and log payloads.
