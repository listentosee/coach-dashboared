# Coach Self-Registration — Task 4 report

**STATUS:** Committed on `feat/coach-self-registration`. Ready for your review. Deployment is gated on the assembled branch, the Auth prerequisites below, and Task 6 recovery-purpose verification.

**Commit:** `506e778a` — feat(auth): OTP coach self-registration + finalize via update + monday upsert.

## Files

- `app/auth/register/page.tsx` and unit tests: Fillout fields, conditional alternate mailing address, experience validation, scoped email precheck, OTP with identity/registration metadata, and check-email confirmation.
- `supabase/migrations/20261201000000_coach_registration_auth_state.sql` and assertion: a `BEFORE INSERT` trigger on `auth.users` writes exactly `coach_registration_pending: true` and `must_change_password: true` into server-owned `raw_app_meta_data` on new unconfirmed, non-invited email accounts with registration form metadata. It retains provider keys and has no update trigger or callable client grant. Putting the password gate on the insert covers every OTP verification path. Supabase Auth reloads the inserted user after signup, so it sees the trigger changes. [Supabase Auth signup source](https://github.com/supabase/auth/blob/master/internal/api/signup.go#L357-L378)
- `app/auth/callback/route.ts` and tests: a successfully exchanged, email-confirmed user with both Auth flags routes to `/auth/set-password?new=1`. No callback query or PKCE exchange authorizes setting the flag. The interim recovery path requires successful provider verification of a typed recovery token hash before the Auth admin metadata patch. If the patch fails the callback ends that local session. Task 6 still needs its signed purpose check, since GoTrue verifies magic-link and recovery tokens against the same class. [Supabase Auth token verification source](https://github.com/supabase/auth/blob/master/internal/api/verify.go#L612-L624)
- `app/api/validation/email/route.ts` and tests: the new precheck tolerates the same unconfirmed, Auth-marked signup so the coach can resend. Other profile and competitor conflicts return a generic 409 for this flow.
- `app/api/coaches/register/route.ts` and tests: verifies the session, profile coach role, trusted pending marker, confirmed email, and saved password. It updates the trigger-created profile, preserves the IE default, and ignores the caller’s own profile in the global uniqueness check. Monday matches by verified Auth email and writes back its returned ID. MetaCTF provisions on provider 404, keeps its disclosure audit, and saves mapping and sync data. Each call logs a finalize attempt. Successful enabled integrations clear the pending marker. Failures leave the signup eligible to retry and let the coach access the dashboard.
- Set-password, sign-in, and shared finalize helper: with `new=1`, the password page calls finalize after a usable session and continues on a failure or timeout. The manual sign-in fallback resumes finalize only for a marked registration whose password has been saved. Ordinary reset and ordinary sign-in keep their existing flow.
- Removed raw provider-response and diagnostic logging from the Monday client construction/mapping path used by finalize.

## Verification

- Focused Vitest run passed all 43 tests across 7 files.
- Full unit suite: 151 passed, 9 known baseline failures in the two competitor announcement suites. No Task 4 failures.
- Whole-repo lint reported the existing one display-name error and three hook warnings, all outside changed files. TypeScript reported 156 baseline diagnostics and no diagnostics in Task 4 files. Diff whitespace check passed.
- SQL assertions failed as expected before the migration and passed after it on an isolated temporary PostgreSQL 14 instance with a minimal synthetic Auth schema and fixture rows. Please verify the migration and assertion against the actual Supabase Auth schema on the dev branch. No hosted migration or configuration was applied.

## Notes and Task 7 prerequisites

- The live form has no school name. Profiles leave it blank, the Monday upsert omits its school column when blank, and MetaCTF retains the existing `Unknown School` fallback. Organization type stays on the profile without overwriting an existing Monday school name. Verify international phone rendering against the real Monday board, since the Task 5 Monday formatter currently defaults the country field to US.
- After the admin upsert is shipped, apply the pending Task 1 profile migration and Task 4 Auth marker migration before exposing the registration flow. Keep Auth email confirmation enabled. Apply the callback allow-list to the production and approved preview/localhost origins. Set the signup confirmation and recovery templates to send token hashes and types for cross-device use. The trusted signup marker also supports the existing same-browser PKCE code route. The recovery template must forward the signed purpose from Task 6.
- Staging end-to-end checks still needed: real Auth confirmation/recovery emails, initial and fallback password setup, and live Monday and MetaCTF behavior with synthetic fixtures.
