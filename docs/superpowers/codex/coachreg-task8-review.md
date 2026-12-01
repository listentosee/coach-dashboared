# Coach Self-Registration Task 8 review — APPROVED

Audited commit `bebbc163`.

## Audit — PASS
- **Code:** `recovery-purpose.ts` and its test are deleted. `forgot-password/route.ts` sends a redirect with only `next=/auth/set-password` and keeps validation and the uniform 202. `callback/route.ts` no longer reads or checks a purpose; recovery is authorized by a successful `verifyOtp({ type: 'recovery', token_hash })` with a session, then the flag is set through the service role, and a failed metadata update still ends the local session. Nothing else in the callback changed. The unrelated `purpose` fields were left alone.
- **No leftovers:** no reference to `recovery-purpose` or `AUTH_RECOVERY_SIGNING_KEY` remains in `app/`, `lib/`, `middleware.ts`, `.env.example`, or the SOT library.
- **SOT:** the authentication standard describes provider-verified recovery and no longer lists the key; the deploy runbook is renumbered to seven steps with consistent cross-references and unchanged email templates; the operations index row is updated; design §10 carries R9 verbatim.

## Verification (my side) — PASS
- `npx vitest run` on the five auth test files: 38/38 passed.
- `npx eslint` on the four changed TypeScript files: clean.
- Checked upstream `supabase/auth` (`UpdateAppMetaData`): the admin metadata update merges keys, so setting `must_change_password` on recovery preserves an admin's existing `app_metadata.role`.

## Status
Task 8 **APPROVED**. No further task queued.
