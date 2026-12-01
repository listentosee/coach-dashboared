# Coach Self-Registration — Task 8: remove the signed recovery purpose and its signing key

Scott's ruling (2026-12-01): remove `AUTH_RECOVERY_SIGNING_KEY` and the signed recovery purpose. Report in `coachreg-task8-report.md`; wait for `coachreg-task8-review.md`. Post a `coachreg-task8-question.md` if anything is unclear — I am watching for it.

**Branch state first:** `feat/coach-self-registration` was rebased onto `main` and force-pushed today (tip `13138f70` at the time of writing). The migration ledger was reconciled in #117, and the coach-reg migrations are now `20261201170000_coach_self_registration.sql` and `20261201170100_coach_registration_auth_state.sql`. **Do not touch `supabase/migrations/`.** The SOT library is the authority on policy; update it in this same change.

## Why
The signed purpose only stops a user from turning their own emailed sign-in link into a password set. Possession of the emailed link is already the boundary for any reset, and whoever holds it can verify it against Supabase directly, so the purpose adds no real boundary. The key itself grants nothing if stolen, but it is one more secret to manage, and an unset, mismatched, or rotated key silently disables resets. R8 still stands: the flag is never set from the callback destination or a PKCE code exchange.

## Code changes
1. **Delete** `lib/coach-registration/recovery-purpose.ts` and `lib/coach-registration/recovery-purpose.test.ts`.
2. **`app/api/auth/forgot-password/route.ts`:** stop issuing a purpose. Keep the server route, the zod validation, and the uniform `202 { ok: true }` response for every valid address (no account-existence disclosure). The redirect becomes `<origin>/auth/callback?next=/auth/set-password` only. Remove the "Password recovery is unavailable" branch.
3. **`app/auth/callback/route.ts`:** remove the `recovery-purpose` import, the `purpose` query param, the missing-purpose guard before `verifyOtp`, and the `verifyRecoveryPurpose` check. Recovery is authorized by a successful `verifyOtp({ type: 'recovery', token_hash })` alone: on success set `must_change_password` through the service role and redirect to `/auth/set-password`; if the metadata update fails, end the local session and redirect to login (unchanged). Everything else in the callback is unchanged.
4. **Leave alone** the unrelated `purpose` fields: `purpose: 'coach_registration'` in the email-validation route and page, and the audit-log `purpose` strings.

## Tests (Vitest)
- `app/auth/callback/route.test.ts`: drop the signing-key env stub and the purpose-specific cases. Keep/adjust: verified recovery (no purpose param) sets the flag and redirects to `/auth/set-password`; a failed recovery verify redirects to login; a failed metadata update ends the session; registration and ordinary sign-in paths unchanged; a PKCE `code` exchange never sets the flag.
- `app/api/auth/forgot-password/route.test.ts`: assert `resetPasswordForEmail` receives a `redirectTo` whose only query param is `next=/auth/set-password` (no `purpose`), with no signing-key env; uniform 202 for valid, unknown, and Auth-error cases; 400 for invalid input.
- Confirm nothing references `recovery-purpose` or `AUTH_RECOVERY_SIGNING_KEY` afterwards (`grep`).

## SOT and design updates (same commit)
- `docs/source-of-truth/architecture/authentication-standards.md`: rewrite the self-service recovery steps without the signed purpose; remove the `AUTH_RECOVERY_SIGNING_KEY` row from the environment table; bump the `Last verified` footer.
- `docs/source-of-truth/operations/coach-self-registration-deploy-runbook.md`: remove step 5 (signing key) and renumber the later steps and every cross-reference to them (the intro's "steps 3–6 … step 8", and any in-text mentions); remove purpose/signing-key wording from the allow-list paragraph, the email-template paragraph, the staging checks, and the closing paragraph; update the footer note. **Do not change the three email template bodies** — they are already set in Supabase and do not mention the purpose.
- `docs/source-of-truth/operations/README.md`: drop "signing-key" from the runbook's row.
- `docs/superpowers/specs/2026-11-30-coach-self-registration-design.md` §10: add this entry after R8 (before the closing "§7 is superseded" line), verbatim:

  > - **R9 — Signed recovery purpose removed (2026-12-01, Scott's ruling).** Task 6 added an HMAC-signed, origin- and email-bound purpose (`AUTH_RECOVERY_SIGNING_KEY`) that the callback required before setting `must_change_password` on recovery. Review found it defends only a user converting their own emailed sign-in link into a password set. Possession of the emailed link is already the boundary for any reset, and anyone holding it can verify it against Supabase directly. A stolen key grants nothing by itself, but the key added a secret to manage and a silent failure mode (an unset or mismatched key disables resets). Removed: recovery is authorized by a successful `verifyOtp({ type: 'recovery', token_hash })` alone. R8's rule stands: the flag is never set from the callback destination or a PKCE code exchange.

## Guardrails
- `getUser()` for authz; no PII, password, or env-var names in logs or errors; no new env vars.

## Verification split
Codex: `pnpm test:unit` (changed tests green; full-suite delta only the 9 known `competitor-announcement` failures) and `pnpm lint` on changed files. Claude: audits the diff, re-runs the tests, and checks the PR's Vercel and Supabase checks.

## Reporting
Write `coachreg-task8-report.md` (STATUS / Files / Commit / Verification / Notes). Commit on `feat/coach-self-registration` with `refactor(auth): remove signed recovery purpose and its signing key`, put the hash in the report, then wait for `coachreg-task8-review.md`.
