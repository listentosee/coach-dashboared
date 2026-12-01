# Task 4 report

STATUS: DONE

Files: `app/api/admin/archive/run-season/route.ts`, `app/api/admin/archive/run-season/route.test.ts`

Commit: `71d169cf` — feat(archive): admin run-season route gated by stored key

Verification:

- `pnpm test:unit app/api/admin/archive/run-season/route.test.ts` — confirmed the expected pre-implementation missing-module failure, then 12 passed (12) with the route present.
- `pnpm exec eslint app/api/admin/archive/run-season/route.ts app/api/admin/archive/run-season/route.test.ts --max-warnings=0` — clean.
- `pnpm lint` — exit 1 with one existing `react/display-name` error in `game-platform-roster-table.tsx` and three existing hook warnings in `job-queue-table.tsx`, `challenges-table.tsx`, and `use-coach-composer.ts`. Those files match main.
- `pnpm test:unit` — 92 passed, 9 failed. All 12 new cases passed. Failures match the existing seven recipient-resolution mocks and two dispatch mocks.
- `pnpm exec tsc -p . --noEmit --incremental false` — 156 diagnostics and none in the two Task 4 files. `git show --check HEAD` passed.

Notes/Questions: The cookie-bound auth and profile-role check mirror `admin/context` and `admin/reset-coach-password`. The stored hash is checked with equal-length digest buffers. Vitest executes the real route with mocked Supabase factories. The RPC runs before the audit write as assigned. If PostgREST reports an audit insert error after RPC success, the route returns a distinct sanitized error that states the archive request completed. The audit row and the RPC are separate calls.
