# Task 4 — Admin route `POST /api/admin/archive/run-season` (stored key)

**Read first:** plan **Task 4** and design §7.8. Tasks 1–3 approved + branch-verified.

**Branch:** commit on `feat/student-data-archive`.

## Before you write

Read `app/api/admin/create-admin/route.ts` (the stored-key pattern) **and** a sibling
admin route that enforces an authenticated admin session (e.g. `app/api/admin/context/route.ts`
or `app/api/admin/activity-logs/route.ts`) to reuse the repo's **actual** admin-auth helper
and service-role client. Do not invent an auth/admin check — mirror what those routes do.

## Deliverable

Create `app/api/admin/archive/run-season/route.ts` (Node runtime). `POST` handler, body
`{ seasonLabel: string, archiveKey: string, dryRun?: boolean }`:

1. `supabase.auth.getUser()` → 401 if no user (never `getSession`).
2. Admin check via the repo's existing helper/pattern → 403 if not admin.
3. `if (!process.env.ARCHIVE_EXECUTION_KEY_HASH)` → 500 `"not configured"`.
4. `createHash('sha256').update(archiveKey).digest('hex')` !== that env hash → 401 `"invalid key"`.
5. Validate `seasonLabel` non-empty (Zod or explicit) → 400 otherwise.
6. Service-role client `.rpc('run_season_archive', { p_season_label: seasonLabel, p_dry_run: dryRun ?? true })`; on error return 500 with a **sanitized** message (no PII, no raw student rows).
7. On success, write an `activity_logs` row capturing the trigger — the admin `user_id`, action (e.g. `student_archive_run`), `seasonLabel`, and `dryRun` — so the FERPA audit trail records who ran it and when (the SQL function can't: `auth.uid()` is NULL under the service-role client). Match the existing `activity_logs` insert shape used elsewhere in the repo.
8. Return the function's jsonb payload.

**Never** log `archiveKey`, the hash, or returned student fields.

## Tests

Create `app/api/admin/archive/run-season/route.test.ts` (repo's route-test pattern; run with
`pnpm test:routes` / `pnpm test:unit`, MSW + mocked clients). Assert:
- missing `ARCHIVE_EXECUTION_KEY_HASH` → 500;
- wrong `archiveKey` → 401;
- authenticated non-admin → 403;
- no/empty `seasonLabel` → 400;
- valid admin + correct key, no `dryRun` → calls `.rpc('run_season_archive', { p_season_label, p_dry_run: true })` and returns its payload; writes an `activity_logs` row;
- `dryRun: false` → `p_dry_run: false`.
Mock `getServiceRoleSupabaseClient`, the auth/admin helpers, and `process.env`.

## Verification

This is TypeScript — **you** run `pnpm test:routes` (or the file via `pnpm test:unit`) and
`pnpm lint`, and paste the output into the report. (No dev branch needed.)

## Reporting

Write `task4-report.md` (PROTOCOL format) with the test + lint output, commit, hash in the
report, then wait for `task5-assignment.md`. Do not start Task 5.
