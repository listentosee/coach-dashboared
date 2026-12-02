# Operations

Runbooks for running, deploying, and maintaining the system.

## Files

| File | Purpose | Last verified |
|---|---|---|
| [db-migration-runbook.md](./db-migration-runbook.md) | Canonical database migration workflow (preview branch, then production on merge) | ✏️ 2026-12-01 — Rewritten. Migrations are applied to production by the Supabase GitHub integration on merge; manual applies are prohibited. Added version rules, manual-change recovery, troubleshooting, and the 2026-12-01 ledger reconciliation (PR #117). Documents replay grants and preview checks for team-image sessions. Environment-variable section not re-verified. |
| [github-workflow-guide.md](./github-workflow-guide.md) | Branching, PR, and preview-environment workflow | ✏️ 2026-12-01 — Corrected the merge-PR step: production migrations are applied automatically on merge (the 2026-05-03 statement that they are not was wrong). Remainder as verified 2026-05-03. |
| [student-archive-runbook.md](./student-archive-runbook.md) | Season-end student data archive procedure | 2026-12-01 — Existing archive contract verified after the P9 guard on a local migration replay. |
| [job-processor.md](./job-processor.md) | Background job processor, scheduler, queue, and handlers | ✏️ 2026-12-01 — Admin queue diagnostics and pause control use a verified admin session. Cron requires its configured bearer credential. The runner claims jobs only on an explicitly enabled queue. Replay provisions the worker-readable pause singleton. P9 verified the coach-scoped onboarding queue and worker disclosure. |
| [job-queue-playbook.md](./job-queue-playbook.md) | Background job queue operations (admin-facing) | ✏️ 2026-12-01 — Verified session-gated queue monitoring and singleton pause/resume, including migration replay that preserves a saved pause. Resume processing before manual or scheduled runs. |
| [staging-environment.md](./staging-environment.md) | Persistent staging database branch, staging app, separate staging token issuers, and how to create, update and remove staging | Added 2026-12-01 when staging was set up for service-role removal Phase 2. |
| [coach-self-registration-deploy-runbook.md](./coach-self-registration-deploy-runbook.md) | Rollout steps for coach self-registration and self-service password recovery | ✏️ 2026-12-01 — Merge deploys the app and both migrations together. Lists Auth URLs, email templates, SMTP, and staging checks. |

## Archived from this bucket

- `supabase-cron-spec.md` (Era 2 pg_cron + Edge Function design, never fully shipped) → moved to [`docs/operations/historical-supabase-cron-spec.md`](../../operations/historical-supabase-cron-spec.md)
- `vercel-job-processing-setup.md` → renamed in place to `job-processor.md` and rewritten as the comprehensive architectural spec
