# Database Change Runbook

This is the canonical workflow for schema and data changes. Every database change ships as a migration file in `supabase/migrations/`, is replayed from an empty database before merge by the disposable PostgreSQL replay (section 2, no Supabase CLI), and reaches production when its pull request merges into `main`.

Agent instruction files such as `CLAUDE.md` summarize this runbook. If they disagree with it, this runbook is correct and the instruction file must be fixed.

---

## How database changes ship

- **`supabase/migrations/` is the deployed source of truth.** It must contain exactly the versions recorded in production's `supabase_migrations.schema_migrations` table, plus any new migrations in the current pull request.
- **Opening a pull request creates no Supabase database.** Automatic branching in the Supabase GitHub integration was turned off on 2026-12-06 because every pull request with a migration created a billed preview database. The **Supabase Preview** check no longer runs. **Deploy to production** stays on.
- **Merging into `main`** runs Supabase's production deployment workflow, which applies the pending migrations to the production project (`ejoplrkrqvddiklwsfoj`). Vercel deploys the app from the same merge. See [Deploying to production](https://supabase.com/docs/guides/deployment/branching#deploying-to-production).
- **Merging a migration is a production schema change.** Say so in the pull request, and do not merge until the migrations replay cleanly from an empty database (section 2).

---

## 1. Author a migration

1. Create `supabase/migrations/YYYYMMDDHHMMSS_description.sql`, using a full 14-digit UTC timestamp.
2. The version (the leading digits) must be:
   - **unique** across the folder;
   - **later than production's latest applied version**, which you can read with
     ```sql
     select version from supabase_migrations.schema_migrations order by version desc limit 1;
     ```
   - **not a prefix of another version, and not prefixed by one.** A file named `20260209_x.sql` beside `20260209000001_y.sql` sorts differently by filename than by version, and the deployment's ordered comparison then fails.
3. Write idempotent SQL where possible (`CREATE … IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE`).
4. A migration may only depend on objects created by earlier migration files. A replay applies the folder to an empty database.
5. Put assertion scripts in `supabase/migrations/__tests__/`. The deployment does not treat files in that subfolder as migrations.
6. Commit the file. Do not apply it anywhere by hand.

---

## 2. Verify before merge

**Do not use the Supabase CLI or a local Supabase stack** (`supabase start`, `supabase db reset`, `supabase init`, `supabase link`, `supabase db diff`). Owner's ruling, 2026-12-08: the local stack is unreliable, and local Supabase Auth does not behave like the hosted project. On that date a `supabase start` replay of this repository stopped at `20261202211000`; the cause was not investigated.

The replay is the disposable PostgreSQL replay that already runs on every pull request:

1. **Replay.** `pnpm db:roles:anon:replay` ([script](../../../scripts/db-roles/test-anon-lockout-replay.sh)). It starts a throwaway `public.ecr.aws/supabase/postgres` container with no network and no host port, builds the small managed-schema fixture the migrations expect (`storage.buckets`, `storage.objects`, `auth.uid()`, `auth.role()`, `auth.jwt()`), applies every file in `supabase/migrations/` in order, runs the assertion scripts wired into it, and removes the container. It needs Docker and nothing else. The **verify** job of the [Database role grants workflow](../../../.github/workflows/db-role-grants.yml) runs the same command on every pull request and on every push to `main`.
2. **If the replay fails,** fix the migration and run it again. Do not merge while **verify** is red.
3. **Assertion script.** Run a new migration's assertion script against the same kind of container, after the replay has applied the migration. To make an assertion a permanent gate, add it to the replay script next to the ones already there.
4. **What the replay does not prove.** It has no Supabase Auth, Storage, Realtime or Data API, and it starts from an empty database, so production's rows, hand-made objects and managed-schema versions are absent. Check a claim about any of those against the hosted project:
   - read the production catalog through the Supabase MCP server (`execute_sql`, read-only queries) or the dashboard;
   - test Auth, Storage and end-to-end behavior in production with synthetic accounts, with the owner present;
   - or use a hosted Supabase branch. It is billed hourly: create one only with the owner's agreement, through MCP or the dashboard, and delete it the same day.
5. **Never state that a check passed on a path this section forbids or that was not run.** Say which of the three places above the evidence came from.

---

## 3. Release to production

1. Before merging, confirm the latest commit's migrations replay cleanly from an empty database (section 2).
2. For an intrusive migration, schedule a quiet window and take a backup first.
3. Merge the pull request. The merge deploys the app and applies the migrations together, so application code must tolerate the short interval in which only one of the two is live.
4. After the merge, confirm the production deployment succeeded under Branches → main in the Supabase dashboard, and that the new versions are present:
   ```sql
   select version, name from supabase_migrations.schema_migrations order by version desc limit 5;
   ```

---

## 4. Never change production by hand

Do not apply a repository migration to production with the SQL Editor, `psql`, or MCP `apply_migration`. A manual apply records a different version, or none, in `supabase_migrations.schema_migrations`. The repository and the ledger then disagree, and every later production deployment fails. Supabase's guidance is the same: [never change the remote database directly](https://supabase.com/docs/guides/deployment/database-migrations#working-with-a-team).

If an emergency forces a manual change to production, restore agreement in the same piece of work:

1. Add the exact SQL as a migration file in the repository.
2. Record that file's version as applied in production's ledger, without re-running it: insert one row for that version into `supabase_migrations.schema_migrations`, with the same columns the neighbouring rows carry, through MCP `execute_sql` or the SQL Editor, with the owner's agreement. Change nothing else. (The Supabase CLI's `migration repair` does the same thing; this project does not use the CLI.)
3. Confirm the two lists match before opening the next pull request.

---

## 5. Troubleshooting

| Message from a production deployment or a hosted branch | Meaning | Fix |
|---|---|---|
| `duplicate key value violates unique constraint "schema_migrations_pkey"` | Two migration files share a version. | Give one file a new, unique version. |
| `Remote migration versions not found in local migrations directory` | The database's ledger has a version with no matching file. This also appears when one version is a prefix of another, or when a database remembers a migration that was since renamed. | Restore or correctly re-version the file, then reset the affected database and replay again. |
| `Found local migration files to be inserted before the last migration on remote database` | A new file's version sorts before the latest applied version. | Re-version the file so it sorts last. |
| `relation "…" does not exist` | A migration depends on an object that no earlier file creates. | Add or reorder the creating migration. |

To compare the two lists directly, read `version` from `supabase_migrations.schema_migrations` in the affected database and compare it with the filename prefixes in `supabase/migrations/`.

---

## 6. History: the 2026-12-01 reconciliation

From February 2026 two files shared version `20260209`. Every from-scratch replay stopped there, and so did production deployments. Later migrations were applied to production by hand or through MCP, which recorded different versions than the repository's filenames, or none.

Pull request #117 brought the two back into agreement. It renamed eight migrations to production's recorded versions, added four that existed only in production, and gave `open_click_tracking` a unique version. Six migrations that were already applied in production but never recorded were added to the production ledger. After the merge, the production deployment succeeded for the first time since the duplicate appeared.

---

## Privilege compatibility on replay

Existing row policies and effective SQL privileges both need to admit the query. The tracked historical revokes can leave a fresh replay with narrower grants than production. Verify the replay with the actual projections and filters and a synthetic signed-in caller, including a nonempty result from any embedded relation. Put only the required table or column grants in the migration ledger.

The team-image session migration (`20261201201000`) restores authenticated SELECT on `teams.id,name,image_url,coach_id` and `team_members.team_id,competitor_id`, plus UPDATE on `teams.image_url,updated_at`. Existing admin and coach ownership policies continue to govern rows. The status route relies on the earlier job queue admin SELECT migration (`20261201200000`). The team-image assertion covers the admin projections and writes and the ordinary coach's ownership boundary. Managed Storage needs a separate check; a local replay does not exercise it.

## Vercel preview environments

When a pull request opens, **Vercel** builds a preview deployment using the `Preview` environment variables. Supabase creates no preview database (automatic branching is off since 2026-12-06).

To ensure the preview stack works end to end:

### 1. Track required environment variables
- Maintain a checked-in `.env.example` (or `/docs/operations/env-reference.md`) listing required keys.
- Keep a `preview.env` (not committed) with safe non-prod defaults for quick testing.

### 2. Configure Vercel
- In **Vercel → Project → Settings → Environment Variables**, the reconnected Supabase integration uses the `DB_` prefix.
  - **Production and Preview** receive `NEXT_PUBLIC_DB_SUPABASE_URL`, `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_DB_SUPABASE_ANON_KEY`, `DB_SUPABASE_URL`, `DB_SUPABASE_PUBLISHABLE_KEY`, and `DB_SUPABASE_ANON_KEY`.
  - **Production** also receives `DB_SUPABASE_SECRET_KEY`, `DB_SUPABASE_SERVICE_ROLE_KEY`, `DB_SUPABASE_JWT_SECRET`, and the seven `DB_POSTGRES_*` variables listed in [the example configuration](../../../.env.example). The app prefers the modern keys. It has no direct Postgres environment readers.
  - **Development** requires manual local configuration in `.env.local`. The integration has no Development target.
- Configure app-specific variables such as `SENDGRID_API_KEY`, `JOB_QUEUE_RUNNER_SECRET`, and `INTERNAL_AUTOMATION_SECRET` separately. `SUPABASE_MESSAGES_BUCKET` is also managed separately.

### 3. Configure Supabase
- **Built-ins** are automatically available: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`.
- For custom variables used in Edge Functions or RPCs:
  - Production: run `supabase secrets set --env-file .env` or use the **Dashboard → Functions → Secrets** UI.

### 4. Local development
- Use `.env.local` or `.env` to mirror the keys (use the same names as production). Run `supabase secrets set --env-file .env` to push them into the local Supabase stack if you run edge functions locally.

### 5. After updating secrets
- Redeploy Vercel (preview or production) so Next.js sees the new env values.
- Re-deploy Supabase Edge Functions:
  ```bash
  supabase functions deploy <function-name>
  ```
- Confirm the Vercel preview deployment succeeds before merging to main.

### Summary workflow
1. Define keys in `.env.example`.
2. Prod changes → update Vercel Production env + Supabase project secrets.
3. Migrations ship with the pull request, replay locally before merge, and production applies them on merge.

## Scoped workload roles and catalog drift

Migration `20261202170000` prepares `coach_app` and `coach_admin` as `NOLOGIN`, `NOINHERIT`, `NOBYPASSRLS` roles with no persistent object grants. The gateway's explicit membership permits `SET ROLE` with both inheritance and administration disabled. A managed migration principal can also have the automatic creator membership with administration only. A rerun by the migration executor is a no-op when the existing roles exactly match the expected attributes, gateway membership, and absence of object dependencies. A conflicting role or membership fails the migration. Existing application grants, RLS policies, and default ACLs remain in effect. [Role manifest](../../../deploy/db-roles/coach-role-grants.json) · [PostgreSQL membership options](https://www.postgresql.org/docs/17/sql-grant.html).

The checked-in SQL and versioned migration match the deterministic render. Run `pnpm db:roles:check` before submitting changes. It checks the generated artifact, migration, exact source reachability, unresolved operations, and the shrinking legacy credential allowlist. Proposed consumer records document later review requirements. The original role migration grants no application objects. The current Vault migration renders the reader and its allowlist from the Vault manifest. Additional workload grants follow in later migrations.

For hosted verification, the owner captures a read-only catalog snapshot on the exact disposable PR database before applying the migration. Review a baseline for that target independently, record its SHA-256, then compare the preflight and post-apply snapshots. The direct cutover uses the read-only catalog capture and drift checker to compare the production grants with the reviewed manifest. The production workload client has no preview issuer. Run the rollback assertion only on the disposable preview. Supply the verified psql connection through the operator environment. Record the actual Data API schema list using the provider control plane or an equivalent read-only gateway receipt. Supply that independently verified comma-separated list as `REVIEWED_DATA_API_SCHEMAS`.

```sh
psql -X -qAt -v ON_ERROR_STOP=1 -f deploy/db-roles/capture-catalog.sql > candidate-before.json
pnpm db:roles:drift -- --mode unchanged --catalog candidate-before.json --expected reviewed-before.json --expected-sha256 "$REVIEWED_CATALOG_SHA256" --exposed-schemas "$REVIEWED_DATA_API_SCHEMAS"

# After the normal tracked migration on the disposable preview:
psql -X -qAt -v ON_ERROR_STOP=1 -f deploy/db-roles/capture-catalog.sql > candidate-after.json
pnpm db:roles:drift -- --catalog candidate-after.json --expected reviewed-before.json --expected-sha256 "$REVIEWED_CATALOG_SHA256" --exposed-schemas "$REVIEWED_DATA_API_SCHEMAS"
psql -X -v ON_ERROR_STOP=1 -f supabase/migrations/__tests__/20261202170000_prepare_scoped_database_roles.assert.sql
```

Use the migration executor identified in the receipt when checking the gateway grantor. If it differs from `postgres`, pass the reviewed principal with `--creator`. The catalog checks object and routine owners, exact signatures, policy membership, default ACLs by creator, effective privilege paths through `PUBLIC`, and membership options. The capture reads catalog metadata and approved contract names. It does not read application rows, passwords, raw policy predicates, or Vault values. A failed drift or scoped ACL check blocks scoped use until the exact difference is reviewed. On pre-retirement replay checkpoints, the reviewed hosted baseline carries managed pg_net ACLs through `PUBLIC`. The catalog comparison verifies the schema exposure and workload parity for that historical state. After retirement, use the post-retirement catalog mode below. The role migration itself does not change legacy permissions to compensate for inherited access. [PostgreSQL privilege inquiry functions](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-INFO-ACCESS-TABLE).

The tracked migration assertion checks role attributes, gateway membership, and the absence of application grants. Further grant or role changes use a reviewed, tracked migration.

## Allowlisted Vault reader

The Vault renderer validates the four pinned workload identities and 22 role/name pairs across 19 secret names in the [reader manifest](../../../deploy/db-roles/vault-readers.json). Provider and verifier entries use their exact environment variable names. The Auth Admin entry uses the manifest’s `authAdminKey.secretName`. `pnpm db:roles:check` verifies the generated SQL and shipped migration fingerprints. The migration verifies the allowlist rows and privileges, the reader definition and grants, and the isolation of `coach_auth`. The assertion with synthetic Vault values runs only in a marked disposable database.

Register every workload issuer in the [reader manifest](../../../deploy/db-roles/vault-readers.json) with Supabase Third-Party Auth under the reviewed Production project grant: the verification-only `coach_app`, `coach_admin`, `coach_ingress` and `coach_auth` issuers, and the `coach_student` issuer (`https://kms.vercel.com/532cfaa1-5339-435d-ae9d-fa906cc01abb`). A new issuer is a dashboard step (Authentication → Sign In / Providers → Third-Party Auth → Add provider → Custom OIDC) or a Management API call; no migration or deploy performs it. Until an issuer is registered, the Data API answers 401 to every request carrying its token. The `coach_student` issuer was created in Vercel KMS on 2026-12-05 but not registered until 2026-12-08, so the student dashboard showed "Your student dashboard is temporarily unavailable." for every student until then. The `postgres` executor owns `public.get_coach_secret(text)` and `public.coach_secret_allowlist`. Keep `vault` and the retired `coach_secrets` and `coach_vault_private` schemas out of the Data API schema list.

Before entering production values, confirm that app hosts and eligible rollback deployments have no direct database credential or SQL proxy that can reach the decrypted view. The release owner enrolls the Supabase Auth Admin key under the manifest’s `authAdminKey.secretName` in Vault. Only `coach_auth` can read that name through `public.get_coach_secret(text)`. Keep the Auth Admin key out of application host variables. Keep actual secret values out of migrations, runbooks and receipts. [Supabase managed Vault privileges](https://supabase.com/kb/troubleshooting/revoking-privileges-on-storage-pg_cron-vault-and-extension-objects-has-no-effect-916576#limit-access-to-vault-secrets)

---


### Signed-out database object privileges

B3x removes `anon` privileges on relations, views, columns, sequences, and routines in `public`. Existing public-targeted policies are pinned by table and policy name and now each name an explicit role. The role-only ALTER preserves the command and predicates. The reviewed production catalog and policy targets are the inputs for both the generated migration and the post-apply drift check. The migration also removes the unused `pg_graphql` extension and verifies the five public invoker views.

Run the catalog check against a read-only capture in the deployment environment. The SHA-256 values below pin the separately reviewed ACL and policy inputs. A catalog with a new effective `anon` privilege, implicit `PUBLIC` routine execution, or a role-free policy fails. The verifier reports the reviewed managed creator defaults if the migration role lacks authority to remove them. Object grants traced to those defaults still fail.

```bash
psql -X -qAt -v ON_ERROR_STOP=1 -f deploy/db-roles/capture-catalog.sql > candidate-after.json
pnpm db:roles:anon:drift --catalog candidate-after.json \
  --production deploy/db-roles/anon-lockout-reviewed-catalog.json \
  --production-sha256 34d223c347c76a9200148d62398e6cc253d622ff8df6e4f9550d8a93aa89d494 \
  --policies deploy/db-roles/anon-lockout-policy-targets.json \
  --policies-sha256 2c6145e9dca7acb3cfe1f5359b6bef31aa47e4d060643ecc7d8c8c1f434dd208
```

The database-role CI job replays tracked migrations in a disposable PostgreSQL 17 container and runs the signed-out invariant after the last migration. It also reapplies B3x to check idempotence. Keep this synthetic replay distinct from the strict production-catalog comparison. The known historical three-argument unread-alert overload in a stock replay is absent in the hosted baseline.

### Retiring unused SQL networking and cron management

The retirement migration runs as the normal `postgres` migration principal. The release owner refreshes the read-only receipt for the managed HTTP request and response table counts, Database Webhooks, scheduler installation, extension dependencies, external consumers, and Data API schema exposure. Both counts must be zero. The migration locks the managed tables before its final checks and drops the six dormant routines and `pg_net` with restricted dependencies. The provider installation event trigger stays in place. Re-enabling the extension can restore its managed grants. [Supabase pg_net documentation](https://supabase.com/docs/guides/database/extensions/pg_net) · [Supabase-managed pg_net grants](https://supabase.com/kb/troubleshooting/revoking-access-to-pg_net-objects-has-no-effect-0bbc16).

Database Webhooks are unsupported for this project after retirement. A fresh Supabase preview can still contain the provider's unattached `supabase_functions.http_request()` trigger helper. The migration recognizes its exact provider identity and blocks any attached Database Webhook, including a disabled one. The preserved helper cannot run once `pg_net` is absent. [Supabase Database Webhooks](https://supabase.com/docs/guides/database/webhooks)

Run the preceding signed-out catalog command with `--pg-net-retired --exposed-schemas "$REVIEWED_DATA_API_SCHEMAS"` after retirement. Use an independently verified exposed-schema list. The verifier recognizes only the six reviewed routine removals, checks for their reappearance, and rejects the return of the `net` schema or API exposure of `net` or `cron`. The disposable CI replay checks PostgreSQL's extension inventory after the last migration and continues to check the B3x lockout. Native Vercel scheduling, queue recurrence and pause, and worker-run diagnostics continue through the existing application paths.

The retirement removes implicit `PUBLIC` EXECUTE for future routines created by `postgres` via `ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`. PostgreSQL combines per-schema grants with the global baseline. A revoke limited to `IN SCHEMA public` leaves the built-in global EXECUTE in place. New routines still need reviewed explicit grants. The global default applies to new routines created by `postgres` in any schema.

After merging a database change, run the [read-only public object lockout probe](../../../deploy/db-roles/anon-lockout-production-probe.sql) as the migration operator. Expect one row with `public_object_lockout = 1`. The statement fails on direct `PUBLIC` access, effective `anon` access or policies still targeting either role. It reads only metadata for current relations, columns, sequences, routines and policies in `public`.

The Phase C cleanup migration `20261202214000_cleanup_retired_workload_objects.sql` removes the retired per-route routines, private helper routines, three empty private tables and their schemas, and eight workload policies. The preflight blocks external dependencies and locks each private table before checking for rows. PostgreSQL removes the internal triggers owned by foreign keys declared on those private tables. The migration compares retained ACLs, policies, routines, table constraints, and non-internal triggers before and after the drops in the same transaction. The signed-out lockout and Phase B permissions are preserved.

After the central workload migration, add `--central-workload` to the pinned anonymous drift command. It checks the new public grants and policy predicates against the central manifest. For a capture taken after Phase C, add `--phase-c-cleanup` to account for the reviewed removals. After the single Vault reader migration, also add `--vault-single-reader`. This checks the two approved public objects, the captured pair set, the exact reader body and settings, the retired schemas, and Auth Admin isolation against the pinned production catalog. Use the checkout that matches the migration stage when verifying historical captures.

### Data API enforcement and rollback

B6 registers `public.data_api_guard()` as `authenticator`’s pre-request function. It removes legacy `service_role` object grants and sole-role policies in `public`, `student_archive` and `team_image_security`, while retaining the reviewed hook grant and public schema USAGE. PostgreSQL-owned defaults are removed globally and in those application schemas. Collect a read-only catalog capture as the migration operator and add `--b6-enforcement` to the pinned drift comparison after B6. The hook is the sole reviewed exception to the anonymous routine lockout.

Immediately before merge, the release owner captures the rollback with the read-only [B6 rollback generator](../../../supabase/migrations/__tests__/20261203210000_rollback_generate.sql) and stores the output privately. If rollback is authorized, apply the saved statements in one transaction as the reviewed migration operator. They restore the removed grants, defaults, policies and trigger definition, reset `authenticator`’s pre-request setting, and reload PostgREST configuration and schema. The unregistered guard function remains in the catalog, as it does in the LearningNuggets rollback shape.

After deployment, the release owner verifies a legacy Data API 403, admission of each live workload identity, anonymous and authenticated RLS behavior, and Auth Admin operation through the Auth API. The queue switch remains a separate owner action.

### Pinned post-cutover production catalog

[`deploy/db-roles/production-catalog-20261205.json`](../../../deploy/db-roles/production-catalog-20261205.json) is the reviewed production catalog after Student Identity Phase 1 (ledger head `20261205120700`). The release owner captured it read-only with `capture-catalog.sql` on 2026-12-05. SHA-256 `711954c2531df66d1f8cf3f946cc344612b72494f0b2d2533124c1208e77d7d5`. The Data API exposes `public` and `graphql_public`.

It replaces the 2026-12-03 post-cutover pin (`production-catalog-20261203.json`, SHA-256 `721957d49e36543c6aa3d5b33fc3f0dd7c090226de3b771afe7379d7d6b2aab0`, ledger head `20261203210000`). Every difference between the two captures traces to `20261204033500` or the Phase 1 migrations `20261205120100` through `20261205120700`, apart from Supabase's daily `realtime.messages_*` partitions. The new `coach_student` role appears on every object already reachable through `PUBLIC`. `anon` gained only the default USAGE on the four new table row types, which all 102 existing `public` row types already carry.

The anonymous drift command's reviewed inputs are the fixed B3x inputs (ledger head `20261202180000`) and generate that migration. From `20261204033500` on, it also reports the later reviewed grants to `authenticated`, `coach_app` and `coach_admin`. For current captures, check the signed-out invariant with the lockout probe and compare against this pin.

Before applying the next database change, capture production and confirm it still matches this baseline:

```sh
psql -X -qAt -v ON_ERROR_STOP=1 -f deploy/db-roles/capture-catalog.sql > candidate-before.json
pnpm db:roles:drift -- --mode unchanged --catalog candidate-before.json --expected deploy/db-roles/production-catalog-20261205.json --expected-sha256 711954c2531df66d1f8cf3f946cc344612b72494f0b2d2533124c1208e77d7d5 --exposed-schemas public,graphql_public
```

A migration that changes grants replaces this baseline with a newly reviewed capture and SHA-256 in the same pull request.

**Last verified:** 2026-12-08 for the Third-Party Auth issuer list: the dashboard showed five enabled Custom OIDC issuers after `coach_student` was added, and the student page's `competitors` read changed from 401 to 200 in the API log. Earlier: 2026-12-08 for section 2: the **verify** job (`pnpm db:roles:anon:replay`) succeeded on the last three pushes to `main` (`8436c5f`, `f72b46b`, `da5d3d5`); the script and workflow were read at `da5d3d5`. A `supabase start` replay stopped at `20261202211000` the same day. Before that, 2026-12-06 for the preview change: automatic branching off, and the Supabase branch list shows only `main` after PR #216's preview branch was deleted. Before that, 2026-12-01 against commit `2579184a` for the migration workflow and the local P6a replay for the team-image session grants. The reconnected integration targets were recorded on 2026-12-01 and cross-checked against the cutover source. The scoped role render, SET-only membership, application-data denials, inverse and legacy parity were verified on 2026-12-01 in disposable PostgreSQL 17. The scoped catalog controls distinguish existing managed pg_net privileges from new reachable paths. B1 verified the local grant and reachability checks with the legacy credential allowlist on 2026-12-02. The role-only migration and assertion remain tracked. The signed-out privilege check and its CI replay were verified locally on 2026-12-02 in B3x. The SQL networking retirement and its catalog guard passed disposable PostgreSQL 17 replays on 2026-12-02. The 2026-12-02 retirement replay checked removal of the six dormant SQL routines and pg_net, absence of the 51 temporary workload EXECUTE grants and a new PostgreSQL 17 function created with the global owner default. The retirement checks were rerun on 2026-12-02 with the provider preview helper present and absent, including a disabled webhook rejection. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-02: checked the central workload manifest against a production-shaped replay. Phase C replayed the tracked migrations and applied the cleanup twice in disposable PostgreSQL 17. On 2026-12-03, both disposable database replays applied the single Vault reader migration twice and checked the exact 24 pairs and workload denials. The scheduler retirement applied twice in both replays and verified the exact remaining 22 pairs. The B6 migration also applied twice in both database shapes. The production-shaped fixture verified the catalog delta and the generated rollback. On 2026-12-03 (B8 A3) the release owner's production capture passed the full-stage anonymous drift check and was pinned as the post-cutover baseline; `db:roles:drift --mode unchanged` accepted it. On 2026-12-05 the release owner's post-Phase 1 capture replaced that pin after every difference was traced to a tracked migration; `--mode unchanged` accepts it.
**Notes (2026-12-06):** Supabase automatic branching turned off. Section 2 now replays migrations locally; removed the Supabase Preview check gate and the preview-branch secret steps.
**Notes (2026-12-08):** Section 2 told readers to replay with `supabase start` and `supabase db reset`. That step was written on 2026-12-06 (PR #217) when automatic branching was turned off, and was not run end to end before it was written. Replaced with the disposable PostgreSQL replay that CI already runs, and stated what that replay cannot prove. The Supabase CLI is no longer used in this project (owner's ruling). Section 4's ledger repair no longer names a CLI command.

**Notes:** Rewrote the migration workflow. The previous version told readers to apply SQL to production by hand and treated migration files as a historical record; production deployments are in fact applied by the Supabase GitHub integration on merge, confirmed from Supabase's branching documentation and from the production deployment that followed pull request #117. Added version naming and ordering rules, the manual-change recovery procedure, troubleshooting, and the 2026-12-01 reconciliation history. The Vercel environment section records the 2026-12-01 integration reconnect. On 2026-12-03, the Auth Admin workload migration was applied twice in tracked and production-shaped disposable PostgreSQL 17 replays. The same day, tracked and production-shaped replays verified the 21 Vault name replacements, idempotence, and preservation of reader ACLs and definitions outside the name literals. Hosted registration and enrollment are verified by the release owner.
