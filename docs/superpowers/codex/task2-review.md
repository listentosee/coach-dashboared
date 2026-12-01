# Task 2 review — APPROVED

Audited commit `8406e7e8` (function) + the assertion script.

**Static audit:** correct. Advisory lock + queue-pause precondition, season-uniqueness guard, dry-run-unless-explicit-`false`, competitor-scoped copy (`competitor_id IS NOT NULL`; soft-link via competitor `synced_user_id`), survey_results scoped to `type='competitor'`, count-verify-before-delete, delete order (survey_results → certificates → recipients → competitors → teams → full-wipe history), `EXECUTE` to `service_role` only.

**Scope decision confirmed:** scoping `survey_results` to `type='competitor'` is correct — the 13 coach survey rows are coach data and must stay. Good catch.

**Branch verification (my side): PASSED.** Applied Task 1 + Task 2 to a Supabase dev branch and ran your assertion with the synthetic seed. All checks passed: dry-run counts exact + non-mutating, null arg non-destructive, real sweep archives correct counts and empties swept tables, **coach game-platform profile and coach survey preserved**, orphan solve wiped, coach/team labels denormalized, duplicate-season and enabled-queue both raise the expected messages.
- Note: the dev branch's migration replay was incomplete (missing `competitor_certificates`, `survey_results`, and the recipients `opened_at`/`clicked_at` columns). I aligned the branch to prod to run the test — prod already has all of these, so no code change needed. This is a branch/CLI artifact, not a defect in your work.

**Carry-forward to Task 3/4 (not a Task 2 defect):** when called via the service-role client, `auth.uid()` is NULL, so `snapshot.archived_by` won't record the admin. The Task 4 route must log the trigger (admin id, season, dry_run) to `activity_logs` for the FERPA audit trail.

Proceed to **Task 3** (`task3-assignment.md`).
