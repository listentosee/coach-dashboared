# Service-role removal: direct cutover plan

> Replaces the staged sequence in `2026-12-02-service-role-removal-phase-2.md` and the unwritten Phase 3–5 plans. The technical specifications in that plan and in the design stay in force where this file points at them.

**Ruling.** Scott, 2026-12-02 12:47 PST: "The System is OFFLINE to users… We don't need to test user functionality until we update all the underlying security structures." 12:49 PST: **"Yes, direct cutover"**.

**Goal.** No application host holds a Supabase service-role credential, a database password, or a provider secret. Server code reaches the database as a verified human session or as a scoped workload role with a five-minute OIDC-minted token, and reads secrets from Supabase Vault at call time.

**Design (binding for architecture):** `docs/superpowers/specs/2026-12-01-service-role-removal-design.md`.

**What the offline ruling removes:** staging and preview acceptance, production probes, observation (`log`) mode, cohort-by-cohort evidence, rollback rehearsals, waiting periods, and any user-flow testing before the final pass.

## Global constraints

- Production holds real student data. No PII in logs, errors, fixtures, receipts or commit messages. Never read `data/*` dumps or `reports/`.
- Schema changes ship as pull-request migrations (`YYYYMMDDHHMMSS_*.sql`, idempotent). Nothing is applied by hand.
- Secrets never pass through chat, the repository, a log or a job payload. Scott enters each value in Supabase Vault himself.
- Never uninstall the Vercel–Supabase Marketplace integration (that deletes the project). Disconnecting a store is a separate, named owner step.
- SOT documents are updated in the same pull request as the behavior they describe.
- Each batch must leave `main` buildable and its own unit tests green. A batch may break a user flow that a later batch restores; say so in the report.

## Starting point (verified 2026-12-02)

- Roles `coach_app` and `coach_admin` exist with no object grants. Production issuers exist and are trusted by Supabase:
  `coach-dashboard-prod-app` `cee292e6-a611-4282-8b6d-04ae1c3f71f3` (`role=coach_app`), `coach-dashboard-prod-admin` `4f54d39d-a664-4401-9440-cb3ccfb7e5c3` (`role=coach_admin`). A1-W proved mint → trust → role selection → `auth.uid()` on production; A1-H proved the human path.
- Scanner inventory (`deploy/db-roles/reachability.json`): 75 service-role factory sites, 62 in runtime code across 49 files and 13 in scripts. 300 operations: 248 table operations on 31 objects, 23 Storage operations on 5 buckets, 14 RPCs, 11 Auth Admin calls (5 methods), 4 forwards to 2 Edge Functions. 58 unresolved dispositions.
- Row security is on for `storage.objects` (14 policies, all for `authenticated`), `storage.buckets` and `realtime.messages`. The scoped roles have no Storage or Realtime privileges.
- Vercel Production holds, by name: Supabase `DB_SUPABASE_SECRET_KEY`, `DB_SUPABASE_SERVICE_ROLE_KEY`, `DB_SUPABASE_JWT_SECRET`, seven `DB_POSTGRES_*`; provider keys `ABSTRACT_EMAIL_API_KEY`, `CYBERNUGGETS_PARTNER_SECRET`, `FILLOUT_API_KEY`, `GAME_PLATFORM_API_TOKEN`, `GAME_PLATFORM_SSO_KEY`, `GOOGLE_API_KEY`, `MONDAY_API_TOKEN`, `SENDGRID_API_KEY`, `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `TURNSTILE_SECRET_KEY`; inbound verifiers `CRON_SECRET`, `FILLOUT_WEBHOOK_SECRET`, `INTERNAL_SYNC_SECRET`, `JOB_QUEUE_RUNNER_SECRET`, `SENDGRID_EVENT_WEBHOOK_TOKEN`, `ZOHO_WEBHOOK_SECRET`; key hashes `ADMIN_CREATION_KEY_HASH`, `ARCHIVE_EXECUTION_KEY_HASH`. The Zoho refresh token is not in production.

## Decisions taken from the design's open list

The offline ruling settles these in the direction the design already recommended. Each is Claude's reading; Scott can reverse any of them.

| Topic | Cutover decision |
|---|---|
| Edge senders | Move `send-email-alert` and `send-sms-notification` into the app and retire the Edge Functions. Nothing forwards a Supabase credential. |
| Scheduler | Go straight to the approved end state: a Vercel Schedules private function. Retire Vercel Cron and `CRON_SECRET`. |
| Dormant `pg_cron` admin routes and RPCs | Retire them. Retire `pg_net` with them (Scott approved 2026-12-02). |
| Operator scripts | Delete obsolete ones. Active ones run through an owner-authenticated path that stores no key. |
| Previews | No issuer. Scoped routes fail closed outside production. |
| Enforcement | Immediate, in the last batch. No waiting window. |
| Email uniqueness | Unchanged: global detection behind a verified session. |

## Batches

Codex builds each batch on its own branch from current `main`, in order, and reports. Claude audits and ships. Technical detail for a batch is in the cited section; ignore every staging, probe, observation or evidence step there.

### B1 — Workload identity and the scoped client
**Prior-art use:** `@vercel/kms` `signJWT`, `jose` JWKS verification, Supabase JS `accessToken`; lift the proven code from `app/api/internal/phase2/a1/probe.ts`.

Phase 2 plan, Task P2.2. `lib/supabase/scoped-token.ts` (`getScopedRoleToken`) and `lib/supabase/scoped-server.ts` (`createScopedServerClient`), lifted from the proven probe code. Production issuer ids come from fixed server configuration. Delete the probe routes, their fixtures and their documentation. Add a lint rule that fails any new import of the service-role factory or read of a service-role variable outside a shrinking allowlist.

### B2 — Vault readers and secret access
**Prior-art use:** Supabase Vault with fixed-name definer readers as in LearningNuggets; Supabase Third-Party Auth for the `coach_ingress` issuer; the scoped client from B1.

Design, "Vault readers and runtime identity"; Phase 2 plan, Tasks P2.4a and P2.4b. One fixed-name, zero-argument reader per secret, callable only by the role that needs it, exposed through a dedicated Data API schema. A server-only `lib/secrets` module reads at call time. Every consumer of the provider keys, inbound verifiers and key hashes listed above moves from `process.env` to its reader. Adds the dedicated verification identity (`coach_ingress`) for inbound webhooks.

### B3 — Grants, policies and data callers
**Prior-art use:** the P2.1 manifest, renderer, scanner and drift checker; PostgreSQL grants and RLS policies; Supabase Storage policies on `storage.objects`; the Phase 1 session-candidate pattern.

Design, "Caller admission and database roles" and "Grants manifest and drift". One migration set granting `coach_app` and `coach_admin` exactly what the 248 table operations, 14 RPCs and 23 Storage operations need, with policies and the `guard_competitor_server_owned_writes` update. Use the caller's session wherever existing RLS already covers the operation. Switch all 49 runtime files. Move the two Edge senders into the app. Retire the dormant cron routes and `pg_net`. End state: the scanner reports zero legacy-service factories in runtime code and `activeObjectGrants` matches the catalog.

### B3x — Anon lockout and explicit policy targets
**Prior-art use:** PostgreSQL `REVOKE`, `ALTER DEFAULT PRIVILEGES`, and `ALTER POLICY … TO`. The independently captured production ACL supplies the reviewed grants and targets.

Scott’s 14:25 PST ruling places B3x ahead of the remaining B3 caller work. Remove `anon` object privileges on relations, sequences and routines in `public`. Remove ambient `PUBLIC` routine execution and preserve the reviewed execution grants for existing signed-in and workload roles. Target the existing row policies to their explicit roles and retain their predicates. Public application flows go through server routes that verify their capability before accessing internal data. Disable the unused GraphQL API and verify the five public invoker views. Move the approved pg_net and dormant cron retirement directly after B3x. Other managed-schema privileges have their own review.

### B4 — Auth Admin facade
**Prior-art use:** Supabase Auth Admin API through `supabase-js` `auth.admin`; a dedicated Vault reader; the existing recovery and registration rules in `lib/auth/auth-return.ts` and `app/api/coaches/register/route.ts`.

Design, "Auth Admin and application credential custody"; Phase 2 plan, Task P2.4. One module owns the 11 Auth Admin calls (`updateUserById`, `getUserById`, `createUser`, `listUsers`, `deleteUser`). Its key lives only in Vault behind a reader no general workload role can call. `getServiceRoleSupabaseClient` and every service-key variable read are deleted.

### B5 — Scheduler and inbound verification
**Prior-art use:** Vercel Schedules private functions; each provider's documented webhook verification (SendGrid, Zoho Sign, Fillout); the `coach_ingress` identity and readers from B2.

Vercel Schedules private function for the job runner; webhooks verify through `coach_ingress` and their Vault-held verifier. `CRON_SECRET`, `JOB_QUEUE_RUNNER_SECRET` and `INTERNAL_SYNC_SECRET` leave the app.

### B6 — Enforcement and removal
**Prior-art use:** PostgREST `db_pre_request`; `REVOKE` and `ALTER DEFAULT PRIVILEGES`; the drift checker as the acceptance test.

Design, "Data API guard" and "Integration disconnect and credential removal". The Data API hook rejects `service_role`. Revoke that role's application grants, policies and default privileges. Reconcile or delete the scripts. Then the owner steps below.

The production catalog check during B3 found ambient default privileges for tables, routines and sequences created in `public` by `postgres` and `supabase_admin`. Use the captured production object ACLs and tracked caller reachability to derive the exact verified-session operation list before revoking the remaining defaults for `authenticated` and `service_role`. Record each required grant in the role manifest and verify the corresponding browser flow under RLS. Revoke the ambient defaults and existing table privileges in `public` outside the approved inventory, including TRUNCATE, REFERENCES and TRIGGER for both browser roles. Keep the B3x `anon` lockout as an enforced invariant. Verify the full ACL diff against an independently pinned before-catalog that reflects the production defaults.

### B7 — API path hardening
**Prior-art use:** verified `getUser()` sessions, Zod schemas, the existing Turnstile helper, FERPA-safe logging and the auth lint rules.

Review every handler under `app/api` and `app/auth`. Record the verified session and role or public capability that admits each request, the input and method checks, and the fixed error and logging behavior. Review Turnstile and rate limits where they apply. Fix admission gaps and add a test or lint gate for new handlers.

### B8 — Final verification (the only user-facing test pass)
**Prior-art use:** the scanner and drift checks; `supabase/tests` conventions; the existing Playwright and Vitest suites.

Security: the old service key is refused; no secret remains in Vercel; scanner and drift checks are clean; each Vault reader refuses the wrong role. Then user functionality end to end: sign-in, registration, reset, roster, teams and images, messaging and attachments, agreements, certificates, jobs, game-platform sync, admin tools. The Monday sync fix (PR #142, `monday-sync-diagnosis.md`) and the registration-finish gap are closed here.

## Owner steps (Scott)

B2, B3, and B4 merge with production Vault slots vacant. After B4 is live, the owner and Fable complete the following steps in one cutover session.

1. Disconnect the Supabase store from the Vercel project. Keep the Marketplace integration installed. The disconnect removes the integration-provided database variables together.
2. Restore `NEXT_PUBLIC_DB_SUPABASE_URL` and `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY` as plain public values, plus their `DB_` equivalents if a remaining caller needs them. Redeploy and confirm the direct SQL credentials and role keys are absent. Before enrollment, verify that active and eligible rollback deployments and SQL proxies have no direct SQL access to the decrypted Vault view.
3. Register the four Production issuers in the [named reader manifest](../../../deploy/db-roles/vault-readers.json) in Supabase Third-Party Auth. The reader is `public.get_coach_secret(text)`. Keep `vault` and the retired reader schemas out of the Data API schema list.
4. Enroll the credentials under the 21 fixed names in the named reader manifest. Provider and verifier names match their environment variable names. Use `authAdminKey.secretName` from that manifest for the `coach_auth` reader.
5. Remove the old provider variables from Vercel and rotate the Supabase keys and database password. Retain the matching Production `CRON_SECRET` sender value for native Cron through B5.

The application paths that read Vault credentials remain unavailable between the B2 deployment and enrollment. B5 through B8 follow the owner session.

## Source-of-Truth Impact

- Canonical documents consulted: `architecture/authentication-standards.md`, `operations/db-migration-runbook.md`, `operations/job-processor.md`, `security-and-compliance/README.md`.
- Binding invariants: server authorization by `getUser()`; RLS as the last line of defense; FERPA logging rules; migrations only through pull requests.
- Conflicts discovered: the standards describe the service-role wrapper as the server's elevated path. Each batch rewrites the sections it makes untrue.
- Required documentation updates: per batch, the documents above plus `CLAUDE.md` pointers (local file, updated by Claude).

## Prior-Art Contract

Carried from the approved design and the Phase 2 plan. No batch may replace a selected primitive with a local one; a batch that needs a new capability stops and returns to design.

- **Capabilities audited.** Role selection from a JWT claim; workload minting and issuer trust; PostgreSQL role membership, default privileges and effective ACLs; grant rendering and drift; Data API pre-request checks; Vault storage and decryption; Auth Admin operations; Storage and Realtime authorization; scheduled invocation; inbound webhook verification.
- **Selected primitives.** Vercel KMS ES256 issuers with production-only project grants; `@vercel/kms` `signJWT({ issuerId, claims: {}, ttl: 300 })` inside a server request; JWKS verification with `jose`; Supabase Third-Party Auth (Custom OIDC); Supabase JS `accessToken` client option with the publishable key; PostgreSQL grants, RLS policies and `has_*_privilege`; Supabase Vault with fixed-name SECURITY DEFINER readers; PostgREST `db_pre_request`; Vercel Schedules private functions; Cloudflare Turnstile as already shipped.
- **Repository precedents.** `lib/supabase/server.ts` and its tests; the proven mint and verify code in `app/api/internal/phase2/a1/probe.ts`; `deploy/db-roles/*` and `scripts/db-roles/{render,scan,drift}.ts`; `guard_competitor_server_owned_writes()`; the Phase 1 session-candidate conversions; LearningNuggets `PAT-COREAUTH-0001`, `PAT-SVCAUTH-0001`, `PAT-SIGNKEY-0001` and its Vault reader pattern.
- **Approved custom mechanisms.** The grants manifest with its renderer, scanner and drift checker; the Data API guard function; the Auth Admin operation facade; the `lib/secrets` reader module. Nothing else.
- **Prohibited reinventions.** A shared static JWT or any use of the legacy JWT secret; a token lifetime above 300 seconds; the secret or service-role key outside the Auth Admin facade; secrets in environment variables; a generic `read_secret(name)` function or a reader callable by `authenticated` or `anon`; plaintext secrets cached across requests; hand-written grants that bypass the manifest; a bearer secret for scheduled work; a home-made signature or webhook verifier where the provider documents one.

## Review focus

- A job, webhook or token-link handler that silently does nothing because its new role lacks one grant: every switched caller needs a test that fails on a permission error.
- A secret reader callable by the wrong role, or by `authenticated`.
- A token cached across roles or beyond its lifetime.
- A competitor write that the P9 guard still admits only for `service_role`.
- A Storage path that worked through the service key and now needs a policy for the scoped role.
