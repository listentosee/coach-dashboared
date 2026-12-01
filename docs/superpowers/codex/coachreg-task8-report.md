# Coach Self-Registration — Task 8 report

**STATUS:** Committed on `feat/coach-self-registration`. Ready for review.

**Commit:** `bebbc163` — refactor(auth): remove signed recovery purpose and its signing key.

## Files

- `app/api/auth/forgot-password/route.ts` and tests: the redirect contains only `next=/auth/set-password`. Email validation and the uniform 202 remain.
- `app/auth/callback/route.ts` and tests: the recovery flag requires a successful provider `verifyOtp({ type: 'recovery', token_hash })` with a session. A failed Auth metadata update ends the local session. The tests cover ordinary OTP sign-in, PKCE, failed recovery verification, and triggered registration.
- Removed both `lib/coach-registration/recovery-purpose*` files. The registration email-precheck purpose and audit-log purpose fields are unrelated and were left alone.
- Updated the authentication standard, operations index, and seven-step deployment runbook. Added Scott’s R9 verbatim to design §10 after R8.

## Verification and notes

- All 19 changed route tests passed in the full unit run. `pnpm test:unit` reported 159 passing and the same nine baseline competitor announcement failures.
- ESLint passed for all changed TypeScript files. Diff whitespace and staged checks passed.
- No removed signer references remain in application code, Supabase files, or the source-of-truth docs. The decision and older collaboration records retain historical references.
- Verified the installed template examples are byte-for-byte unchanged and the two current migration links are unchanged. No Supabase migrations, hosted templates, environment configuration, or deployment actions were touched.
