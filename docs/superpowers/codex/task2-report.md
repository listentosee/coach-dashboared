# Task 2 report

STATUS: DONE

Files: `supabase/migrations/20261130000100_run_season_archive_fn.sql`, `supabase/migrations/__tests__/20261130000100_run_season_archive.assert.sql`

Commit: `8406e7e8` — feat(archive): add run_season_archive sweep function (dry-run + atomic move)

Verification: pending — Claude branch run. PostgreSQL parsing passed for both files, including their PL/pgSQL bodies. Verified all 11 insertion projections against Task 1 and confirmed the deletion order against the live FK metadata. `git show --check HEAD` passed. Vitest repeated the Task 1 baseline of 80 passes and 9 pre-existing announcement-mock failures.

Notes/Questions: Survey counts, copy, and deletion use `type = 'competitor'`, preserving coach surveys and still capturing competitor surveys with cleared FKs. The live counts were 92 competitor and 13 coach surveys. The requested full reset of soft-linked history remains in place. The live history aggregates found no rows linked to coach profiles in either history table. Only explicit `false` enables the sweep, and the test covers omitted and null inputs. The synthetic test expects a schema-only branch and rolls back its fixture and snapshot. Task 3 will need a separate reporting fixture. Please execute the Task 1 and Task 2 assertions on the branch.
