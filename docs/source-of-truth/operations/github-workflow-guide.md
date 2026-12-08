# GitHub Change Management Workflow Guide

> **Current practice (2026-12-08):** feature branch → pull request → Vercel preview deployment and CI checks → squash-merge to `main`. Merging deploys the app and applies the pull request's pending migrations to production. **This project does not use the Supabase CLI or a local Supabase stack** (owner's ruling, 2026-12-08). Database changes are verified by the disposable PostgreSQL replay in [`db-migration-runbook.md`](./db-migration-runbook.md#2-verify-before-merge), which is the authority for everything about migrations.

---

## What is connected

- **GitHub → Vercel.** Every pull request gets a preview deployment. `main` deploys to production (`coach.cyber-guild.org`).
- **GitHub → Supabase.** Automatic branching is off (2026-12-06): a pull request creates no Supabase database. **Deploy to production** is on: merging into `main` applies pending files in `supabase/migrations/` to the production project.
- **Vercel ↔ Supabase.** The integration supplies the `DB_` environment variables. See the [environment targets](./db-migration-runbook.md#2-configure-vercel). Never uninstall or disconnect this integration without the owner.

---

## Workflow

### 1. Branch

```bash
git checkout -b <type>/<short-name>
```

Never commit to `main`.

### 2. Change the code

- Unit tests mock Supabase, Auth and every provider: `pnpm test:unit`.
- A schema change is a hand-written SQL file in `supabase/migrations/`, named and ordered as the [runbook](./db-migration-runbook.md#1-author-a-migration) says, with an assertion script in `supabase/migrations/__tests__/` for a risky change. Do not make schema changes in a dashboard or a local Studio and capture them afterwards.

### 3. Check before pushing

```bash
pnpm lint
pnpm test:unit
pnpm db:roles:check
pnpm db:roles:anon:replay   # when the branch adds or changes a migration; needs Docker only
vercel build
```

The replay applies every migration to a throwaway PostgreSQL container. It has no Supabase Auth, Storage, Realtime or Data API. A claim about any of those is checked against the hosted project, as the [runbook](./db-migration-runbook.md#2-verify-before-merge) describes.

### 4. Open the pull request

- **Vercel** builds a preview deployment. It reads the production Supabase project with public keys only.
- **CI** runs the **verify** job (role checks and the migration replay) and the pattern lint.
- **Supabase** creates nothing.

Say in the pull request when it contains a migration: merging it is a production schema change.

### 5. Merge

Use **Squash and merge**. The owner's go-ahead is required for a pull request that contains a migration.

- **Vercel** deploys `main` to production.
- **Supabase** applies the pending migrations to production.

Never apply the same SQL to production by hand; see [Never change production by hand](./db-migration-runbook.md#4-never-change-production-by-hand).

### 6. After the merge

1. Confirm the new versions are in production's ledger (query in the [runbook](./db-migration-runbook.md#3-release-to-production)).
2. Run the production check the change calls for, with synthetic accounts.
3. Put the main checkout back on `main`, pull, and delete the feature branch and its worktree (a squash merge needs `git branch -D`).

---

## Safeguards

- Never push to `main`.
- Never use the Supabase CLI or start a local Supabase stack.
- Never create a hosted Supabase branch without the owner's agreement (billed hourly); delete it the same day.
- Never apply a repository migration to production by hand.
- `supabase/seed.sql` and every test fixture hold synthetic data only (FERPA).
- `.env` and `.env.local` are gitignored. Production and preview secrets live in Vercel's environment settings.

---

## Troubleshooting

| Symptom | Where to look |
|---|---|
| **verify** is red on the pull request | The job log names the migration or assertion that failed. Reproduce with `pnpm db:roles:anon:replay`. |
| Production deployment fails after a merge | Supabase dashboard → Branches → main, then the [runbook's troubleshooting table](./db-migration-runbook.md#5-troubleshooting). |
| Two open pull requests both add a migration | The later one to merge needs a version after the first one's. Re-version it before merging. |

---

**Last verified:** 2026-12-08: rewritten against the repository at `da5d3d5` (`package.json` scripts, `.github/workflows/`, the migration runbook). Before that, 2026-12-06: automatic branching off; the Supabase branch list shows only `main`. Before that, 2026-12-01 against commit `2579184a` (migration statements only; the rest stands as verified 2026-05-03 against `84d367e8`). The application environment names were verified on 2026-12-01 against the cutover source.
**Notes (2026-12-08):** Rewrote the guide. It still described a Supabase CLI workflow (`supabase init`, `link`, `db pull`, `start`, `db diff`, local Studio) that the team does not use and that the owner ruled out on 2026-12-08. The prerequisites, the local-stack steps, the preview-database concepts and the local-stack troubleshooting were removed.
**Notes (2026-12-06):** Supabase automatic branching turned off. Removed the per-PR preview database from the PR and merge steps; migrations now replay locally before merge.
**Notes (2026-12-01):** Corrected the "merge PR" section and the top-of-doc note. Production migrations are applied by the Supabase GitHub integration on merge, not by hand; the earlier statement to the contrary was wrong.
**Notes (2026-05-03):** Added a top-of-doc clarifier that the local-Supabase-via-Docker workflow is documented but not the team’s default path; updated env-var examples to use the post-2026-05-02 modern Supabase key names (`SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`); corrected the "merge PR" section — production migrations are run manually in the Supabase Dashboard, not auto-applied; called out squash-merge as the project convention.

