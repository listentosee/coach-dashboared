# Coach Self-Registration Task 2 report

STATUS: DONE

Files: `app/api/admin/create-admin/route.ts`, `app/api/admin/create-admin/route.test.ts`.

Commit: `616bc6d6` — fix(admin): create-admin upserts role after hardened trigger, on `feat/coach-self-registration`.

Verification:

- `pnpm test:unit app/api/admin/create-admin/route.test.ts` — before implementation, the simulated existing profile produced a 500 and the upsert was missing. After implementation, all 4 tests passed.
- `pnpm test:unit` — 96 passed and 9 failed. The failures match the seven existing recipient-resolution mocks and two existing announcement-dispatch mocks.
- Focused ESLint was clean for both changed files. `pnpm lint` still reports the existing `react/display-name` error in `game-platform-roster-table.tsx` and three hook warnings in `job-queue-table.tsx`, `challenges-table.tsx`, and `use-coach-composer.ts`.

Notes/Questions: The production route diff only changes the profiles write to an upsert on `id`. The regression test models a trigger-created profile collision, checks every field in the upsert and both key gates, and verifies user deletion if the upsert fails. This route change is committed and tested locally. Its production deployment remains the prerequisite for applying Task 1's trigger migration.
