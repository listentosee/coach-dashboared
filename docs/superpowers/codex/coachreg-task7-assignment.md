# Coach Self-Registration — Task 7: SOT doc + deploy/config runbook (final build task)

Task 6 approved (`76fe542a`). Branch: **`feat/coach-self-registration`**. Last task before whole-branch audit + merge. Report in `coachreg-task7-report.md`; wait for `coachreg-task7-review.md`.

**Read first:** plan **Task 7** (lines 148–163), design **§7.6**, and `docs/source-of-truth/architecture/authentication-standards.md` (the "Password reset flows" section, lines ~45–51, currently says "Admin-initiated reset only (no public reset)").

## Deliverable 1 — rewrite `docs/source-of-truth/architecture/authentication-standards.md`
Replace the "Password reset flows" section (and reconcile the `must_change_password` line ~37 and the forced-reset line ~87) to document the **new policy and flows**:
- **Policy change (record the date: 2026-12-01):** self-service coach **registration** and **password reset** are now enabled; the old "admin-initiated only / no public reset" statement is removed.
- **Self-service registration:** `signInWithOtp({shouldCreateUser:true})` with identity/registration metadata → a `BEFORE INSERT` trigger on `auth.users` (`mark_coach_registration_pending`) sets server-owned `coach_registration_pending` + `must_change_password` for unconfirmed email signups carrying registration metadata → `handle_new_user` creates the `role='coach'`, `is_approved=true` profile → email verify → `/auth/callback` → `/auth/set-password?new=1` → atomic `POST /api/auth/set-password` (writes password + clears flag via `admin.updateUserById`) → `POST /api/coaches/register` finalize (UPDATE profile, Monday `upsertCoach` + id write-back, MetaCTF best-effort).
- **Self-service reset:** `/auth/forgot-password` → `POST /api/auth/forgot-password` issues `resetPasswordForEmail` with a signed, origin+email-bound, 1h **recovery purpose** in the redirect → `/auth/callback` requires `verifyOtp({type:'recovery'})` **and** a valid purpose before setting `must_change_password` → `/auth/set-password`.
- **Invariants kept:** `getUser()` for authz (never `getSession()`); RLS last line of defense; the `must_change_password` gate now routes to `/auth/set-password`; the flag can only be set by the server-owned trigger (registration) or a verified+purpose-checked recovery — never by client input or the callback destination.
- **Admin reset remains the fallback:** `reset-coach-password` (sets the flag) + the `force-reset` page; `clear-must-change` is removed (superseded by the atomic set-password route).

## Deliverable 2 — deploy/config runbook
Create `docs/source-of-truth/operations/coach-self-registration-deploy-runbook.md` (or a clearly-titled section in the existing `db-migration-runbook.md` — your call) consolidating, in order:
1. **Deploy order:** ship the **create-admin upsert** (Task 2, `616bc6d6`) to prod **before** applying the DB migrations (hardcoded-role trigger otherwise breaks admin creation).
2. **Migrations** (apply by hand in the Supabase SQL editor, in order): `20261130000400_coach_self_registration.sql` (Task 1), then `20261201000000_coach_registration_auth_state.sql` (Task 4). Both verified by Claude on dev branches.
3. **Supabase Auth → URL config:** Site URL `https://coach.cyber-guild.org`; redirect allow-list includes `https://coach.cyber-guild.org/auth/callback`, the approved preview origins, and `http://localhost:3000/auth/callback`. (GoTrue falls back to Site URL if the requested redirect isn't allow-listed, which drops the `purpose` — so the exact callback origins must be listed.)
4. **Email templates:** keep email confirmation ON. Signup confirmation and recovery templates must use `token_hash`+`type` links, not `?code=`. Recovery template must forward the per-request `RedirectTo` (with its embedded `next`+`purpose`) then append `&token_hash={{ .TokenHash }}&type=recovery`.
5. **Env var:** `AUTH_RECOVERY_SIGNING_KEY` — ≥32 random bytes, server-only, same value per origin, set in production and every participating preview env. Rotation invalidates outstanding reset links.
6. **SMTP:** already configured by Scott.
7. **Known gap:** the live Fillout form has no organization-name field, so `profiles.school_name` is blank at self-registration (admin/Monday can fill later).
8. **Staging E2E before go-live:** real OTP confirmation + recovery emails, initial + fallback password setup, live Monday `upsertCoach` + MetaCTF with synthetic fixtures.

## Guardrails
- Docs only — no code changes. Keep statements accurate to what shipped on this branch (don't document behavior that isn't in the code).

## Verification
Self-check: the SOT doc no longer claims "admin-initiated only / no public reset" and accurately describes both self-service flows + invariants; the runbook lists every prereq above in a usable order. No tests/lint needed (docs only), but run `pnpm lint` if any non-doc file is touched.

## Reporting
Write `coachreg-task7-report.md` (STATUS / Files / Commit / Notes). Commit on `feat/coach-self-registration` with `docs(auth): self-service registration + reset policy update`, hash in the report, then wait for `coachreg-task7-review.md`.
