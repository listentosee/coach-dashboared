# Task 1 — `student_archive` schema, snapshot registry, mirror tables

**Read first:** `docs/superpowers/plans/2026-11-30-student-data-archive.md` (full plan),
`docs/superpowers/specs/2026-11-30-student-data-archive-design.md` (design §7.1–7.3),
`data/schema-sync-live-20261130.md` (authoritative live columns/FKs). Follow the plan's
**Task 1** exactly. This assignment is the scope; the plan is the detail.

**Branch:** commit on `feat/student-data-archive` (already created).

## Deliverable

- Create `supabase/migrations/20261130000000_student_archive_schema.sql` — idempotent DDL:
  - `CREATE SCHEMA IF NOT EXISTS student_archive;`
  - `REVOKE ALL ON SCHEMA student_archive FROM anon, authenticated;`
    `GRANT USAGE ON SCHEMA student_archive TO service_role;`
  - `student_archive.snapshots(snapshot_id uuid pk default gen_random_uuid(), season_label text unique not null, status text not null default 'in_progress' check (status in ('in_progress','complete')), archived_at timestamptz not null default now(), archived_by uuid, counts jsonb, notes text)`
  - 11 mirror tables `student_archive.<name>` for: `competitors, agreements, teams, team_members, game_platform_profiles, game_platform_stats, game_platform_challenge_solves, game_platform_flash_ctf_events, competitor_certificates, survey_results, competitor_announcement_recipients`. Each = **all source columns at their live types** (copy exact names/types from the live schema — see below) **plus** `snapshot_id uuid not null references student_archive.snapshots(snapshot_id)`, `season_label text not null`, `archived_at timestamptz not null default now()`. PK = `(snapshot_id, <source primary key column(s)>)`.
  - Denormalized columns: `student_archive.competitors.coach_name text`, `student_archive.competitors.coach_email text`, `student_archive.team_members.team_name text`.
  - No FKs into `public` — only the FK to `student_archive.snapshots`.
  - `REVOKE ALL ON ALL TABLES IN SCHEMA student_archive FROM anon, authenticated;`
    `GRANT ALL ON ALL TABLES IN SCHEMA student_archive TO service_role;` + matching `ALTER DEFAULT PRIVILEGES`.
- Create `supabase/migrations/__tests__/20261130000000_archive_schema.assert.sql` — assertions:
  schema exists; all 12 tables exist; `has_schema_privilege('anon','student_archive','USAGE')` false (same for `authenticated`); `has_table_privilege('authenticated','student_archive.competitors','SELECT')` false; `student_archive.snapshots.season_label` has a unique constraint. Write assertions as `DO $$ BEGIN IF NOT (...) THEN RAISE EXCEPTION '...'; END IF; END $$;` blocks so a failure aborts loudly.

## Source-of-truth for columns

Do **not** copy columns from the stale `data/db_schema_20260208.sql`. Use the live column
names/types. If you cannot introspect live, derive columns from the migration that created
each table under `supabase/migrations/` and **flag in your report any table whose exact
column set you are unsure of** — Claude will confirm against live before applying.

## Acceptance

- Migration is idempotent (safe to run twice).
- No `public` FKs on archive tables; grants/revokes as specified.
- Assertion script present and self-aborting on failure.

## Reporting

Write `docs/superpowers/codex/task1-report.md` in the format in `PROTOCOL.md`. SQL
verification (apply to a Supabase dev branch + run the assertion) is **Claude's** step —
mark Verification "pending — Claude branch run" unless you have branch access. Commit, put
the hash in the report, then wait for `task2-assignment.md`. Do not start Task 2.
