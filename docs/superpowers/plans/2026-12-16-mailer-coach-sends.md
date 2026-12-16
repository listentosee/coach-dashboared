# Mailer coach sends Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin email and/or post an inbox announcement to all enabled coaches or picked coaches from the Mailer, tracked in Campaign History like competitor sends.

**Architecture:** Reuse `competitor_announcement_campaigns` with an `audience` column, add `coach_announcement_recipients`, branch the existing dispatch job and SendGrid webhook on audience, and add a three-argument overload of `create_announcement_and_broadcast` for targeted inbox posts. A new admin send route and a Coaches mode in the existing composer drive it.

**Tech Stack:** Next.js 15 App Router, Supabase (PostgreSQL, PostgREST), SendGrid v3, Vitest, React 18, shadcn/ui, Zod, `marked`.

**Spec:** `docs/superpowers/specs/2026-12-16-mailer-coach-sends-design.md` (decisions D1–D7). Executors read both.

## Global Constraints

- Disabled coaches (`profiles.disabled_at is not null`) are never listed, never receive email, never become inbox members (D1).
- Assistants (`role = 'coach'` with an active `coach_assistants` row) are included and labeled "Assistant to <head coach name>" (D2).
- Email address = `email_alert_address || email`; `email_alerts_enabled` is ignored (D4).
- The SendGrid unsubscribe group applies to coach emails; an unsubscribed coach records `dropped`; the inbox still reaches them (D7).
- `custom_args` for coaches: `{ email_type: 'coach_announcement', campaign_id, coach_id }`.
- No names or email addresses in logs, error responses or `activity_logs` details.
- No grant, policy or EXECUTE to `anon` or `PUBLIC`.
- `coach_app` keeps UPDATE on campaign `status` and `completed_at` only.
- The migration file is `supabase/migrations/20261216120000_mailer_coach_sends.sql`. Merging it applies it to production. Never apply it by hand. Do not use the Supabase CLI.
- Routes never name a workload role. Use `getServiceRoleSupabaseClient()` (the central workload client) for table access, and `createServerClient()` (cookie session) for the broadcast RPC.

## Review Focus

1. **A picked coach is disabled between page load and send.** The coach is skipped with reason `disabled`; if no picked coach remains, the route returns 400 and creates no campaign, conversation or email. Pinned in Task 3 (`rejects a pick whose coaches are all disabled`) and Task 1 (RPC raises on an empty effective list).
2. **A two-argument broadcast call after the overload exists** (the messaging workspace). It must still resolve and reach all enabled coaches. Pinned in the Task 1 assert.
3. **Webhook events for a coach campaign whose `coach_id` is not a recipient of that campaign.** These are ignored and never update another row. Pinned in Task 6 (`ignores a coach event that matches no recipient`).
4. **An old draft with no audience fields loads.** It loads as Competitors mode. Pinned in Task 4 (`returns competitors defaults for a legacy draft`) and Task 7 (`loads a legacy draft in Competitors mode`).
5. **Over 1000 enabled coaches.** PostgREST caps a select at 1000 rows, so recipient resolution pages. Pinned in Task 2 (`pages past 1000 coaches`).

## Source-of-Truth Contract

- Canonical documents consulted: `docs/source-of-truth/architecture/messaging-architecture.md`, `architecture/authentication-standards.md`, `architecture/api-route-inventory.md`, `features/coach-email-notification-spec.md`, `features/student-dashboard.md`, `operations/job-queue-playbook.md`, `operations/db-migration-runbook.md`.
- Binding invariants: the Global Constraints above. In addition, announcements are read-only and a reply opens a DM with the sender (`messaging-architecture.md` Use Case 9.4), and both announcement broadcast overloads add only enabled coaches and admins (`messaging-architecture.md` line 13).
- Required final updates (Task 8): `messaging-architecture.md` (new section "Coach announcements from the Mailer"; the line-13 sentence becomes "All announcement broadcast overloads…"), `coach-email-notification-spec.md` (admin announcement emails), `job-queue-playbook.md` (row for `competitor_announcement_dispatch`), `api-route-inventory.md` (regenerated), `student-dashboard.md` §Publishing announcements (mode control), and the README status tables and `Last verified` footers for the architecture, features and operations buckets.

## Prior-Art Contract

- Capabilities audited: bulk email with per-recipient tracking; async dispatch; targeted in-app broadcast; disabled-coach exclusion; assistant labeling; admin data access; drafts and templates; Markdown to HTML; validation and UI.
- Selected primitives: SendGrid v3 `personalizations[].custom_args` and the Event Webhook, through the existing `competitorAnnouncementDispatch` and `app/api/sendgrid/events/route.ts`; `enqueueJob` from `lib/jobs/queue.ts`; `create_announcement_and_broadcast` (a new overload); `profiles.disabled_at is null` and `excludeDisabledCoaches` from `lib/coaches/disabled.ts`; `coach_assistants` with `status = 'active'`; `apiHandler`/`success`/`error` from `lib/api`; `isUserAdmin`; Zod; `marked` with GFM; shadcn/ui; Sonner.
- Repository precedents: `app/api/messaging/announcements/competitors/send/route.ts` and its test; `lib/messaging/competitor-announcement.ts`; `lib/jobs/handlers/competitorAnnouncementDispatch.ts` and its test; `supabase/migrations/20261212010000_dashboard_announcement_views.sql` and its assert; `supabase/migrations/20261207210000_disabled_coach_guards.sql`.
- Approved custom mechanisms: the three-argument `create_announcement_and_broadcast` overload, a SECURITY DEFINER justified in spec §3.2. Nothing else.
- Prohibited reinventions: a second SendGrid sender or job type; a new webhook endpoint; a new announcement conversation type; client-side recipient resolution; per-route definer routines beyond the one overload; a new role-selection helper.

## Risk Contract

- High-risk surfaces: the migration (Task 1); the admin send route (Task 3); the outbound email job (Task 5); the provider webhook (Task 6).
- Required evidence: the Task 1 assert passing under `pnpm db:roles:anon:replay`; route and handler tests covering every row of spec §4; `pnpm lint`, `pnpm test:unit`, `pnpm lint:patterns --check`, `pnpm db:roles:check` (CI) and `vercel build` passing; the post-merge production check in Task 8 recorded with observed rows.

## Standards Manifest

- Registry: none. The repo has no `pat-registry.json`; PAT IDs are defined in `docs/source-of-truth/architecture/authentication-standards.md` and enforced by `pnpm lint:patterns`.
- Applicable standards:
  - `PAT-AUTH-01` · "requires verified admission before protected data, external calls or expensive work. Call `supabase.auth.getUser()` for a human session and enforce the required role or ownership." · `authentication-standards.md#API patterns`
  - `PAT-VAL-01` · "validates request data where it enters the route. Use Zod to parse input to POST, PUT and PATCH before performing the operation." · same section
  - `PAT-API-01` · "wraps JSON REST handlers with `apiHandler` from `lib/api/handler.ts`. Return `success(data)`…" · same section
  - `PAT-ERR-01` · "Use fixed public messages and safe structured details. Keep input values, names, emails, tokens, SQL, provider messages and stacks out of the response." · same section
- Un-minted standards: none.

---

### Task 1: Migration, assert, replay registration

**Files:**
- Create: `supabase/migrations/20261216120000_mailer_coach_sends.sql`
- Create: `supabase/migrations/__tests__/20261216120000_mailer_coach_sends.assert.sql`
- Modify: `scripts/db-roles/test-anon-lockout-replay.sh` (run the assert after line 279's central assert, in the same block style)

**Interfaces:**
- Produces: the columns `competitor_announcement_campaigns.audience text`, `post_to_inbox boolean`, `coach_recipient_ids uuid[]`, `inbox_conversation_id uuid`; the table `public.coach_announcement_recipients(id, campaign_id, coach_id, email, status, skip_reason, error, opened_at, clicked_at, created_at, updated_at)`; `get_campaign_stats(uuid)` with an unchanged return shape; `public.create_announcement_and_broadcast(p_title text, p_body text, p_recipient_ids uuid[]) returns uuid`.

**Risk:** high — a production schema change applied on merge, grants and a definer function.

**Prior-art use:** the competitor recipients table and its grants (`20261202213000_central_workload_access.sql` rows 87–91); the hand-written grant and policy style of `20261212010000`; the broadcast body from `20261207210000`.

**PAT markers:** none — SQL files implement no route PAT.

**Verification contract:** `pnpm db:roles:anon:replay` exits 0 with the new assert run. Before choosing the version, confirm with read-only MCP `list_migrations` that `20261216120000` sorts after production's latest applied version.

**Contract preservation:** existing competitor campaigns default to `audience = 'competitors'`; the two-argument and one-argument broadcast functions are not touched; the `coach_app` campaign column grant is unchanged; anon has nothing.

- [x] **Task complete:** commit `65cc0d4b`

- [ ] **Step 1: Write the assert (it fails because the objects do not exist yet).** Use the `20261212010000` assert's style (`\set ON_ERROR_STOP on`, `BEGIN … ROLLBACK`, fixture profiles in `auth.users`/`profiles`). Assert:
  - `coach_admin` holds INSERT, SELECT and UPDATE on `coach_announcement_recipients`; `coach_app` holds SELECT and UPDATE only; `anon`, `authenticated`, `service_role` and `coach_student` hold nothing.
  - RLS is enabled; the policies `central_admin_*` and `central_app_*` exist for those privileges.
  - The check constraints reject `audience = 'competitors'` with `post_to_inbox = true`, with `coach_recipient_ids` not null, or a coach campaign with `post_to_dashboard = true`.
  - `get_campaign_stats` on a coach campaign with 2 coach recipients (one `delivered`) returns `total_recipients = 2` and `total_delivered = 1`, and on a competitor campaign still counts the competitor table.
  - Fixture: an admin A, enabled coaches C1 and C2, and disabled coach D. As A (`set local role authenticated`, `request.jwt.claims` sub = A), `create_announcement_and_broadcast('t', 'b', ARRAY[C1, D])` creates members {C1, A} only. With `ARRAY[D]` it raises. `create_announcement_and_broadcast('t', 'b')` still adds C1 and C2.
  - EXECUTE on the three-argument function: `authenticated` yes; `anon`, `PUBLIC`, `coach_app`, `coach_student` no.

- [ ] **Step 2: Run** `pnpm db:roles:anon:replay`. **Expected:** FAIL in the new assert.

- [ ] **Step 3: Write the migration.** Idempotent (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `DROP POLICY IF EXISTS` then `CREATE POLICY`, named constraints added inside a `DO` block that checks `pg_constraint`).
  - Columns per spec §3.2, with the checks named `campaigns_audience_check`, `campaigns_inbox_coaches_only`, `campaigns_coach_ids_coaches_only` and `campaigns_dashboard_competitors_only`.
  - `inbox_conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL`.
  - Table per spec, with `status` checked against the competitor table's current set (read the latest check, from `20260211_unconfirmed_recipient_status.sql`); indexes on `(campaign_id)` and `(campaign_id, status)`; `UNIQUE (campaign_id, coach_id)`.
  - `REVOKE ALL … FROM PUBLIC, anon, authenticated, service_role`, then the grants and `USING (true)` / `WITH CHECK (true)` policies for `coach_admin` and `coach_app` named as in the assert. Add the `announcement_recipients_admin_read`-style policy for `authenticated` admins, mirroring the competitor table.
  - `CREATE OR REPLACE FUNCTION public.get_campaign_stats(p_campaign_id uuid)`, same return table, `UNION ALL` over the two tables filtered by the campaign's audience. Keep the existing grants (read the latest grant before writing).
  - The three-argument function: the body of the two-argument function, with the coach insert `WHERE p.role = 'coach' AND p.disabled_at IS NULL AND p.id = ANY(p_recipient_ids)`, and a `GET DIAGNOSTICS` row count of 0 → `RAISE EXCEPTION 'No eligible recipients' USING ERRCODE = 'P0001'` before inserting admins or the message. Then `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, service_role; GRANT EXECUTE … TO authenticated;`.

- [ ] **Step 4: Run** `pnpm db:roles:anon:replay`. **Expected:** PASS, including the new assert.

- [ ] **Step 5: Commit** the three files: "Mailer coach sends: schema, recipients table, targeted broadcast".

### Task 2: Coach recipient and picker helpers

**Files:**
- Create: `lib/messaging/coach-announcement.ts`
- Test: `lib/messaging/coach-announcement.test.ts`

**Interfaces:**
- Produces:
  - `type CoachSkipReason = 'no_email' | 'invalid_email_format' | 'disabled'`. `invalid_email_format` follows the competitor helper's precedent.
  - `resolveCoachRecipients(client: SupabaseClient, options: { coachIds: string[] | null }): Promise<{ recipients: { coachId: string; email: string }[]; enabledCoachIds: string[]; skipped: { coachId: string; reason: CoachSkipReason }[] }>`. `enabledCoachIds` is every resolved enabled coach, including those with no email, for the inbox.
  - `loadCoachPickerOptions(client: SupabaseClient): Promise<{ id: string; name: string; email: string | null; headCoachName: string | null }[]>`, sorted by name.

**Risk:** normal

**Prior-art use:** `lib/messaging/competitor-announcement.ts` (shape, Zod email check); `excludeDisabledCoaches`; `coach_assistants` `status = 'active'` (`coach_admin` holds SELECT).

**PAT markers:** none — a library module, not a route.

**Verification contract:** `pnpm vitest run lib/messaging/coach-announcement.test.ts` passes.

**Contract preservation:** never logs names or emails; never returns a disabled coach.

- [x] **Task complete:** commit `1681214e`

- [ ] **Step 1: Write failing tests** with a mocked Supabase query builder:
  - `returns all enabled coaches with the override address first`: given rows `{id:'c1', email:'a@x.invalid', email_alert_address:'o@x.invalid'}` and `{id:'c2', email:'b@x.invalid', email_alert_address:null}`, expect recipients `[{coachId:'c1', email:'o@x.invalid'}, {coachId:'c2', email:'b@x.invalid'}]`; the query filters `role = 'coach'` and `disabled_at is null`.
  - `skips picked IDs that are not enabled coaches as disabled`: `coachIds ['c1','gone']` with only c1 returned yields `skipped [{coachId:'gone', reason:'disabled'}]`.
  - `skips no_email but keeps the coach for the inbox`: a coach with both addresses null is in `enabledCoachIds` and skipped `no_email`.
  - `pages past 1000 coaches`: the first `.range(0, 999)` returns 1000 rows and `.range(1000, 1999)` returns 1; expect 1001 recipients.
  - `labels assistants with their head coach`: an active link `{assistant_id:'c2', head_coach_id:'c1'}` gives `c2.headCoachName = <c1 name>`; ended links are ignored.

- [ ] **Step 2: Run** the test file. **Expected:** FAIL (module missing).

- [ ] **Step 3: Implement** both functions. Select `id, full_name, first_name, last_name, email, email_alert_address`, page with `.range(from, from + 999)` until a short page, and use `full_name ?? 'first last' ?? email` for the name.

- [ ] **Step 4: Run** the test file. **Expected:** PASS.

- [ ] **Step 5: Commit**: "Mailer coach sends: recipient and picker helpers".

### Task 3: Coach send route

**Files:**
- Create: `app/api/messaging/announcements/coaches/send/route.ts`
- Test: `app/api/messaging/announcements/coaches/send/route.test.ts`

**Interfaces:**
- Consumes: `resolveCoachRecipients` (Task 2); the Task 1 schema and RPC.
- Produces: `POST` with body `{ subject: string(min 1), body: string(min 1), dryRun?: boolean, coachIds?: uuid[] (min 1), sendEmail: boolean, postToInbox: boolean }`. A dry run returns `{ emailRecipientCount, inboxRecipientCount, skippedCount, skippedReasons }`. A send returns `{ campaignId, emailRecipientCount, inboxRecipientCount, skippedCount, skippedReasons, postedToInbox: boolean, emailQueued: boolean }`.

**Risk:** high — admin authorization, outbound side effects, partial failure.

**Prior-art use:** the competitor send route's structure, `marked` GFM rendering, `enqueueJob({ taskType: 'competitor_announcement_dispatch', payload: { campaignId } })`; the RPC via `createServerClient().rpc('create_announcement_and_broadcast', { p_title, p_body, p_recipient_ids })`.

**PAT markers:** PAT-AUTH-01, PAT-VAL-01, PAT-API-01, PAT-ERR-01.

**Verification contract:** the route test passes; `pnpm lint:patterns --write`, then the regenerated `api-route-inventory.md` row reviewed; `pnpm lint:patterns --check` passes.

**Contract preservation:** the competitor send route is unchanged.

- [x] **Task complete:** commit `63c6d465`

- [ ] **Step 1: Write failing tests**, mocking as the competitor route test does, with an added `rpc` mock on the cookie client:
  - `401 without a user` and `403 for a non-admin` (no helper, insert or RPC calls).
  - `422 when neither channel is chosen` and `422 for an empty coachIds array`.
  - `dry run returns counts and writes nothing`.
  - `email-only inserts a pending coach campaign, recipient rows and one job`: campaign insert contains `audience:'coaches', post_to_inbox:false, coach_recipient_ids:null, status:'pending'`; recipients `{campaign_id, coach_id, email, status:'queued'}`.
  - `inbox-only inserts a sent campaign, calls the RPC with enabledCoachIds, saves inbox_conversation_id, and queues nothing`.
  - `both channels: RPC then recipients then job`, with call order asserted.
  - `marks failed and returns 500 when the RPC fails; nothing is emailed`.
  - `rejects a pick whose coaches are all disabled` (the helper returns an empty `enabledCoachIds`): 400, and no campaign insert or RPC call.
  - `returns postedToInbox true, emailQueued false and marks failed when enqueue throws after the inbox post`.
  - `writes an activity_logs row with counts only`: the details hold no `@` character and no subject or body.

- [ ] **Step 2: Run** the test file. **Expected:** FAIL.

- [ ] **Step 3: Implement** the route in the order of spec §3.4. The activity row is `{ user_id, action: 'coach_announcement_sent', entity_type: 'announcement_campaign', entity_id: campaignId, metadata: { channels, emailRecipientCount, inboxRecipientCount, skippedCount } }`; check `activity_logs` column names against `app/api/game-platform/saml/launch/route.ts:82` before writing. An activity-log failure is logged with a fixed message and does not fail the send.

- [ ] **Step 4: Run** the test file. **Expected:** PASS. Then run `pnpm lint:patterns --write` and `pnpm lint:patterns --check`.

- [ ] **Step 5: Commit** the route, its test and the inventory: "Mailer coach sends: admin send route".

### Task 4: Drafts carry audience fields

**Files:**
- Modify: `app/api/messaging/announcements/competitors/drafts/route.ts`, `.../drafts/[id]/route.ts`
- Test: the two co-located `route.test.ts` files

**Interfaces:**
- Produces: the draft save body adds `audience?: 'competitors' | 'coaches'`, `postToInbox?: boolean`, `coachIds?: uuid[] | null`. List and detail responses add `audience`, `post_to_inbox` and `coach_recipient_ids`.

**Risk:** normal

**Prior-art use:** the existing draft routes.

**PAT markers:** PAT-AUTH-01, PAT-VAL-01, PAT-API-01, PAT-ERR-01 (already present; keep them).

**Verification contract:** both test files pass; `pnpm lint:patterns --check` passes.

**Contract preservation:** existing competitor drafts save and load unchanged.

- [x] **Task complete:** commit `f1bd7f6e`
- [ ] **Step 1: Write failing tests**: `saves a coach draft with its selection`; `returns competitors defaults for a legacy draft` (`audience:'competitors', post_to_inbox:false, coach_recipient_ids:null`); `422 for coachIds on a competitors draft`.
- [ ] **Step 2: Run** them. **Expected:** FAIL.
- [ ] **Step 3: Implement**: extend the Zod schemas, the insert/update column maps and the select lists.
- [ ] **Step 4: Run** them. **Expected:** PASS.
- [ ] **Step 5: Commit**: "Mailer coach sends: drafts keep audience and selection".

### Task 5: Dispatch job serves both audiences

**Files:**
- Modify: `lib/jobs/handlers/competitorAnnouncementDispatch.ts`
- Test: `lib/jobs/handlers/competitorAnnouncementDispatch.test.ts`

**Interfaces:**
- Consumes: `audience` and `coach_announcement_recipients` (Task 1).
- Produces: no signature change.

**Risk:** high — outbound email.

**Prior-art use:** the handler's own batching, `asm` group, and status flow.

**PAT markers:** none — a job handler, not a route.

**Verification contract:** the handler test passes, including every existing test unchanged.

**Contract preservation:** competitor `custom_args`, batch size 1000, credential retry behavior and status transitions are unchanged.

- [x] **Task complete:** commit `4b8881f0`
- [ ] **Step 1: Write failing tests**: `loads queued rows from coach_announcement_recipients for a coach campaign`; `sends coach custom_args { email_type: 'coach_announcement', campaign_id, coach_id }`; `applies the unsubscribe group to coach sends` (with `SENDGRID_UNSUBSCRIBE_GROUP_ID` set, the payload has `asm.group_id`); `marks coach recipients unconfirmed after a 202`.
- [ ] **Step 2: Run.** **Expected:** FAIL.
- [ ] **Step 3: Implement**: select `audience` with the campaign, then choose the table name, the ID column (`competitor_id` or `coach_id`) and the `email_type` from one small map keyed by audience. Every recipient read and update uses that map.
- [ ] **Step 4: Run.** **Expected:** PASS (old and new tests).
- [ ] **Step 5: Commit**: "Mailer coach sends: dispatch job branches on audience".

### Task 6: Webhook records coach events

**Files:**
- Modify: `app/api/sendgrid/events/route.ts`
- Test: `app/api/sendgrid/events/route.test.ts`

**Interfaces:**
- Consumes: `coach_announcement_recipients` (Task 1); the `custom_args` from Task 5.

**Risk:** high — provider ingress that writes rows.

**Prior-art use:** the route's `competitor_announcement` branch (event mapping, `opened_at`/`clicked_at`, terminal-status completion).

**PAT markers:** PAT-AUTH-01, PAT-VAL-01, PAT-API-01, PAT-ERR-01 (already present; keep them).

**Verification contract:** the route test passes; `pnpm lint:patterns --check` passes.

**Contract preservation:** proof checks before Vault and the business client; competitor and certificate branches unchanged; the response shape unchanged.

- [x] **Task complete:** commit `ffa170d0`
- [ ] **Step 1: Write failing tests**: `records a delivered coach event on the matching recipient`; `sets opened_at and clicked_at for coach open and click`; `marks a coach campaign sent when every coach recipient is terminal`; `ignores a coach event that matches no recipient`; `ignores a coach event missing coach_id`.
- [ ] **Step 2: Run.** **Expected:** FAIL.
- [ ] **Step 3: Implement**: extract the competitor branch body into a local function taking `{ table, idColumn, idArg }`, and call it for `competitor_announcement` and `coach_announcement`. Behavior for competitors is identical.
- [ ] **Step 4: Run.** **Expected:** PASS.
- [ ] **Step 5: Commit**: "Mailer coach sends: webhook records coach delivery".

### Task 7: Mailer page, composer and history

**Files:**
- Modify: `app/dashboard/admin-tools/mailer/page.tsx`, `app/dashboard/admin-tools/mailer/mailer-dashboard-client.tsx`, `components/dashboard/admin/mailer-composer.tsx`, `components/dashboard/admin/campaign-status-table.tsx`
- Create: `components/dashboard/admin/coach-recipient-picker.tsx`
- Test: `components/dashboard/admin/mailer-composer.test.tsx`, `components/dashboard/admin/campaign-status-table.test.tsx`, `components/dashboard/admin/coach-recipient-picker.test.tsx`

**Interfaces:**
- Consumes: `loadCoachPickerOptions` (Task 2); the coach send route (Task 3); draft fields (Task 4).
- Produces: `CoachRecipientPicker({ coaches, value: string[] | null, onChange })` where `null` means all; `CampaignRow` gains `audience: 'competitors' | 'coaches'` and `post_to_inbox: boolean`; `onUseAsTemplate(subject, bodyMarkdown, options?: { audience, postToInbox, coachIds })`.

**Risk:** normal

**Prior-art use:** the existing composer, shadcn `Checkbox`, `Input`, `Badge`, `ScrollArea`, Sonner; slate palette (no `bg-meta-*` with `cn()` opacity).

**PAT markers:** none — UI components.

**Verification contract:** the three component test files pass; manual check in `pnpm dev` with fixture data is optional; `pnpm lint` passes.

**Contract preservation:** Competitors mode behaves and posts exactly as today; existing composer tests pass unchanged.

- [x] **Task complete:** commit `087bbb26`
- [ ] **Step 1: Write failing tests**:
  - picker: `All is selected by default`; `Pick lists coaches with "Assistant to <name>"`; `search filters by name`; `Pick with nothing ticked reports an empty array`.
  - composer: `Coaches mode hides dashboard, audience and coach-filter controls`; `Send is disabled with an empty pick or no channel`; `coach dry run posts to the coaches route and shows email and inbox counts`; `loads a legacy draft in Competitors mode`; `template from a coach campaign restores mode, channels and selection, dropping unknown IDs`.
  - table: `shows a Coaches badge and Inbox marker for coach campaigns`.
- [ ] **Step 2: Run.** **Expected:** FAIL.
- [ ] **Step 3: Implement**: the page loads picker options with `loadCoachPickerOptions(serviceSupabase)` and selects the new campaign and draft columns. The composer adds the Send to toggle and branches on mode for the endpoint, body and labels. The card title becomes "Compose Announcement".
- [ ] **Step 4: Run.** **Expected:** PASS, with the existing tests unchanged.
- [ ] **Step 5: Commit**: "Mailer coach sends: composer Coaches mode and history badge".

### Task 8: Source of truth, reachability, full verification

**Files:**
- Modify: the documents listed under Required final updates; `deploy/db-roles/reachability.json` only if CI's `db:roles:check` reports changed fingerprints.

**Risk:** normal

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — documentation.

**Verification contract:** `pnpm lint`, `pnpm test:unit`, `pnpm lint:patterns --check`, `pnpm db:roles:anon:replay` and `vercel build` pass locally. Run `grep -rn "competitor_announcement_dispatch\|announcements/send\|Compose Competitor Announcement" docs/source-of-truth` and confirm each hit matches the new behavior. After merge, the production check from spec §6, with each observation written into the `messaging-architecture.md` footer.

**Contract preservation:** SOT statements about competitor sends stay accurate.

- [x] **Task complete:** commit `b3c9a540` (squash merge of PR #249); production check 2026-12-16
- [ ] **Step 1:** Update each document and footer, bump `Last verified` to the verification date with what was verified and how, and update the three bucket README status rows.
- [ ] **Step 2:** Run the local verification commands. **Expected:** all pass.
- [ ] **Step 3:** Push the branch and open the PR, stating that merging applies `20261216120000` to production. If CI's `db:roles:check` reports changed reachability fingerprints, refresh `reachability.json` from a clean detached worktree (memory rule: never from the main checkout, never touch `unresolved.json`) and push.
- [ ] **Step 4:** After Scott merges, run the production check with synthetic coaches and record the observed rows.
- [ ] **Step 5: Commit**: "Mailer coach sends: source of truth".
