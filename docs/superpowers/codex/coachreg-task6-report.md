# Coach Self-Registration — Task 6 report

**STATUS:** Committed on `feat/coach-self-registration`. Ready for review.

**Commit:** `76fe542a` — feat(auth): self-service forgot-password + login links.

## Files

- `app/auth/forgot-password/page.tsx` and tests: email-format validation, neutral confirmation, and a return link matching the sign-in page. Successful, unknown, and failed reset requests show the same confirmation.
- `app/auth/login/page.tsx` and tests: adds **Forgot password?** alongside the existing registration link.
- `app/api/auth/forgot-password/route.ts` and tests: calls Supabase's `resetPasswordForEmail` on the server so it can put the signed value in the emailed redirect. Every valid submission returns the same 202 and body. The response contains neither the email nor the link/marker.
- `lib/coach-registration/recovery-purpose.ts` and tests: server-only Node HMAC-SHA256, random nonce, one-hour expiry, and binding to normalized email and dashboard origin. The token contains no plaintext email. Missing signing configuration fails closed.
- `app/auth/callback/route.ts` and tests: requires both successful provider verification of the recovery token hash and a valid app-issued purpose for the verified account and origin before setting the password-required flag. Missing purpose prevents the OTP exchange. A mismatched purpose ends the newly verified local session. Signup, ordinary sign-in, and the existing admin temporary-password fallback use their existing paths.

## Verification

- Focused Vitest run: **46 passed** across seven recovery, callback, login and password files.
- Full `pnpm test:unit`: **163 passed**, with the same nine baseline failures in the two competitor announcement suites.
- Focused ESLint and whitespace checks passed. Repo lint still reports its existing one display-name error and three hook warnings. TypeScript reported 156 baseline diagnostics and none in the changed files.
- Auth email delivery, template rendering and real link redemption remain staging checks. No hosted configuration or deployment was performed.

## Notes for Task 7

- Install the optional hardening's `AUTH_RECOVERY_SIGNING_KEY` as a server-only secret, generated with at least 32 random bytes, in every participating preview and production environment. Issuance and callback validation require the same key on a given origin. Rotation invalidates outstanding links.
- The Supabase recovery template must point at the per-request `RedirectTo` with the already-embedded `next` and `purpose`, then append the provider hash and typed recovery mode. Candidate template: `<a href="{{ .RedirectTo }}&amp;token_hash={{ .TokenHash }}&amp;type=recovery">Reset password</a>`. Verify the rendered href on staging, especially that the origin and purpose survive. `ConfirmationURL` redirects with an Auth code rather than forwarding the required provider token hash. [Supabase Email Templates](https://supabase.com/docs/guides/auth/auth-email-templates)
- Verify the hosted redirect rules accept the callback with its full encoded query string on approved preview and localhost origins. GoTrue can fall back to Site URL when the requested redirect is unavailable, which loses the purpose. Keep the signup confirmation template and production allow-list requirements from Task 4. [Supabase redirect URL guide](https://supabase.com/docs/guides/auth/redirect-urls)
