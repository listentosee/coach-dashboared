# Staging environment

Staging is where scoped database roles and signed-in workflows are verified end to end before production. It was approved by Scott on 2026-12-01 (service-role removal, Phase 2; design decision "Preview deployments", option a).

## What staging is
- **Database:** a persistent Supabase branch named `staging`, linked to the git branch `staging`. Every push to git `staging` runs the branch deployment: repository migrations, configuration and seed.
- **App:** Vercel preview deployments of git `staging`. The Vercel–Supabase integration points them at the `staging` database branch.
- **Data:** synthetic only. The branch starts from `supabase/seed.sql`, and no production data is ever copied in (FERPA).
- **Cost:** a persistent branch bills about $0.01344 an hour (about $9.81 a month) for as long as it exists.

## Rules
- **Keep `staging` behind or equal to `main`, plus approved staging-only work.** Update it by merging `main` into `staging` through a PR or a fast-forward push, never by force-pushing over history.
- **Staging trust is separate from production trust.** The KMS issuers `coach-dashboard-staging-app` and `coach-dashboard-staging-admin` are granted to the **preview** environment only and are registered as Third-Party Auth providers on the staging branch only. Production gets its own issuers, granted to production only, in a separately approved step. That way no preview deployment can mint a token that production accepts.
- **No production auth or database settings are changed from staging work.**

## Creating or recreating the branch
A branch created through the dashboard, the CLI (`branches create`) or the MCP replays production's migration ledger. It stops at `20260421145134`, because six ledger rows have no recorded statements. PR preview branches replay the repository and work.

So create staging from a pull request whose head is git `staging`, then run `supabase --experimental branches update staging --persistent`.

To remove it, first make it ephemeral (`branches update staging --persistent=false`), then delete it. The API refuses to delete a persistent branch.

## Running SQL assertions on staging or previews
- Preview and staging databases contain `seed.sql` rows. Add a rollback-only `TRUNCATE ... CASCADE` preamble for assertions that require empty tables.
- Hosted `storage.objects` blocks direct `DELETE` unless `storage.allow_delete_query` is `true` in the transaction.
- Storage objects are versioned, so there is no plain `(bucket_id, name)` unique index. Test overwrites with `UPDATE`.

**Last verified:** 2026-12-01, when the environment was first set up (branch creation path, issuer names and grants, cost from the Supabase cost API).
