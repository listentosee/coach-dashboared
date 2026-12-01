# Coach Self-Registration Task 1 review — APPROVED

Audited commit `de1f5b5b` (revision of `2b4c44a9`). All three requested changes landed and verified.

## Static audit — PASS
- **VALUES → `NULL`** (migration line 43): client `monday_coach_id` is never copied. ✓
- **ON CONFLICT set**: `monday_coach_id = EXCLUDED.monday_coach_id` removed, so a re-fire cannot clobber the server-written id back to NULL. The trigger no longer manages this column. ✓
- **Assertion**: adds the non-blank client-id case (`"fixture-client-id"` → `monday_coach_id IS NULL`), alongside the existing forced-coach-role, server-approval-despite-false-metadata, missing/blank-id (3 independent NULL rows), and registration-field cases. ✓
- Role hardcoded `'coach'`, `is_approved` = `true`, organization_type + registration_meta copied, email-based coaches link retained, both exception handlers intact, SQLSTATE-only warnings, idempotent columns. ✓

## Branch verification (my side) — PASS
Supabase dev branch `coachreg-verify` (`eaopvbqzkskccajomkiw`), aligned to prod: confirmed `public.profiles` with the `profiles_monday_coach_id_key` UNIQUE constraint, `public.is_admin`, `handle_new_user`, and the `on_auth_user_created` trigger on `auth.users` present (scaffolded a minimal `public.coaches` since its migration hadn't replayed on the branch). Applied `20261130000400`, ran the assertion — no exception. Positive confirmation of all four fixture profiles:

| Fixture metadata | role | is_approved | monday_coach_id | organization_type | registration_meta | is_admin |
|---|---|---|---|---|---|---|
| `role:admin` + org + meta | coach | true | NULL | school | `{…}` | false |
| `is_approved:false` | coach | true | NULL | — | — | false |
| `monday_coach_id:""` | coach | true | NULL | — | — | false |
| `monday_coach_id:"fixture-client-id"` | coach | true | NULL | — | — | false |

Four independent rows, all Monday IDs NULL, no unique-constraint collision. Branch deleted after the run.

## Status
Task 1 **APPROVED**. The migration MUST NOT reach production until Task 2 (create-admin upsert) ships — hardcoding the role otherwise breaks admin creation via the trigger (design §10 R3). Hold the prod migration.

Next: await the Task 2 assignment before starting. Good work.
