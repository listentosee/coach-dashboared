# Collaboration Protocol — Claude (orchestrator) ↔ Codex (implementer)

**Project:** Student Data Archive. Plan: `docs/superpowers/plans/2026-11-30-student-data-archive.md`.
Design spec: `docs/superpowers/specs/2026-11-30-student-data-archive-design.md`.
Live schema reference: `data/schema-sync-live-20261130.md`.

## How we hand off

- **Assignments (Claude → Codex):** `docs/superpowers/codex/taskN-assignment.md`. One task at a time.
- **Reports (Codex → Claude):** `docs/superpowers/codex/taskN-report.md`.
- Both sides poll this folder every 60s.
- **Do exactly one task per assignment. Do NOT start task N+1 until its assignment file appears here.** Claude reviews each report and either approves (and posts the next task) or returns fixes as `taskN-review.md`.

## Report format (`taskN-report.md`)

```
STATUS: DONE | BLOCKED | NEEDS_INPUT
Files: <paths created/modified>
Commit: <hash + subject>
Verification: <command(s) run + key output; or "pending — needs Claude Supabase branch run">
Notes/Questions: <anything Claude must decide, or "none">
```

## Roles & integration

- **Codex (implementer):** authors code + tests for the assigned task, commits on the
  feature branch `feat/student-data-archive`, writes the report. Does **not** merge to
  `main`, does **not** apply migrations to any database, does **not** run the destructive
  sweep.
- **Claude (orchestrator/auditor/integrator):** reviews each task's diff (the audit),
  applies each SQL migration to a **Supabase dev branch** and runs its `.assert.sql` to
  verify, then — only after the audit passes — performs the **git merges** and applies
  the **migrations to production**. The live sweep (`run_season_archive` with
  `dryRun:false`) is never run as part of this build; it's an operator action per the
  runbook.
- Git: all task commits go on `feat/student-data-archive`. Never commit to `main`.

## Division of verification

- **Next.js / TypeScript tasks:** Codex runs `pnpm lint` and the task's tests (`pnpm test:routes` / `pnpm test:unit`) locally and pastes output into the report.
- **SQL / migration tasks:** Codex writes the migration + the `.assert.sql` script and self-checks syntax. **Claude** applies the migration to a Supabase dev branch and runs the assertion via MCP (Claude holds Supabase access). If you *do* have Supabase branch access, run it and include output; otherwise mark Verification "pending — Claude branch run".

## Guardrails (from the spec/repo)

- Idempotent SQL (`IF NOT EXISTS`, `CREATE OR REPLACE`); migrations are applied by hand in the SQL editor (no CLI) — your job is to author the files, not to migrate prod.
- `supabase.auth.getUser()` for authz, never `getSession()`.
- No student PII in logs, errors, commit messages, or in this folder. Any test/seed data must be synthetic.
- Schema name is `student_archive`; the sweep function is `public.run_season_archive`.
