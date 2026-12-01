# Task 3 — Admin reporting RPCs over `student_archive`

**Read first:** plan **Task 3** and design §7.6. Tasks 1–2 are approved and verified on the branch.

**Branch:** commit on `feat/student-data-archive`.

## Deliverable

Create `supabase/migrations/20261130000200_archive_reporting_rpcs.sql` — all functions in
`public`, `SECURITY DEFINER`, `SET search_path = public, student_archive`, each beginning
with the admin gate `IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'not authorized'; END IF;`,
`REVOKE ALL ON FUNCTION … FROM public, anon;` `GRANT EXECUTE … TO authenticated;` (gated
internally, matching the repo's RPC pattern):

- `public.list_archived_seasons() returns table(snapshot_id uuid, season_label text, archived_at timestamptz, status text, competitor_count integer)` — one row per snapshot, `competitor_count` from `student_archive.competitors`.
- `public.get_archived_season_summary(p_snapshot_id uuid) returns jsonb` — per-table archived row counts for that snapshot plus simple rollups (e.g. competitors by `division`, by `program_track`). Use SQL aggregation.
- `public.search_archived_students(p_snapshot_id uuid, p_q text) returns table(competitor_id uuid, first_name text, last_name text, coach_name text, team_name text)` — case-insensitive match of `p_q` against first/last name or `coach_name`; `team_name` via `student_archive.team_members`. Guard against NULL/empty `p_q` (return all for that snapshot, reasonable LIMIT).

## Assertion script

`supabase/migrations/__tests__/20261130000200_archive_reporting.assert.sql`, `DO`-block
assertions on a seeded branch:
- as **admin**: `list_archived_seasons()` returns the seeded snapshot with correct `competitor_count`; `get_archived_season_summary()` totals match the snapshot; `search_archived_students()` finds a known student and filters correctly.
- as **non-admin**: each RPC raises `not authorized`.

**Auth-context note:** `is_admin(auth.uid())` reads the caller. In a raw SQL test `auth.uid()`
is NULL. To exercise both paths, set the JWT claim within a transaction, e.g.
`SET LOCAL request.jwt.claims = json_build_object('sub', <uuid>, 'role','authenticated')::text;`
and seed a matching `profiles` row with `role='admin'` for the admin case (and a non-admin
uuid for the deny case). Confirm against how `public.is_admin` actually resolves admin — read
its definition first; do not assume.

## Verification split

You author + syntax-check. **Claude** runs it on the dev branch (which already has Tasks 1–2
applied and a completed snapshot from Task 2's run). Mark Verification "pending — Claude branch run".

## Reporting

Write `task3-report.md` (PROTOCOL format), commit, hash in the report, then wait for
`task4-assignment.md`. Do not start Task 4.
