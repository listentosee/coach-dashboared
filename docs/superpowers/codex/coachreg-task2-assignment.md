# Coach Self-Registration — Task 2: `create-admin` survives the hardened trigger

Task 1 is approved (`de1f5b5b`) and verified on a dev branch. Branch: **`feat/coach-self-registration`**. One task at a time; report in `coachreg-task2-report.md`; wait for `coachreg-task2-review.md`. Do not start Task 3.

**Read first:** plan `docs/superpowers/plans/2026-11-30-coach-self-registration.md` **Task 2** (lines 69–82) and design `docs/superpowers/specs/2026-11-30-coach-self-registration-design.md` **§10 R3**.

## Why
After Task 1, `handle_new_user` fires on `supabase.auth.admin.createUser(...)` and creates a `profiles` row with `role='coach'` **before** `create-admin`'s own profile write runs. The current `.insert(...)` (route.ts:70–83) would now collide on the `profiles` PK and fail. Fix: make that write an **upsert** that overrides the trigger's row to `admin`. (design §10 R3: "`/api/admin/create-admin` must then set role via its own explicit upsert (`ON CONFLICT (id) DO UPDATE SET role='admin'`)".)

## Deliverable — modify `app/api/admin/create-admin/route.ts`
Change **only** the profile write (the `.from('profiles').insert({...})` block at route.ts:70–83):

- Replace `.insert({...})` with `.upsert({...}, { onConflict: 'id' })`.
- Keep the same column set, including `role: 'admin'`, `is_approved: true`, `live_scan_completed: true`, `mandated_reporter_completed: true`, and `id`/`email`/names.
- Leave everything else intact: the key-hash gate (route.ts:16–24), `assertEmailsUnique` + existing-user checks, the `auth.admin.createUser` call (its `user_metadata`/`app_metadata` unchanged), and the `deleteUser` rollback on profile-write error (route.ts:85–90). Keep the response shape.

No other files change for the implementation.

## Test — create `app/api/admin/create-admin/route.test.ts`
**This is a Vitest unit test** (`vitest.config.ts` include = `**/*.test.ts`), run by `pnpm test:unit`. **Ignore the plan's `pnpm test:routes` for this file** — that project is Playwright `internal-routes`, a different suite; `route.test.ts` here is Vitest. Model the mocking exactly on the existing precedent `app/api/admin/archive/run-season/route.test.ts` (`vi.hoisted`, `vi.mock('@/lib/supabase/server', …)`, `vi.stubEnv` for the key hash, import `POST` from `./route`, build a `NextRequest`).

Mock `getServiceRoleSupabaseClient` to return `auth.admin.{listUsers,createUser,deleteUser}` and a `from('profiles')` exposing `upsert`. Stub `ADMIN_CREATION_KEY_HASH = sha256(testKey)`. Mock `@/lib/validation/email-uniqueness`'s `assertEmailsUnique` to resolve. Assert:
- **Happy path:** the profiles write calls `.upsert` (not `.insert`) with `role: 'admin'` and `{ onConflict: 'id' }`; response 200/`success`.
- **Invalid admin key → 401.**
- **Missing `ADMIN_CREATION_KEY_HASH` → 500** (`Admin creation not configured`).
- **Profile-write error → `deleteUser` called (rollback) and 500.**

## Guardrails
- No `getSession()`; service role stays server-side (already is). No PII / no env-var names in logs or errors. Don't alter JWT `app_metadata.role='admin'` wiring.

## Verification split
Codex authors + runs `pnpm test:unit` (new test green, no regressions beyond the known baseline announcement-mock failures) **and** `pnpm lint` (zero warnings). No dev branch needed — the trigger-override behavior is already proven on a branch in Task 1; this is app-layer only. Claude audits the diff + test on commit.

## Reporting
Write `coachreg-task2-report.md` (STATUS / Files / Commit / Verification / Notes), commit on `feat/coach-self-registration` with `fix(admin): create-admin upserts role after hardened trigger`, put the hash in the report, then wait for `coachreg-task2-review.md`. Do not start Task 3.
