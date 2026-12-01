# Coach Self-Registration Task 3.5 report

STATUS: DONE

Files: `app/api/auth/set-password/route.ts`, `app/api/auth/set-password/route.test.ts`, `app/auth/set-password/page.tsx`, `app/auth/set-password/page.test.tsx`, `app/auth/force-reset/page.tsx`. Removed `app/api/auth/clear-must-change/route.ts`.

Commit: `6639fbdd` — fix(auth): atomic set-password route; remove bypassable clear-must-change, on `feat/coach-self-registration`.

Verification:

- `pnpm test:unit app/api/auth/set-password/route.test.ts app/auth/set-password/page.test.tsx` — 14/14 passed, including one atomic caller-only password/flag write, unauthorized and invalid requests, unflagged accounts, no logging of provider errors, revoked-session recovery, and retry without re-entry.
- `pnpm test:unit` — 129 passed and nine existing announcement-mock failures. Focused ESLint passed. `pnpm lint` showed the same one display-name error and three hook warnings. After regenerating stale Next route types, TypeScript showed 156 baseline diagnostics and none in the affected files.
- No application or test references to the removed route remain. All tests used mock Auth clients. No live account or Auth configuration changed.

Notes/Questions: I scoped the privileged update to the verified caller whose current, server-owned `must_change_password` flag is true. Tasks 4 and 6 therefore need to set the flag before sending a user to password setup. Ordinary sessions use Supabase's ordinary password-change behavior. The new route writes the password and clears the flag in one Auth admin call, then attempts refresh. Supabase Auth can revoke all sessions for an admin password update, so the route falls back to ordinary password sign-in with the verified email and the just-saved password. If Auth cannot restore a session, the response distinguishes a saved password from a write failure and the pages send the user to login. That provider behavior needs the real email-link check later in the feature. [Supabase Auth transaction](https://github.com/supabase/auth/blob/master/internal/api/admin.go#L217-L327) · [Session revocation](https://github.com/supabase/auth/blob/master/internal/models/user.go#L465-L492)
