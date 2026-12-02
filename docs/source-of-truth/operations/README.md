# Operations

Runbooks for running, deploying, and maintaining the system.

## Files

| File | Purpose | Last verified |
|---|---|---|
| [db-migration-runbook.md](./db-migration-runbook.md) | Canonical database migration workflow (preview branch, then production on merge) | ✏️ 2026-12-02 — Added the signed-out privilege drift check and its CI replay (B3x). Earlier: Rewritten. Migrations are applied to production by the Supabase GitHub integration on merge; manual applies are prohibited. Added version rules, manual-change recovery, troubleshooting, and the 2026-12-01 ledger reconciliation (PR #117). Documents replay grants and preview checks for team-image sessions. 2026-12-01: documented the reconnected Vercel integration targets. 2026-12-01: documented the scoped role render, catalog drift and local replay. 2026-12-02 recorded the B1 direct-cutover catalog and credential checks. B2 documents the named reader migration and enrollment prerequisites. B3a adds the versioned active grant renderer and exact catalog comparison. |
| [github-workflow-guide.md](./github-workflow-guide.md) | Branching, PR, and preview-environment workflow | ✏️ 2026-12-01 — Corrected the merge-PR step: production migrations are applied automatically on merge (the 2026-05-03 statement that they are not was wrong). Remainder as verified 2026-05-03. 2026-12-01: updated Vercel and local application environment setup. |
| [student-archive-runbook.md](./student-archive-runbook.md) | Season-end student data archive procedure | 2026-12-01 — Existing archive contract verified after the P9 guard on a local migration replay. |
| [job-processor.md](./job-processor.md) | Background job processor, scheduler, queue, and handlers | ✏️ 2026-12-01 — Admin queue diagnostics and pause control use a verified admin session. Cron requires its configured bearer credential. The runner claims jobs only on an explicitly enabled queue. Replay provisions the worker-readable pause singleton. P9 verified the coach-scoped onboarding queue and worker disclosure. 2026-12-01: updated the current application environment names. 2026-12-01: verified the role-only migration grants no scoped queue access. B2 documents the Vault-backed scheduler receiver and retry behavior. B3a verifies pause, claim, attempt-bound settlement, and source-scoped run diagnostics. B3c verifies the scoped enqueue commands and permission failures on local fixtures. |
| [job-queue-playbook.md](./job-queue-playbook.md) | Background job queue operations (admin-facing) | ✏️ 2026-12-01 — Verified session-gated queue monitoring and singleton pause/resume, including migration replay that preserves a saved pause. Resume processing before manual or scheduled runs. |
| [coach-self-registration-deploy-runbook.md](./coach-self-registration-deploy-runbook.md) | Rollout steps for coach self-registration and self-service password recovery | ✏️ 2026-12-01 — Merge deploys the app and both migrations together. Lists Auth URLs, email templates, SMTP, and staging checks. 2026-12-02 checked the template markup and confirmation route locally. Includes the hosted cutover steps. 2026-12-02 added Turnstile configuration, hosted rollout checks, and rollback. 2026-12-02 documented the confirmation button and the staged and hosted checks. |

## Archived from this bucket

- `supabase-cron-spec.md` (Era 2 pg_cron + Edge Function design, never fully shipped) → moved to [`docs/operations/historical-supabase-cron-spec.md`](../../operations/historical-supabase-cron-spec.md)
- `vercel-job-processing-setup.md` → renamed in place to `job-processor.md` and rewritten as the comprehensive architectural spec
