# Assignment: Monday Status write and welcome webhook (Fable → Codex, 2026-12-06)

Scott approved the spec on 2026-12-06 ("Spec looks right"). The spec is binding:
`docs/superpowers/specs/2026-12-06-monday-status-and-welcome-webhook-design.md`. Read all of it before you start. Every label, column ID, URL and copy edit is fixed there. Do not change any of them.

Base: branch `feat/monday-welcome-webhook`, which carries the spec commit `b65a4a5` on top of `main` `767d288` (PR #211).

## Tasks

1. **Status write.**
   - Add `status: 'status5'` and an exported label map to `lib/integrations/monday/coach-columns.ts`.
   - `buildCoachColumnValues` writes `{ label }` on create and update.
   - The update loop never nulls Status.
   - Tests cover the three fee paths × create and update.
2. **Welcome email.**
   - Add the `'welcome'` kind and the season subject and HTML, as the spec's edits to `docs/forms/Email Bodies/Coach Dashboard Invitation.html` describe.
   - Add the `lastName` value to `renderRegistrationEmail`.
   - `selectRegistrationEmails` stays unchanged.
   - Tests:
     - `lastName` is escaped.
     - The Coach Library link is present.
     - Neither `vimeo.com` nor `syned.org/learn` appears.
     - The header image uses `https`.
     - The text part contains the links.
3. **Credential.**
   - Add the `mondayWebhookVerify` reader to `deploy/db-roles/vault-readers.json`: `MONDAY_WEBHOOK_SECRET` for the `coach_ingress` role, shaped like `zohoVerify`.
   - Render the new migration with `pnpm db:roles:render`. Its 14-digit version must sort after `20261206034016`.
   - `readCredential` derives its operation names from the manifest (`CredentialOperation` in `lib/secrets/index.ts`), so no other registration is needed.
4. **Route `app/api/monday/webhook/route.ts`.**
   - Follow spec section 2, steps 1–7, in order. Use the response table in "States and failure paths".
   - Read the item through a new `MondayClient` method that returns only `{ boardId, statusText }` for an item ID.
   - Data access goes through the central factory, which gives `coach_app` when there is no session. Do not use a bespoke RPC or a per-route role.
   - Add the route to `scripts/lint-patterns.ts`'s admission and rate-limit sets, with the reason "Monday board automation webhook. URL key, item re-read, receipt-gated send".
   - Write every route test the spec lists.
5. **SOT, same branch:** every document in the spec's "Required documentation updates". Bump each `Last verified` footer, and update the bucket README rows. Regenerate the route inventory with `pnpm lint:patterns --write`. Refresh `deploy/db-roles/reachability.json`, and add a pending `unresolved.json` entry for the new ingress that cites Scott's 2026-12-06 approval.

## Rules

- No live Monday or SendGrid calls; mock fetch.
- No PII in logs.
- Do not apply the migration anywhere; the PR's Supabase preview replays it.
- Do not add the Vault secret or change the Monday board. Those are Scott's steps.
- Report any deviation from the spec as its own line in the report.

## Delivery

- **Workspace:** a worktree on `feat/monday-welcome-webhook` with its own `pnpm install`.
- **Gates:** `pnpm db:roles:check`, `pnpm lint:patterns --check`, focused Vitest, targeted ESLint with zero warnings, and `vercel build`.
- **Reporting:** one commit, then a report at `docs/superpowers/codex/monday-welcome-webhook-report.md` in the school-lookup report format. It must give the status, commit, the implementation by task, the verification with counts, and the Fable handoff.
- **Ownership:** Codex commits. Fable audits, pushes and opens the PR.
