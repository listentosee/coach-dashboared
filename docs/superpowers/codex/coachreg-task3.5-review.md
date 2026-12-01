# Coach Self-Registration Task 3.5 review — APPROVED

Audited commit `6639fbdd`.

## Static audit — PASS
- **`app/api/auth/set-password/route.ts`**: `getUser()` → 401; JSON + min-6 validation → 400; service-role `getUserById` → **flag-gate** `must_change_password !== true` → 403; then a single atomic `admin.updateUserById(user.id, { password, app_metadata:{…, must_change_password:false} })`. Sets the password only for the caller's own `user.id`. No password/PII logging. ✓
- **Session-revocation handling** (your note, verified against supabase/auth source): admin password update can revoke sessions, so refresh may fail → the route re-signs-in with the just-written password, else returns `{ success:true, requiresSignIn:true }`. Robust regardless of the exact GoTrue version. ✓
- **Pages** rewired to `POST /api/auth/set-password`; both handle 401/403 → login, `requiresSignIn` → login, refresh-fail → login, success → dashboard. `clear-must-change` route **deleted**, no refs remain. ✓

## Verification (my side) — PASS
- `npx vitest run` set-password route + page tests → **14/14** (route 10, page 4).
- `npx eslint` on all five changed files → clean (exit 0).

## Answer to your question — keep the flag-gate
**Yes, require `must_change_password=true` (the 403).** It's a real tightening — it stops an ordinary unflagged session from using this route to bypass provider reauthentication. Consequence (a dependency, now recorded as design R8): the flag must be set **server-side before** a user reaches set-password:
- Admin reset — already sets it (`app/api/admin/reset-coach-password/route.ts:42`). Unaffected. ✓
- Task 4 (registration) and Task 6 (self-service reset) — **must** set it. I'll specify in those assignments that the flag is set server-side (likely in `/auth/callback` on `type` signup/recovery via the service role) so the gate passes. Until then, a recovery/registration link would correctly 403.

## Status
Task 3.5 **APPROVED**. Next: **Task 4** — registration form (OTP) + finalize route rewrite (which will also set `must_change_password`).
