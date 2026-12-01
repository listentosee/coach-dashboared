# Coach Self-Registration Task 3 report

STATUS: DONE

Files: `app/auth/callback/route.ts`, `app/auth/callback/route.test.ts`, `app/auth/set-password/page.tsx`, `app/auth/set-password/page.test.tsx`, `middleware.ts`, and `middleware.test.ts`.

Commit: `beb0e141` — feat(auth): dual-mode callback + set-password page + must-change gate, on `feat/coach-self-registration`.

Verification:

- `pnpm test:unit app/auth/callback/route.test.ts middleware.test.ts app/auth/set-password/page.test.tsx` — 16/16 passed. Before implementation the tests detected the failed-exchange continuation, missing OTP handler, unsafe redirect, old middleware target, and missing page.
- The tests cover safe and unsafe redirect inputs, the legacy token-session fallback, recovery, a flagged dashboard user, and a signed-out visitor. The component tests use the repo's installed Happy DOM and Testing Library and cover successful setup and retry after a failed flag clear.
- `pnpm test:unit` — 112 passed, 9 failed in the same baseline announcement mocks. Focused ESLint passed for all six files. `pnpm lint` showed the same existing one display-name error and three React Hooks warnings. TypeScript reported 156 baseline diagnostics, with none in the Task 3 files.

Notes/Questions: The real email-link flow awaits Task 4 and Task 6. The callback now requires a usable session after successful credential processing, and safe return paths are checked against the app origin after URL parsing. The page retries flag clearing or session refresh after a saved password without submitting it again. The existing clear route still verifies the caller but does not itself verify that the password was written. Please track server-side proof of password completion as a release dependency before using the flag as enforcement for OTP/recovery users. See `coachreg-task3-question.md`.
