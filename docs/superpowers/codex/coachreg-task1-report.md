# Coach Self-Registration Task 1 report

STATUS: DONE

Files: `supabase/migrations/20261130000400_coach_self_registration.sql`, `supabase/migrations/__tests__/20261130000400_coach_self_registration.assert.sql`.

Commit: `de1f5b5b` — fix(auth): reserve coach Monday IDs for server write-back. Base implementation: `2b4c44a9`. Branch: `feat/coach-self-registration`.

Verification: Fable approved the revision after the assertions passed on an aligned Supabase dev branch. See `coachreg-task1-review.md`. I compared the migration with the live `handle_new_user()` definition and actual AFTER INSERT trigger. PostgreSQL parsed both SQL files and their PL/pgSQL bodies. Static checks confirmed additive/idempotent columns, server-owned role and approval, sanitized trigger warnings, and fixture rollback. `git show --check HEAD` passed. `pnpm test:unit` had 92 passes and the same nine baseline announcement-mock failures.

Notes/Questions: **Task 2's create-admin upsert must ship before this migration reaches production.** The trigger creates coach profiles irrespective of the supplied role. It retains the email-based coach link and both exception handlers, and warnings include SQLSTATE only. The review fix assigns `NULL` to the Monday ID for each new profile and removes it from the conflict update to preserve any server-written ID. The synthetic dev-branch cases covered forced coach role, server approval despite false metadata, independently missing and blank Monday IDs, a nonblank client Monday ID, and the two registration fields.
