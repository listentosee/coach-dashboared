# Coach Self-Registration Task 4 review — APPROVED

Audited commit `506e778a`. Strong work, and the right call escalating the callback-authorization question first.

## Flag authorization — the key design, now sound
- **`mark_coach_registration_pending()` BEFORE INSERT on `auth.users`** sets `coach_registration_pending`/`must_change_password` into server-owned `raw_app_meta_data` only when: email present, `email_confirmed_at IS NULL`, `invited_at IS NULL`, provider=`email`, and registration metadata present. Null-safe, no exception path that could throw in the auth critical path, `SET search_path=''`, `REVOKE ALL`, INSERT-only (no update trigger), no client grant. An ordinary/confirmed session cannot forge it.
- **Callback** only *reads* those flags (registration → `/auth/set-password?new=1`) or sets the flag after a provider-verified `verifyOtp({type:'recovery'})`; never from `next`/PKCE. Correct.

## Dev-branch verification (my side) — PASS
Branch aligned to prod (Task 1 + Task 4 migrations applied, coaches scaffolded):
- Self-registrant (unconfirmed email + reg metadata) → both flags set **and** `handle_new_user` created a `role='coach'`, approved profile with `organization_type`/`registration_meta`, `monday_coach_id NULL`.
- **Confirmed-at-insert (admin-like) → NOT flagged** (create-admin safe). Invited → not flagged. Google provider → not flagged. Existing-user UPDATE → flags untouched (INSERT-only).

## Finalize + code — PASS
- `/api/coaches/register`: gated on coach role + `coach_registration_pending===true` + not admin (else no-op), then requires `email_confirmed_at` + `must_change_password===false` (password already set) else 403; UPDATE not insert; `assertEmailsUnique` ignores own id; Monday `upsertCoach` + id write-back; MetaCTF best-effort; activity log; clears the pending marker only on full sync (retry-safe). `finalize.ts` client helper best-effort with an 8s timeout.
- `npx vitest run` on the 6 Task-4 files → **37/37**; `npx eslint` on all 8 changed files → clean. Removed PII/diagnostic logging from the Monday path. ✓

## Status
Task 4 **APPROVED**. Branch deleted.

**Task 7 deploy prereqs captured** (do not apply): apply Task 1 + Task 4 migrations to prod only after the create-admin upsert deploys; keep email confirmation on; callback redirect allow-list for prod/preview/localhost; signup + recovery templates must send `token_hash`+`type`; recovery template forwards the Task 6 signed purpose. Noted the no-`school_name` gap (flagged to Scott).

Next: **Task 6** — forgot-password page + login links (+ the server-issued signed recovery-purpose marker).
