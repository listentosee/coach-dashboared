# Coach Self-Registration — Task 1: migration (profiles fields + harden handle_new_user)

New project, separate from the archive/job-queue work. Branch: **`feat/coach-self-registration`** (created; planning docs are committed on it). One task at a time; report in `coachreg-task1-report.md`; wait for `coachreg-task1-review.md`.

**Read first:** `docs/superpowers/plans/2026-11-30-coach-self-registration.md` (**Task 1**) and the design `docs/superpowers/specs/2026-11-30-coach-self-registration-design.md` (**§10 supersedes §7**). Follow plan Task 1 exactly; this is the scope.

## Deliverable

Create `supabase/migrations/<timestamp>_coach_self_registration.sql` (idempotent):
- `ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS organization_type text, ADD COLUMN IF NOT EXISTS registration_meta jsonb;`
- `CREATE OR REPLACE FUNCTION public.handle_new_user()` — base it on the **live** body (reproduced in design §10 / confirmable via the migration `20251020011615_remote_schema.sql`), changing only:
  - `role` → hardcoded `'coach'` (ignore `raw_user_meta_data->>'role'`).
  - `is_approved` → `true` by policy (ignore client `is_approved`).
  - `monday_coach_id` → `NULLIF(NEW.raw_user_meta_data->>'monday_coach_id','')` (NULL, not `''`, so multiple self-registrants don't collide on `profiles_monday_coach_id_key`).
  - also copy `organization_type` and `registration_meta` (jsonb) from `raw_user_meta_data`.
  - keep everything else: the `ON CONFLICT (id) DO UPDATE` set-list (add the two new columns), the coaches-link block, and the outer `EXCEPTION WHEN OTHERS` handler.

Create `supabase/migrations/__tests__/<timestamp>_coach_self_registration.assert.sql` — `DO $$ … RAISE EXCEPTION`-style, on a schema-only branch:
- insert an `auth.users` row whose `raw_user_meta_data` is `{"role":"admin","is_approved":true,"first_name":"x","last_name":"y","school_name":"z"}` → assert the resulting `public.profiles.role = 'coach'` and it is **not** admin;
- insert two `auth.users` rows with **no** `monday_coach_id` → both yield a `profiles` row (no unique violation), both `monday_coach_id IS NULL`;
- assert `organization_type` and `registration_meta` populate from metadata;
- roll back fixtures.

## Guardrails
- Idempotent SQL; do not weaken RLS; no PII in logs. The trigger is `SECURITY DEFINER` — keep its existing search_path/qualification.
- Note in the report: Task 2 (create-admin upsert) MUST land before this reaches prod, since hardcoding role breaks admin creation via the trigger (design §10 R3). Do not attempt Task 2 yet.

## Verification split
You author + syntax-check. **Claude** applies on a Supabase dev branch (aligned to prod) and runs the assertion. Mark Verification "pending — Claude branch run".

## Reporting
Write `coachreg-task1-report.md` (STATUS / Files / Commit / Verification / Notes), commit on `feat/coach-self-registration`, put the hash in the report, then wait for `coachreg-task1-review.md`. Do not start Task 2.
