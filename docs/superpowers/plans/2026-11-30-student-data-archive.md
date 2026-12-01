# Student Data Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At season end, move the entire student population + all its records/history into a hidden `student_archive` schema as a frozen snapshot, clear it from `public`, and leave coaches untouched — invoked by an admin route gated by a stored key.

**Architecture:** A hidden `student_archive` schema holds mirror tables + a `snapshots` registry. One `SECURITY DEFINER` function `public.run_season_archive(season_label, dry_run)` (EXECUTE → `service_role` only) copies current student rows in (resolving the `synced_user_id` soft-link, competitor-scoped), verifies counts, then deletes from `public` in FK-safe order. An admin Next.js route `POST /api/admin/archive/run-season` gates on an authenticated admin session **and** a stored key hash (mirrors `create-admin`), then calls the function via the service-role client. Admin-only reporting RPCs read the student_archive.

**Tech Stack:** Supabase Postgres 17, PL/pgSQL `SECURITY DEFINER` functions, Next.js 15 App Router route handler (Node runtime), service-role Supabase client, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-student-data-archive-design.md` (read it alongside this plan). Live schema reference: `data/schema-sync-live-20261130.md`.

## Global Constraints

- Migrations: timestamp-prefixed idempotent SQL (`IF NOT EXISTS`, `CREATE OR REPLACE`) in `supabase/migrations/`; **applied manually in the Supabase SQL editor** (no CLI). Files kept for the historical record.
- Server auth: `supabase.auth.getUser()` for authorization — never `getSession()` in `app/api/**`/`route.ts` (ESLint-enforced).
- Admin gate: reuse `public.is_admin(uid uuid)`; never invent a role check.
- FERPA: no student PII in logs or error messages; any seed/test data is **synthetic only**.
- `student_archive` schema must **not** be added to the project's API "Exposed schemas"; SQL-level `REVOKE` from `anon`/`authenticated` is the second guard.
- Stored-key env var `ARCHIVE_EXECUTION_KEY_HASH` holds `sha256(key)` hex (same shape as `ADMIN_CREATION_KEY_HASH`); plaintext key is never persisted.
- On-delete rules are authoritative per `data/schema-sync-live-20261130.md` (confirmed against live 2026-11-30). Re-verify against live at build time before writing the delete order.

## Review Focus

- **Re-running an already-archived season** → must be rejected, not duplicate or partially apply (idempotency). Pinned: Task 2 test `rejects duplicate season_label`.
- **Running while the job queue is live** → concurrent sync writes to `challenge_solves`/`sync_state` would be lost mid-sweep; must be refused. Pinned: Task 2 test `refuses when processing_enabled is true`.
- **Coach game-platform rows swept with students** → `game_platform_profiles` holds coach + competitor rows; coach rows must survive. Pinned: Task 2 test `leaves coach game_platform_profiles rows intact`.
- **`competitor_announcement_recipients` NO-ACTION FK** → if not deleted before `competitors`, the whole sweep aborts. Pinned: Task 2 test `clears recipients before competitors (no FK abort)`.
- **Missing/incorrect stored key or non-admin caller on the route** → must 500/401/403 and never reach the function. Pinned: Task 4 tests.

---

## Prior-Art Contract

Copied from the approved design's "Prior Art and Sanctioned Primitives" section.

- Capabilities audited: (a) a store not reachable via the Supabase Data API; (b) admin-only read of it; (c) atomic cross-schema row move; (d) a stored-key-gated admin action.
- Selected primitives: Supabase **custom schema not in Exposed schemas** + `REVOKE`/`GRANT` (hide `student_archive`); `SECURITY DEFINER` function with `is_admin`/service-role gating (controlled access); single-transaction `INSERT … SELECT` + verified `DELETE` (atomic move); `pg_advisory_xact_lock` + job-queue pause (fence concurrent writers — the PostgREST RPC path runs READ COMMITTED, so a lock, not `SET TRANSACTION`, is the workable primitive); `createHash('sha256')` vs an env-stored hash copied from `app/api/admin/create-admin/route.ts` (stored key).
- Repository precedents: 169 `SECURITY DEFINER` RPCs; `public.is_admin(auth.uid())` gate (`20251020093000_add_coach_library_bucket.sql`); stored-key pattern (`app/api/admin/create-admin/route.ts` → `ADMIN_CREATION_KEY_HASH`); job-queue kill-switch (`job_queue_settings.processing_enabled`, toggled by `app/api/admin/job-queue/toggle/route.ts`).
- Approved custom mechanisms: the `run_season_archive` orchestration only (no component offers cross-schema snapshot-with-denormalization + clear-source). No bespoke access-control, serialization, or identity mechanism.
- Prohibited reinventions: no hand-rolled auth/role check (use `is_admin`); no partitioning/`pg_partman` (wrong tool — see design §6); no client-side row summation (PostgREST row cap); no new secret-hashing scheme (reuse the create-admin SHA-256-vs-env-hash pattern).

## Standards Manifest

- Registry: none — repo has not opted in (no `pat-registry.json` present).
- Applicable standards: binding rules, quoted verbatim —
  - "Always use `supabase.auth.getUser()` — never `getSession()` for authorization" (CLAUDE.md / authentication-standards).
  - "Do NOT use Supabase CLI to apply migrations — user runs SQL manually in Supabase Dashboard SQL Editor" (CLAUDE.md).
  - "Write idempotent SQL (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`)" (CLAUDE.md).
  - "No PII in logs" and "No PII in error messages" (CLAUDE.md FERPA Compliance).
  - "Seed data … must contain only synthetic/anonymized data" (CLAUDE.md).
- Un-minted standards: none.

---

### Task 1: `student_archive` schema, snapshot registry, and mirror tables

**Prior-art use:** Supabase custom-schema-not-exposed + `REVOKE`/`GRANT` primitive; idempotent-SQL repo standard.
**PAT markers:** none — repo has no pat-registry.json.

**Files:**
- Create: `supabase/migrations/20261130000000_student_archive_schema.sql`
- Test: `supabase/migrations/__tests__/20261130000000_archive_schema.assert.sql` (assertion script run via Supabase branch `execute_sql`)

**Interfaces:**
- Produces: schema `student_archive`; table `student_archive.snapshots(snapshot_id uuid pk default gen_random_uuid(), season_label text unique not null, status text not null default 'in_progress' check (status in ('in_progress','complete')), archived_at timestamptz not null default now(), archived_by uuid, counts jsonb, notes text)`; 11 mirror tables `student_archive.<name>` for `competitors, agreements, teams, team_members, game_platform_profiles, game_platform_stats, game_platform_challenge_solves, game_platform_flash_ctf_events, competitor_certificates, survey_results, competitor_announcement_recipients`, each = **all source columns at their live types** + `snapshot_id uuid not null references student_archive.snapshots(snapshot_id)`, `season_label text not null`, `archived_at timestamptz not null default now()`, PK `(snapshot_id, <source pk>)`. Denormalized columns: `student_archive.competitors.coach_name text`, `student_archive.competitors.coach_email text`; `student_archive.team_members.team_name text`.

- [ ] **Step 1: Derive exact columns from live.** Run `list_tables(project ejoplrkrqvddiklwsfoj, schemas [public], verbose true)` for the 11 source tables; copy each column name + type verbatim into the migration. (The design names the tables; live is the source of truth for columns.)

- [ ] **Step 2: Write the assertion script (failing test).** In the `.assert.sql`, assert: `student_archive` schema exists; all 12 archive tables exist; `has_schema_privilege('anon','student_archive','USAGE')` is false and same for `authenticated`; `has_table_privilege('authenticated','student_archive.competitors','SELECT')` is false; `student_archive.snapshots.season_label` has a unique constraint.

- [ ] **Step 3: Run the assertion on a fresh Supabase dev branch to verify it fails.**

Run: create a dev branch, then `execute_sql(<assert script>)` on it.
Expected: FAIL (schema/tables absent).

- [ ] **Step 4: Write the migration.** Create schema; `REVOKE ALL ON SCHEMA student_archive FROM anon, authenticated; GRANT USAGE ON SCHEMA student_archive TO service_role;` create `student_archive.snapshots`; create the 11 mirror tables per the Interfaces block; `REVOKE ALL ON ALL TABLES IN SCHEMA student_archive FROM anon, authenticated; GRANT ALL ON ALL TABLES IN SCHEMA student_archive TO service_role;` plus `ALTER DEFAULT PRIVILEGES`. All idempotent.

- [ ] **Step 5: Apply the migration to the dev branch and re-run the assertion.**

Run: `apply_migration` on the branch, then `execute_sql(<assert script>)`.
Expected: PASS.

- [ ] **Step 6: Commit.**

```bash
git add supabase/migrations/20261130000000_student_archive_schema.sql supabase/migrations/__tests__/20261130000000_archive_schema.assert.sql
git commit -m "feat(archive): add hidden archive schema, snapshot registry, mirror tables"
```

---

### Task 2: `public.run_season_archive` sweep function

**Prior-art use:** single-transaction `INSERT…SELECT` + verified `DELETE`; `pg_advisory_xact_lock` + `job_queue_settings.processing_enabled` pause; `SECURITY DEFINER` service-role gating.
**PAT markers:** none — repo has no pat-registry.json.

**Files:**
- Create: `supabase/migrations/20261130000100_run_season_archive_fn.sql`
- Test: `supabase/migrations/__tests__/20261130000100_run_season_archive.assert.sql`

**Interfaces:**
- Consumes: all `student_archive.*` tables (Task 1).
- Produces: `public.run_season_archive(p_season_label text, p_dry_run boolean default true) returns jsonb` — `SECURITY DEFINER`, `set search_path = public, student_archive`, `REVOKE EXECUTE … FROM public, anon, authenticated; GRANT EXECUTE … TO service_role`. Returns `{ snapshot_id, season_label, dry_run, counts: { <table>: n, … } }`.

Behavior (per design §7.4; lives in `public` so the service-role RPC path reaches it, writes into `student_archive.*`):
1. `pg_advisory_xact_lock(hashtext('run_season_archive'))` — serialize sweeps.
2. Raise if `(select processing_enabled from job_queue_settings) is distinct from false` — queue must be paused.
3. Raise if `p_season_label` already in `student_archive.snapshots`.
4. Compute per-table source counts (competitor-scoped: `game_platform_profiles.competitor_id is not null`; soft-link via `synced_user_id in (select synced_user_id from game_platform_profiles where competitor_id is not null)`).
5. If `p_dry_run`: return counts, do not write.
6. Insert `student_archive.snapshots` (`status='in_progress'`), denormalizing coach_name/email from `profiles`.
7. `INSERT … SELECT` into each of the 11 archive tables.
8. Verify each archive count == source count; `raise exception` on mismatch (rolls back).
9. Delete from `public` in order: `survey_results` → `competitor_certificates` → `competitor_announcement_recipients` → `competitors` (cascades agreements, team_members, game_platform_profiles→sync_events, game_platform_stats) → `teams` (cascades game_platform_teams, team_image_candidates) → **all rows of** `game_platform_challenge_solves`, `game_platform_flash_ctf_events`, `game_platform_sync_state`, `game_platform_stats_raw_data_backup`.
10. Set snapshot `status='complete'`, write `counts`; return summary jsonb.

- [ ] **Step 1: Write the assertion script (failing test).** On a branch seeded with **synthetic** data (≥2 coaches; competitors under each; ≥1 team; game-platform profiles for both a coach and a competitor; rows in every swept table; `job_queue_settings.processing_enabled=false`), assert, as separate assertions:
  - dry-run: `run_season_archive('S-TEST', true)` returns `counts` equal to source counts and leaves `public.competitors` row count unchanged.
  - real: `run_season_archive('S-TEST', false)` → every swept `public` table is empty of the synthetic rows; each `student_archive.<table>` row count == pre-sweep source count; the **coach** `game_platform_profiles` row still exists in `public`.
  - `run_season_archive('S-TEST', false)` a second time raises (duplicate season).
  - with `processing_enabled=true`, `run_season_archive('S2', false)` raises.

- [ ] **Step 2: Run the assertions on the branch to verify they fail.**

Run: `execute_sql(<assert script>)`.
Expected: FAIL (function undefined).

- [ ] **Step 3: Write the function** per the Interfaces block and behavior list.

- [ ] **Step 4: Apply and re-run the assertions.**

Run: `apply_migration`, then `execute_sql(<assert script>)`.
Expected: PASS (all assertions).

- [ ] **Step 5: Commit.**

```bash
git add supabase/migrations/20261130000100_run_season_archive_fn.sql supabase/migrations/__tests__/20261130000100_run_season_archive.assert.sql
git commit -m "feat(archive): add run_season_archive sweep function (dry-run + atomic move)"
```

---

### Task 3: Admin reporting RPCs over the archive

**Prior-art use:** `SECURITY DEFINER` + `is_admin(auth.uid())` repo gate; SQL aggregation (not client-side) for counts.
**PAT markers:** none — repo has no pat-registry.json.

**Files:**
- Create: `supabase/migrations/20261130000200_archive_reporting_rpcs.sql`
- Test: `supabase/migrations/__tests__/20261130000200_archive_reporting.assert.sql`

**Interfaces:**
- Consumes: `student_archive.*` (Tasks 1–2).
- Produces (all `public`, `SECURITY DEFINER`, each begins `if not public.is_admin(auth.uid()) then raise exception 'not authorized'; end if;`, `GRANT EXECUTE … TO authenticated`):
  - `public.list_archived_seasons() returns table(snapshot_id uuid, season_label text, archived_at timestamptz, competitor_count int)`
  - `public.get_archived_season_summary(p_snapshot_id uuid) returns jsonb` — per-table counts + division/demographic rollups for the snapshot.
  - `public.search_archived_students(p_snapshot_id uuid, p_q text) returns table(competitor_id uuid, first_name text, last_name text, coach_name text, team_name text)`.

- [ ] **Step 1: Write the assertion script (failing test).** Using the populated archive from Task 2's branch: as an admin JWT, `list_archived_seasons()` returns the `S-TEST` row with the right `competitor_count`; `get_archived_season_summary(<id>)` totals match; as a non-admin JWT each RPC raises `not authorized`.

- [ ] **Step 2: Run to verify it fails.**

Run: `execute_sql(<assert script>)`.
Expected: FAIL (functions undefined).

- [ ] **Step 3: Write the RPCs** per the Interfaces block.

- [ ] **Step 4: Apply and re-run to verify it passes.**

Run: `apply_migration`, then `execute_sql(<assert script>)`.
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add supabase/migrations/20261130000200_archive_reporting_rpcs.sql supabase/migrations/__tests__/20261130000200_archive_reporting.assert.sql
git commit -m "feat(archive): add admin-only archive reporting RPCs"
```

---

### Task 4: Admin route `POST /api/admin/archive/run-season` with stored key

**Prior-art use:** stored-key pattern copied from `app/api/admin/create-admin/route.ts` (`createHash('sha256')` vs env hash); `getServiceRoleSupabaseClient()`; `getUser()` + `is_admin`.
**PAT markers:** none — repo has no pat-registry.json.

**Files:**
- Create: `app/api/admin/archive/run-season/route.ts`
- Test: `app/api/admin/archive/run-season/route.test.ts` (run via `pnpm test:routes` / `pnpm test:unit`, MSW + mocked clients, following the repo's existing route-test pattern)

**Interfaces:**
- Consumes: `public.run_season_archive` (Task 2) via the service-role client; `process.env.ARCHIVE_EXECUTION_KEY_HASH`.
- Produces: `POST` handler. Body `{ seasonLabel: string, archiveKey: string, dryRun?: boolean }` (dryRun default `true`). Flow: `getUser()` → require session; require `is_admin` (via existing admin-context helper the repo uses in other admin routes); if `!process.env.ARCHIVE_EXECUTION_KEY_HASH` → 500 `"not configured"`; `createHash('sha256').update(archiveKey).digest('hex') !== hash` → 401; else service-role client `.rpc('run_season_archive', { p_season_label: seasonLabel, p_dry_run: dryRun ?? true })`; return the function's jsonb. Never log `archiveKey` or any returned student fields.

- [ ] **Step 1: Write the failing tests** asserting: missing `ARCHIVE_EXECUTION_KEY_HASH` → 500; wrong `archiveKey` → 401; authenticated non-admin → 403; valid admin + correct key with no `dryRun` → calls `.rpc('run_season_archive', { p_season_label, p_dry_run: true })` and returns its payload; `dryRun: false` → `p_dry_run: false`. Mock `getServiceRoleSupabaseClient`, the auth/admin helpers, and `process.env`.

- [ ] **Step 2: Run to verify they fail.**

Run: `pnpm test:routes` (or the file via `pnpm test:unit`).
Expected: FAIL (route not found).

- [ ] **Step 3: Implement the route** per the Interfaces block, mirroring `create-admin/route.ts` for the key check.

- [ ] **Step 4: Run to verify they pass, then lint.**

Run: `pnpm test:routes` then `pnpm lint`.
Expected: PASS, zero warnings.

- [ ] **Step 5: Commit.**

```bash
git add app/api/admin/archive/run-season/route.ts app/api/admin/archive/run-season/route.test.ts
git commit -m "feat(archive): admin run-season route gated by stored key"
```

---

### Task 5: Env var + operator runbook

**Prior-art use:** `ADMIN_CREATION_KEY_HASH` env + `.env.example` convention; existing job-queue toggle route as the pause mechanism.
**PAT markers:** none — repo has no pat-registry.json.

**Files:**
- Modify: `.env.example` (add `ARCHIVE_EXECUTION_KEY_HASH=`)
- Create: `docs/source-of-truth/operations/student-archive-runbook.md`

**Interfaces:**
- Consumes: Tasks 1–4.

- [ ] **Step 1: Add the env var** to `.env.example` with a comment: value is `sha256(<key>)` hex; set in Vercel (prod) + `.env`.

- [ ] **Step 2: Write the runbook** covering: generate the key and its hash (`node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" <KEY>`); store plaintext in a password manager, only the hash in env; **confirm `student_archive` is NOT in the project's API "Exposed schemas"**; season-end procedure — (1) pause the job queue via the admin toggle, (2) `POST` with `dryRun:true` and verify counts, (3) `POST` with `dryRun:false`, (4) verify `student_archive` populated + `public` student tables cleared via `list_archived_seasons`/`get_archived_season_summary`, (5) re-enable the job queue; rollback note (the single transaction rolls back on any mismatch; queue stays paused until step 5).

- [ ] **Step 3: Verify** `.env.example` contains `ARCHIVE_EXECUTION_KEY_HASH` and the runbook exists.

Run: `grep ARCHIVE_EXECUTION_KEY_HASH .env.example && test -f docs/source-of-truth/operations/student-archive-runbook.md && echo OK`
Expected: prints `OK`.

- [ ] **Step 4: Commit.**

```bash
git add .env.example docs/source-of-truth/operations/student-archive-runbook.md
git commit -m "docs(archive): add ARCHIVE_EXECUTION_KEY_HASH and season-archive runbook"
```
