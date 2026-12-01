# Task 3 report

STATUS: DONE

Files: `supabase/migrations/20261130000200_archive_reporting_rpcs.sql`, `supabase/migrations/__tests__/20261130000200_archive_reporting.assert.sql`

Commit: `cd01f4a0` — feat(archive): add admin-only archive reporting RPCs

Verification: pending — Claude branch run. PostgreSQL parsing passed for all three reporting RPCs and two assertion blocks. Static checks verified the live `is_admin(auth.uid())` gate in each RPC, privileges, fixture rollback, and summary counts for all 11 mirror tables. `git show --check HEAD` passed. Vitest matched the existing baseline with 80 passes and 9 announcement-mock failures.

Notes/Questions: The self-contained test seeds two synthetic snapshots and uses the actual `authenticated` role with admin and non-admin JWT claims. It rolls back the fixtures. Search uses case-insensitive literal substrings and caps responses at 100 rows, including when the query is blank. Team names are joined by both snapshot and competitor ID. Summary rollups group missing values under `unknown`. Please apply and run the assertion on the dev branch.
