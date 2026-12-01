# Student Data Archive — Design

**Date:** 2026-11-30
**Author:** Scott Young (with Claude)
**Status:** v2 (revised after builder-check) — pending approval

---

## 1. Intent & Why

Each program year the roster turns over. Coaches need to start the new season with
empty student rosters, but the platform handles **FERPA-regulated student PII** and
must **retain every prior-year student record** (identity, demographics, signed
release/media documents, team assignments, and full game-platform history) for
compliance and occasional reporting.

The goal is an **end-of-season sweep**: lift the entire current student population and
everything hanging off it into a separate, immutable `student_archive` schema that stays
queryable for reporting, then clear that data out of the live `public` schema so the
app resets for the new year. **Coaches, admins, their messaging, and their library are
left completely untouched.**

Each archived year is a **frozen, read-only snapshot**. There is no requirement to
query *across* years or to track a returning student's identity between years — a
student who returns next year is simply a new `competitors` row.

## 2. Goals

- Move **all** student-owned data out of `public` into `student_archive`, in one atomic,
  verifiable operation per season.
- Preserve full referential meaning *within* a snapshot (student → agreements → team →
  game-platform history), including the history tables that are only **soft-linked** by
  `synced_user_id` today.
- Retain the signed release/media **PDFs in Supabase Storage** (the actual FERPA
  documents), with their paths intact in the student_archive.
- Keep archived PII **out of the public API surface** — reportable only through
  admin-gated access, never exposed to coaches or PostgREST.
- Leave `public` clean afterward: no orphaned student rows, including the soft-linked
  history tables that no foreign-key cascade would remove.
- Be **idempotent and safe**: a season cannot be double-archived; a failure mid-sweep
  rolls everything back; a dry-run previews exactly what will move.

## 3. Non-Goals

- Cross-year / longitudinal querying, returning-student identity resolution, or
  demographic trending *across* seasons. (Each snapshot is standalone.)
- Archiving or altering **coach/admin** data: `profiles`, `coach_library_documents`,
  `teams` ownership model, messaging (`conversations`, `messages`, `message_*`,
  `pinned_items`), `activity_logs`, alerts, `job_queue`, `system_config`, reference
  tables.
- Off-database cold storage / external export as the *primary* store. (An optional
  per-season export artifact is noted in §9 as a complementary retention measure, not
  the queryable student_archive.)
- Automatic/scheduled triggering. v1 is an explicit admin-initiated action.
- Changing the live app's coach-facing roster UX beyond it being empty after a reset.

## 4. Anti-Goals (failure even if it "works")

- Any path where archived student PII becomes reachable by a coach, by `anon`, or
  through the REST API.
- A partial sweep that deletes from `public` before the archive copy is verified, or
  that leaves soft-linked `challenge_solves` / `flash_ctf_events` / `sync_state` rows
  orphaned in `public`.
- Deleting the signed-agreement **Storage objects** (irreversible loss of FERPA
  documents).
- A snapshot that silently loses its meaning later because it pointed at live coach
  rows that changed (addressed by denormalizing coach/team labels at capture time).

## 5. Constraints

- **Stack:** Supabase Postgres, RLS + `SECURITY DEFINER` RPCs. Migrations are written
  as idempotent SQL and **applied manually in the Supabase SQL editor** (no CLI), kept
  in `supabase/migrations/` for the historical record.
- **No year anchor exists today.** `competitors` has `created_at`, `is_active`,
  `status`, `division` — no `school_year`/`cohort`. The full-sweep model avoids needing
  one: the season label is supplied at sweep time and stamped onto every archived row.
- **Soft-linked history.** `game_platform_challenge_solves`,
  `game_platform_flash_ctf_events`, and `game_platform_sync_state` link to a student
  only through `synced_user_id` (text), bridged by `game_platform_profiles`. No FK, so
  no cascade touches them — the sweep must resolve and handle them explicitly.
- **Cascade reality in `public`:** deleting a `competitors` row cascades to
  `agreements`, `team_members`, `game_platform_profiles` (→ `game_platform_sync_events`
  by `profile_id`), and `game_platform_stats`. Deleting a `teams` row cascades to
  `game_platform_teams` and `team_members`.
- **Row caps:** PostgREST `.select()` is capped (~1000 rows); reporting over the
  archive must use SQL aggregation / RPCs, not client-side summation.
- **Competitors are not auth users** (no `auth.users` row; they use
  `profile_update_token`). Messaging is therefore coach/admin-only and out of scope.

## 6. Approaches Considered

- **A — Relational mirror schema (CHOSEN).** An `student_archive` schema with mirror tables,
  one row per original row, each stamped with `snapshot_id` + `season_label`. Reporting
  stays plain SQL and reuses the app's existing RPC/view/dashboard patterns and SQL
  aggregation (sidestepping the row cap). Chosen because "frozen **but reportable**"
  matches how this app already reports.
- **B — JSONB document snapshots.** One denormalized `jsonb` blob per student. Fewest
  tables and immutable by construction, but cross-student reporting *within* a year
  (demographic counts, participation totals) means querying JSONB, which fights the
  app's SQL-aggregation reporting. Rejected on reporting ergonomics.
- **C — In-place "soft archive"** (season column + `is_active`/RLS hiding, no separate
  schema). Rejected: directly contradicts the stated requirement to *remove* student
  data from the main schema into a separate archive schema.

**Teams decision:** rebuild-fresh. Teams are coach-owned roster containers; on reset
the team definition + its membership are archived, then the `teams` rows (and their
`game_platform_teams` / `team_members`) are cleared so coaches build new teams next
season.

## Prior Art and Sanctioned Primitives

_Prior Art & Sanctioned Primitives._

Capabilities audited: what the design needs, each checked against existing primitives
before inventing anything — (a) a data store that is **not** reachable through the
Supabase Data API; (b) admin-only read access to that store; (c) atomic move of rows
from one schema to another; (d) time-based data separation / retention.

Leveraged components: Supabase (PostgREST Data API, grants + RLS, custom schemas),
Postgres (transactions, `INSERT … SELECT`, data-modifying CTEs, declarative
partitioning / `pg_partman`), Supabase Storage.

Current official docs and sanctioned primitives (verified 2026-11-30 via Supabase docs
search, not memory):

- **Using Custom Schemas** (`/docs/guides/api/using-custom-schemas`) + **Securing your
  API** (`/docs/guides/api/securing-your-api`): a schema is only reachable through the
  Data API if it is in the project's **Exposed schemas** list *and* roles hold grants
  on its objects. The docs explicitly endorse keeping "internal tables and helper
  functions in schemas that are not exposed." → **This is the sanctioned way to hide
  `student_archive` from the API.** We do not invent an access-control mechanism; we (1) leave
  `student_archive` off the exposed list and (2) `REVOKE` from `anon`/`authenticated`,
  granting only `service_role` — the two layers the docs describe.
- **`SECURITY DEFINER` function in an exposed schema** reading an unexposed schema is
  the documented pattern for controlled access to internal data. Admin gating uses the
  repo's existing `public.is_admin(auth.uid())` helper.
- **Atomic cross-schema move:** plain Postgres — a single function body runs in one
  transaction; `INSERT INTO student_archive.x SELECT … FROM public.x` then explicit `DELETE`,
  with count verification before the delete. No external tool needed or warranted.
- **Partitioning tables** (`/docs/guides/database/partitions`) and **`pg_partman`**
  (`/docs/guides/database/migrating-to-pg-partman`): the sanctioned primitive for
  time-based retention. **Evaluated and rejected** — partitioning keeps data in the
  same (exposed) table and schema; the requirement is *removal from the main schema
  into a separate, hidden schema*. Partitioning solves a different problem (query
  performance on huge time-series), not API hiding + schema separation.

Repository precedent: `SECURITY DEFINER` RPCs are the dominant data-access pattern here
(169 occurrences in `supabase/migrations/`); `public.is_admin(auth.uid())` is the
established admin gate (e.g. `20251020093000_add_coach_library_bucket.sql`); migrations
are idempotent SQL applied by hand in the SQL editor. `archived_messages` sets naming
precedent for "archive," though as a `public` table. No custom schema exists yet —
`student_archive` is the project's first; it follows the official custom-schemas guide rather
than an in-repo pattern.

Custom mechanisms approved: None beyond composing the above. The sweep function
`public.run_season_archive` is orchestration of sanctioned primitives (transaction +
`INSERT…SELECT` + verified `DELETE`, resolving the `synced_user_id` soft-link). The
only reason it isn't a library call is that no component offers *cross-schema
snapshot-with-denormalization + clear-source* as a primitive — `pg_partman` does
retention but not this. No bespoke access-control, serialization, or identity mechanism
is introduced.

## 7. The Design (decided)

### 7.1 `student_archive` schema, kept off the API

- New Postgres schema `student_archive`, **not** added to Supabase's exposed schemas → never
  served by PostgREST.
- `REVOKE ALL` from `anon`/`authenticated`; `GRANT` only to `service_role`. Defense in
  depth even though it isn't API-exposed.
- All reporting goes through **admin-gated `SECURITY DEFINER` functions in `public`**
  that read `student_archive` and enforce `profiles.role = 'admin'`.

### 7.2 Snapshot registry

`student_archive.snapshots`:
`snapshot_id uuid pk`, `season_label text unique not null`, `archived_at timestamptz`,
`archived_by uuid`, `status text` (`in_progress` → `complete`), per-table row counts,
`notes text`. One row per sweep; the `unique` label is the double-archive guard.

### 7.3 Mirror tables & per-table disposition

> **Build-time rule (learned the hard way):** the table inventory below is derived from
> the **live** schema + migrations as of 2026-11-30, *not* the Feb-8 snapshot that an
> earlier draft used — which missed three student-linked tables and would have either
> aborted the sweep or destroyed FERPA data. The builder **must re-derive this list
> from the live DB** (every table with a `competitor_id`/`team_id`/`synced_user_id`
> link) at build time and re-triage, in case more have been added since.

One mirror per **archived** student-owned table, column-for-column, **plus**
`snapshot_id` + `season_label` + `archived_at`, composite PK `(snapshot_id,
<original_id>)` so a re-run can't collide and intra-snapshot relationships stay intact:

- `student_archive.competitors`
- `student_archive.agreements`
- `student_archive.teams`
- `student_archive.team_members`
- `student_archive.game_platform_profiles`
- `student_archive.game_platform_stats`
- `student_archive.game_platform_challenge_solves`
- `student_archive.game_platform_flash_ctf_events`
- `student_archive.competitor_certificates` *(added — achievement records; Storage PDF retained)*
- `student_archive.survey_results` *(added — student survey responses)*
- `student_archive.competitor_announcement_recipients` *(added — per-student email send log)*

**Full disposition of every student-linked table** (decision: **archive all three**
newly-found tables; confirmed 2026-11-30):

| Table | Link to student | Current cascade | Disposition |
|---|---|---|---|
| `competitors` | root | — | **Archive**, then delete |
| `agreements` | `competitor_id` | CASCADE | **Archive** (+ retain Storage PDFs), then delete |
| `team_members` | `competitor_id` / `team_id` | CASCADE | **Archive**, then delete |
| `teams` | coach-owned container | — | **Archive**, then delete (rebuild-fresh) |
| `game_platform_profiles` | `competitor_id` | CASCADE | **Archive** (competitor rows only), then delete |
| `game_platform_stats` | `competitor_id` | CASCADE | **Archive**, then delete |
| `game_platform_challenge_solves` | `synced_user_id` (soft) | none | **Archive**, then explicit delete |
| `game_platform_flash_ctf_events` | `synced_user_id` (soft) | none | **Archive**, then explicit delete |
| `competitor_certificates` | `competitor_id` | CASCADE | **Archive** (+ retain Storage PDF `storage_path`), then delete |
| `survey_results` | `competitor_id` | **SET NULL** | **Archive**, then explicit delete (SET NULL would otherwise orphan it) |
| `competitor_announcement_recipients` | `competitor_id` | **none → RESTRICT** | **Archive**, then explicit delete **before** `competitors` (RESTRICT FK blocks the competitor delete otherwise — see §7.4) |
| `game_platform_sync_state` | `synced_user_id` (soft) | none | **Wipe** (operational bookkeeping; §10) |
| `game_platform_stats_raw_data_backup` | `competitor_id`, no FK | none | **Wipe** (one-off debug backup, not a record) |
| `team_image_candidates` | `team_id` | CASCADE | **Let cascade** on team delete (image-moderation queue, not a student record) |
| `game_platform_sync_events` | via `profile_id`/`team_id` | CASCADE | **Let cascade** (operational sync log) |

**Competitor-scoping:** `game_platform_profiles` holds **both** coach and competitor
rows (distinguished by `metactf_role` / which of `coach_id`/`competitor_id` is set).
Archival and the `synced_user_id` resolution must be scoped to **competitor** rows
(`competitor_id IS NOT NULL`) so coach game-platform data is never swept.

**Denormalization for frozen integrity:** because coaches stay live and may later
change or leave, capture `coach_name` + `coach_email` (from `profiles`) onto
`student_archive.competitors`, and `team_name` onto the relevant rows, at capture time. Archive
tables carry **no FKs into `public`** — only an FK to `student_archive.snapshots`.

### 7.4 The sweep function

`public.run_season_archive(p_season_label text, p_dry_run boolean default true)`,
`SECURITY DEFINER`, **`EXECUTE` granted to `service_role` only** (never
`anon`/`authenticated` — a coach calling this would be catastrophic). It is **not**
called directly by clients; the only caller is the admin route in §7.8, which holds the
stored key. Runs in a **single transaction**, serialized by a **`pg_advisory_xact_lock`** (the
PostgREST RPC path runs at READ COMMITTED and cannot `SET TRANSACTION SERIALIZABLE`, so
the advisory lock + the job-queue pause are what fence concurrent writers).

**Preconditions (decision: run inside an end-of-season maintenance window, confirmed
2026-11-30):**
- **Pause the job queue first** — set `job_queue_settings.processing_enabled = false`
  so the game-platform sync jobs cannot `INSERT`/`upsert` into `challenge_solves` /
  `sync_state` mid-sweep (a write landing between copy and delete would be lost). The
  function asserts this is false and aborts otherwise.
- App quiesced for the window; a `pg_advisory_xact_lock` (serializing sweeps) + the
  queue pause together fence concurrent writers.

Steps:

1. **Guard** — reject if `p_season_label` already in `student_archive.snapshots`; reject if the
   job queue is not paused.
2. **Dry-run** (default) — return the counts that *would* move, per table, and exit
   without writing. A real sweep requires `p_dry_run => false`.
3. Insert `student_archive.snapshots` (`status = 'in_progress'`) → `snapshot_id`.
4. **Copy in** (all tables marked *Archive* in §7.3), resolving the soft-link,
   competitor-scoped:
   - `competitors` (join `profiles` for coach denorm) → `agreements`, `team_members`,
     `teams`, `game_platform_profiles` (competitor rows), `game_platform_stats`,
     `competitor_certificates`, `survey_results`, `competitor_announcement_recipients`.
   - `challenge_solves` / `flash_ctf_events` where `synced_user_id IN (SELECT
     synced_user_id FROM public.game_platform_profiles WHERE competitor_id IS NOT
     NULL)`.
5. **Verify** copied counts == source counts; abort (rollback) on mismatch.
6. **Delete from `public`** in FK-safe order (on-delete rules confirmed against the
   live DB 2026-11-30 — see `data/schema-sync-live-20261130.md`):
   1. **First** delete the children that would otherwise block or orphan, in this order:
      `survey_results` (SET NULL → competitors *and* certificates; delete it before
      either), then `competitor_certificates` (CASCADE-safe, but delete explicitly so
      its Storage PDFs are accounted for, not silently cascaded), then
      `competitor_announcement_recipients` (**NO ACTION** FK — this is the hard blocker;
      it must be gone before the `competitors` delete or the whole sweep aborts).
   2. Delete `competitors` → cascades `agreements`, `team_members`,
      `game_platform_profiles` → `game_platform_sync_events`, `game_platform_stats`.
   3. Delete `teams` → cascades `game_platform_teams`, `team_image_candidates`.
   4. **Explicitly** delete soft-linked `challenge_solves`, `flash_ctf_events`,
      `game_platform_sync_state`, and wipe `game_platform_stats_raw_data_backup` (no
      cascade reaches any of these). For the soft-linked history, delete **all** rows
      of these tables (full annual reset) so pre-existing orphans — solves left behind
      when a competitor was deleted mid-year — are also cleared, satisfying the §4
      "no orphaned soft-linked rows" anti-goal.
7. Mark snapshot `complete`, write per-table counts, return a summary.
8. **After** the function returns and the snapshot is verified, an operator re-enables
   the job queue (`processing_enabled = true`). (Left to the operator/runbook, not the
   function, so the queue stays paused if the sweep is rolled back.)

### 7.5 Storage (FERPA PDFs)

Signed/manually-uploaded agreement PDFs in Supabase Storage are **retained in place**
and **not deleted**. `student_archive.agreements` keeps `signed_pdf_path` /
`manual_uploaded_path`, which continue to resolve. (No move/rename — avoids breaking
paths. An optional archival copy to an `archive/` prefix is deferred.)

### 7.6 Reporting surface

Admin-only `public` RPCs over `student_archive`, e.g. `public.list_archived_seasons()`,
`public.get_archived_season_summary(p_snapshot_id)`,
`public.search_archived_students(...)`, plus read-only `student_archive.v_*` views used by those
RPCs. All enforce `profiles.role = 'admin'`.

### 7.7 Migration & delivery

One idempotent SQL migration (`IF NOT EXISTS`, `CREATE OR REPLACE`) in
`supabase/migrations/`, applied manually in the Supabase SQL editor per the project
runbook: creates schema, mirror tables, registry, functions, grants. Tested against a
preview DB before production.

### 7.8 Invocation — admin-executable route with a stored key (mirrors create-admin)

Decision (2026-11-30): the sweep is triggered like the existing **create-admin** flow —
an admin API route gated by a **stored key**, not a bare SQL call. Pattern copied from
`app/api/admin/create-admin/route.ts`:

- New route `POST /api/admin/archive/run-season` (Node runtime, service-role client via
  `getServiceRoleSupabaseClient()`).
- **Two gates, both required:**
  1. **Authenticated admin session** — `supabase.auth.getUser()` + the repo's
     `is_admin` check (the create-admin route is an unauthenticated bootstrap and skips
     this; the sweep is destructive on a live system, so it adds the session gate).
  2. **Stored key** — request body carries a plaintext `archiveKey`; the route computes
     `createHash('sha256').update(archiveKey).digest('hex')` and compares to
     `process.env.ARCHIVE_EXECUTION_KEY_HASH` (new env var, same shape as
     `ADMIN_CREATION_KEY_HASH`). Missing env → `500 "not configured"`; mismatch →
     `401`. The plaintext key is **never stored**, only its hash in the environment.
- Body also carries `seasonLabel` and `dryRun` (default `true`); the route forwards to
  `public.run_season_archive(seasonLabel, dryRun)` via the service-role client and
  returns the per-table summary. A real sweep requires an explicit `dryRun: false`.
- **Env provisioning:** `ARCHIVE_EXECUTION_KEY_HASH` set in Vercel (prod) + `.env`,
  exactly like `ADMIN_CREATION_KEY_HASH`. The operator generates the key, stores only
  its SHA-256 hash, and keeps the plaintext in a password manager.

This keeps the SQL function (§7.4) private to `service_role` and makes the **route +
stored key** the single, auditable execution path.

### 7.9 Schema sync (no stale-snapshot gaps)

The inventory and FK rules in this design were re-derived from the **live** DB
(`ejoplrkrqvddiklwsfoj`) on 2026-11-30 and recorded in
`data/schema-sync-live-20261130.md` (row counts + authoritative on-delete map). The
builder re-checks that file against live at build time; the Feb-8 dump is not a source
of truth for table existence.

## 8. What's Left to the Builder

- Exact column lists for each mirror table, copied from the **live** schema at build
  time (this doc names the tables, not every column).
- SQL for the dry-run count report and the per-table copy/verify/delete steps.
- The admin reporting RPCs' exact shapes and the `student_archive.v_*` views.
- The admin UI entry point — a button on an admin-tools page vs. SQL-only for v1 (see
  §10).

## 9. Optional / Deferred

- A per-season off-DB export artifact (e.g., `pg_dump` of the snapshot + a manifest of
  Storage paths) for belt-and-suspenders retention, stored outside the DB. Not the
  queryable archive; a complementary backup.
- Copying Storage PDFs to an `archive/` prefix.

## 10. Open Questions for Scott

Both FERPA/safety forks are now **resolved** (archive all three newly-found tables;
end-of-season maintenance window). Two low-stakes scoping defaults remain — I'll proceed
on these unless you say otherwise:

1. **Trigger for v1:** SQL-editor-only (you run the RPC in Supabase, consistent with the
   migration runbook), or a button on an admin-tools page that calls it? (Default: SQL
   only for v1, admin UI as a fast follow.)
2. **Off-DB export (§9):** per-season `pg_dump` + Storage manifest as part of v1, or
   deferred? (Default: deferred.)

Resolved since the first draft: `game_platform_sync_state` → **wipe** (operational
bookkeeping, not a record); all three post-snapshot tables → **archive**; concurrency
→ **maintenance window + paused queue + `pg_advisory_xact_lock`**.

## 11. Revision note

v2 (2026-11-30) — revised after a builder-check review. The first draft's table
inventory came from the Feb-8 schema snapshot and missed `competitor_certificates`,
`survey_results`, and `competitor_announcement_recipients` (the last would have aborted
the sweep via a RESTRICT FK). v2 re-derives the inventory from the live schema, adds the
per-table disposition matrix (§7.3), the RESTRICT-first delete order and concurrency
preconditions (§7.4), and the `EXECUTE`/isolation safeguards.
