# Coach Registration Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/auth/register` reproduces the Fillout coach registration form, its emails and its Monday record. The emails and Monday run in the existing finish step after email verification.

**Architecture:**
- A season config module and a v2 Zod schema define the form.
- The register route sends the answers through `signInWithOtp` `options.data` as it does today.
- The finish route writes Monday by fixed column ids, sends the summary email and one fee email (recording a receipt for each successful send in `activity_logs`), and clears the registration keys from Auth `user_metadata` once every step has succeeded.

**Tech Stack:** Next.js 15 App Router, React Hook Form + Zod, Supabase Auth, Monday GraphQL (`API-Version: 2026-10`), SendGrid v3 through `sendEmailAlert`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-coach-registration-rebuild-design.md`. Read it first. Field ids, the column map and the email subjects come from it.

## Global Constraints

- Work in the worktree `/private/tmp/coach-reg-rebuild`, branch `feat/coach-registration-rebuild`.
- Setup:
  - Copy `vitest.config.ts`, `.env` and `.vercel` from the main checkout.
  - Run `pnpm install --frozen-lockfile` in the worktree. Never install through a symlinked `node_modules`.
- Monday:
  - Board `9846525471`.
  - Column ids are exactly those in spec §4 "Monday column map".
  - `API-Version: 2026-10`.
  - Do not pass `create_labels_if_missing`.
- Sender: name `IE Mayors Cyber Cup Administrator`, address `cyber@syned.org`, reply-to `cyber@syned.org`.
- Length caps: long answers (alternate address, scholarship reason, other funding, comments) max 1,000 characters. Every other text answer max 200.
- No PII in logs or error responses: reason codes and identifiers only.
- `profiles.registration_meta` holds the v2 object. The forward receipt migration grants `coach_app` SELECT on the reserved activity action and prevents signed-in clients from inserting that action (Fable answer 5).
- UI: the existing dark slate classes in `app/auth/register/page.tsx` (`fieldClass`, `choiceClass`, `linkClass`) and `components/ui` primitives. Do not edit `components/ui`.
- Do not merge. Merging is Scott's call.

## Review Focus

1. **Switching organization type** after filling one branch: the other branch's answers are dropped, never submitted or stored. Test in Task 3.
2. **Phone typed as** `(951) 555-0100`, `951-555-0100`, `+1 951 555 0100` or left blank: written to Monday as `+19515550100`, or omitted. Never sent in a form Monday rejects. Test in Task 4.
3. **Answers containing** `<`, `&` or `"`: the summary email shows them literally, with no markup injection. Test in Task 5.
4. **Returning coach** whose email is already on the board, with different case or spacing: the existing item is updated, not duplicated. Test in Task 4.
5. **Partial failure:** Monday succeeds and one email send fails. The next finish attempt sends only that email, and pending stays true until it succeeds. Test in Task 6.

## Source-of-Truth Contract

- **Canonical documents consulted:**
  - `docs/source-of-truth/architecture/authentication-standards.md`
  - `docs/source-of-truth/features/coach-email-notification-spec.md`
  - `docs/source-of-truth/operations/coach-self-registration-deploy-runbook.md`
  - `docs/source-of-truth/security-and-compliance/legal/dpa-tracking.md`
  - `docs/source-of-truth/integrations/README.md`
- **Binding invariants** (from the spec):
  - Turnstile on public forms, and a token is single-use.
  - `must_change_password` and `coach_registration_pending` are server-owned.
  - Finalization requires the verified Auth user.
  - `profiles.monday_coach_id` is protected.
  - Monday upserts go by verified email.
  - No PII in logs.
  - No student PII to Monday.
  - Authorization never reads `user_metadata`.
- **Required final updates** (Task 7):
  - `authentication-standards.md` §"Self-service registration".
  - `coach-email-notification-spec.md`: a new "Registration emails" section.
  - A new `docs/source-of-truth/integrations/monday-integration.md` (board, column map, version, lookup), plus its `integrations/README.md` row.
  - `coach-self-registration-deploy-runbook.md`: the live checks.
  - The bucket README rows and `Last verified` footers.
  - `docs/superpowers/codex/post-lockdown-list.md`: items 2 and 3.

## Prior-Art Contract

- Capabilities audited: conditional form and validation; signup transport and storage; Monday lookup and upsert; Monday column formats and version; email sending; token-size hygiene; season configuration.
- Selected primitives: React Hook Form `watch` with `shouldUnregister: true` for hidden fields; Zod `superRefine` for conditional requirements and `.strict()` objects to reject hidden answers; Supabase `signInWithOtp` `options.data`, then Admin `updateUserById`; Monday `items_page_by_column_values`, `create_item` and `change_multiple_column_values`, with column values keyed by column id; SendGrid `POST /v3/mail/send` with `reply_to` through `sendEmailAlert`; `activity_logs` rows for email delivery receipts.
- Repository precedents: `app/auth/register/page.tsx`, `lib/validation/coach-registration.ts`, `app/api/auth/register/route.ts`, `app/api/coaches/register/route.ts`, `lib/integrations/monday.ts`, `lib/integrations/monday/errors.ts`, `lib/integrations/sendgrid/send-email-alert.ts`, `lib/supabase/auth-admin.ts`.
- Approved custom mechanisms: none.
- Prohibited reinventions: no new HTTP client for SendGrid or Monday; no new form library; no new table or queue for email idempotency (use `activity_logs`); no title-based column lookup for the coach upsert. `MondayBoardMapper` is no longer used by `upsertCoach`; leave the file in place, because removing it is out of scope.

## Risk Contract

- **High-risk surfaces:**
  - the public register route (Turnstile, a public form);
  - the finish route (auth state, the pending flag);
  - Monday writes (an external side effect on the production board);
  - email sends (an external side effect);
  - `user_metadata` clearing.
- **Required evidence:**
  - Unit tests for each state and failure path in spec §5.
  - The Task 1 column report, recorded in this plan.
  - `pnpm lint`, `pnpm test:unit`, `pnpm db:roles:check` and `vercel build` passing.
  - After merge, Scott's live registration on each fee path.

## Standards Manifest

- Registry: none — the repo has not opted in (no `pat-registry.json`).
- Applicable standards: none minted. Canonical rules are quoted in the Source-of-Truth Contract.
- Un-minted standards: none.

---

### Task 1: Confirm Monday column types and dropdown labels (owner-assisted, read-only)

**Files:**
- Modify: this plan, filling in the "Column report" below.

**Interfaces:**
- Produces: the confirmed type for every column id in spec §4, plus the exact labels of `dropdown_mktvb7nm`, `dropdown_mktzzsav` and `dropdown_mkwhth7p`.

**Risk:** normal — read-only.

**Prior-art use:** Monday `boards(ids:) { columns { id title type settings } }`.

**PAT markers:** none — no code.

**Verification contract:** the report lists all 24 mapped column ids with their types. Each type matches the format in spec §4, or the plan is amended before Task 4.

**Contract preservation:** no item data is read, so no PII is involved.

- [x] **Task complete:** see `coachreg2-columns.md`

- [ ] **Step 1: Get board structure access.** The local `.env` Monday token returns `NOT_AUTHENTICATED` (checked 2026-12-05). Ask Scott for one of two options:
  - Authorize the Monday MCP connector (`/mcp`), so the query can run here.
  - Read each column's type in the Monday board UI.
- [ ] **Step 2: Run the query** `query { boards(ids: [9846525471]) { columns { id title type settings } } }` with `API-Version: 2026-10`, or record the UI types.
- [ ] **Step 3: Record the column report** below. The hypothesis under test is that `text_mkttf3pv` (Email) is `text`. If any type differs from spec §4, stop and amend spec §4 and Task 4 before continuing.
- [ ] **Step 4: Commit** with message `Plan: record the Monday coach board column report`.

Column report: see `docs/superpowers/codex/coachreg2-columns.md` and the approved C1 correction in `docs/superpowers/codex/coachreg2-columns-approval.md` in the shared collaboration folder. Fable confirmed the column types and all participation, experience and status labels using board metadata. Scott approved separate street, city, state and ZIP writes for CA Education and street, city and ZIP for Other.

### Task 2: Season config and the v2 registration schema

**Files:**
- Adapt the existing page and route imports to use the legacy schema until Task 3 (Fable answer 1).
- Create: `lib/constants/registration-season.ts`
- Modify: `lib/validation/coach-registration.ts`
- Test: `lib/validation/coach-registration.test.ts` (new)

**Interfaces:**
- Produces from `registration-season.ts`:
  - `REGISTRATION_SEASON`, holding `year`, `eventDate`, `location`, `registrationDeadline`, `introText`, `waiverText`, `feeText`, `paymentUrl`, `paymentContact`, `sender: { name, email, replyTo }`, `adminSignature: string[]`, and `emails: Record<RegistrationEmailKind, { subject: string; body: string }>`.
  - The bodies are copied from the export integrations `jBAx…` (payment), `nkDL…` (fee waived) and `sjJQ…` (scholarship), plus the respondent notification (summary). Use `{{firstName}}` placeholders.
- Produces from `coach-registration.ts`:
  - The option constants:
    - `organizationOptions`, `shippingOptions`, `experienceOptions`, `feeOptions`: unchanged;
    - `paymentChoiceOptions`: two options;
    - `scholarshipAmountOptions`: four options;
    - `participationYearOptions`: `['2018', …, '2025']`.
  - `coachRegistrationSchema`, the v2 form schema. Its type is `CoachRegistration`.
  - `type RegistrationEmailKind = 'summary' | 'fee_waived' | 'payment' | 'scholarship'`.
  - `type RegistrationMetaV2`, exactly as in spec §2.
  - `buildRegistrationMeta(values: CoachRegistration): RegistrationMetaV2`.
  - `registrationSchoolName(values: CoachRegistration): string`.
  - `registrationMetaV2Schema`, a Zod parser for stored meta.

**Risk:** normal.

**Prior-art use:** Zod `superRefine`, plus `.strict()` on the branch objects.

**PAT markers:** none — the repo is not opted in.

**Verification contract:** `pnpm exec vitest run lib/validation/coach-registration.test.ts` passes.

**Contract preservation:** the field names `firstName`, `lastName`, `email`, `mobileNumber`, `organizationType`, `shipping`, `participated`, `experience`, `feeOption`, `comments`, `allStudentsOver18`, `liveScanCompleted` and `mandatedReporterCompleted` keep their meaning.

- [x] **Task complete:** see report

- [x] **Step 1: Write failing tests** in `coach-registration.test.ts`:
  - `requires the school fields only for CA Education`: school name, street, city, state, zip and district are required, and region is optional.
  - `requires the organization fields only for Other`: name, street, city and zip.
  - `rejects answers from the hidden branch`: a CA Education submission that carries `organization` fails.
  - `requires participation years only when participated is Yes`, and drops them when No.
  - `hides Live Scan and Mandated Reporter answers when all students are over 18`: the parsed form stores `false` for both and the v2 metadata omits both profile-column keys.
  - `requires payment choice only for fee-paying options`.
  - `requires amount, reason and other funding only for scholarship`.
  - `caps long answers at 1000 and short answers at 200`.
  - `buildRegistrationMeta produces the v2 shape`, with an `expect(...).toEqual({...})` per branch.
  - `registrationSchoolName returns school.name or organization.name`.
- [x] **Step 2: Run** `pnpm exec vitest run lib/validation/coach-registration.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement both files.** Form shape: `school?: { name, street, city, state, zip, district, region }`, `organization?: { name, street, city, zip }`, `alternateAddress: string`, `participationYears: string[]`, `paymentChoice?`, `scholarship?: { amount, reason, otherFunding }`.
- [x] **Step 4: Run** the tests. Expected: PASS.
- [x] **Step 5: Commit** with message `Registration: season config and v2 schema`, ending with the `SOT: none — schema only; SOT updated in Task 7` trailer.

### Task 3: The form page and the register route

**Files:**
- Modify: `app/auth/register/page.tsx`
- Modify: `app/api/auth/register/route.ts:84-99`
- Modify: `lib/validation/coach-registration.ts` (remove Task 2 legacy exports per Fable answer 1).
- Modify: `lib/constants/registration-season.ts` (port the payment-site paragraph).
- Test: `app/auth/register/page.test.tsx`, `app/api/auth/register/route.test.ts`

**Interfaces:**
- Consumes: Task 2's `coachRegistrationSchema`, `buildRegistrationMeta`, `registrationSchoolName` and `REGISTRATION_SEASON`.
- Produces the `signInWithOtp` `options.data` keys:
  - `first_name`, `last_name`, `mobile_number`, `school_name` (= `registrationSchoolName`);
  - `organization_type`, `live_scan_completed`, `mandated_reporter_completed`;
  - `registration_meta` (= `buildRegistrationMeta`).

**Risk:** high — a public form behind Turnstile.

**Prior-art use:** React Hook Form `watch` with `useForm({ shouldUnregister: true })`. Turnstile is unchanged.

**PAT markers:** none — the repo is not opted in.

**Verification contract:** both test files pass, and the existing Turnstile tests in `page.test.tsx` pass unchanged.

**Contract preservation:**
- Turnstile single-use token handling.
- The 409, 403 and 502 messages.
- The `rejectPublicRateLimit` call.
- The registration-conflict path.
- The success screen.

- [x] **Task complete:** see report

- [x] **Step 1: Write failing page tests:**
  - `shows the event header from the season config`.
  - `shows school fields for CA Education and organization fields for Other`.
  - `drops the first branch's answers after switching organization type`: the posted body has no `organization` after switching to CA Education. This is Review Focus 1.
  - `shows participation years only after Yes`.
  - `shows Live Scan and Mandated Reporter only while over-18 is unchecked`, with the full original wording.
  - `shows payment choice for fee-paying options, scholarship fields for Scholarship, and the payment link for Payment`.
  - `posts the v2 body`.
- [x] **Step 2: Write a failing route test,** `sends registration_meta v2 and the derived school_name in options.data`.
- [x] **Step 3: Run** `pnpm exec vitest run app/auth/register app/api/auth/register`. Expected: FAIL.
- [x] **Step 4: Implement the page.**
  - Sections in spec §1 order, with fieldsets and legends as today.
  - The paragraphs come from `REGISTRATION_SEASON`. The payment link uses `target="_blank" rel="noopener noreferrer"`.
- [x] **Step 5: Implement the route.** Replace the inline `data` with the produced keys. Remove the old inline `registration_meta`.
- [x] **Step 6: Run** the tests. Expected: PASS.
- [x] **Step 7: Commit** with message `Registration: original form sections and logic`, ending with the `SOT: none — SOT updated in Task 7` trailer.

### Task 4: Monday coach upsert by fixed column ids

**Files:**
- Create: `lib/integrations/monday/coach-columns.ts`
- Modify: `lib/integrations/monday.ts`
- Modify: `lib/integrations/monday/errors.ts`
- Amend spec §4 and record the approved column report in the plan (C1).
- Test: `lib/integrations/monday.test.ts`, `lib/integrations/monday/coach-columns.test.ts` (new)

**Interfaces:**
- Consumes: Task 2's `RegistrationMetaV2`, and Task 1's column report.
- Produces from `coach-columns.ts`:
  - `MONDAY_COACH_COLUMNS`, a const map of names to the spec §4 ids, for example `email: 'text_mkttf3pv'`.
  - `coachStatusLabel(meta: RegistrationMetaV2): 'Submitted' | 'Payment' | 'Scholarship'`.
  - `toMondayPhone(raw: string): { phone: string; countryShortName: 'US' } | null`.
  - `buildCoachColumnValues(input: MondayCoachRecord): Record<string, unknown>`.
- Produces the type `MondayCoachRecord = { email, firstName, lastName, fullName, mobileNumber, liveScanCompleted: boolean, mandatedReporterCompleted: boolean, meta: RegistrationMetaV2, mondayCoachId?: string | null }`.
- `MondayClient.upsertCoach` accepts the v2 record and the existing legacy input temporarily. Per Fable answer 3, Task 6 passes both verified-profile booleans and removes the legacy input and adapter.
- Produces from `errors.ts` the PR #142 detail:
  - `MondayErrorDetail { operation?, columnId?, columnType?, validationCode? }`;
  - `mondayFailureDetail(error: unknown): MondayErrorDetail`.
  - The operation-name regex is `/^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/`.

**Risk:** high — external writes to the production board.

**Prior-art use:** Monday `items_page_by_column_values(board_id, columns: [{ column_id: "text_mkttf3pv", column_values: [email] }])`, `create_item(item_name)` and `change_multiple_column_values`. On an exact miss, Fable answer 3 approves a fallback through `items_page` with `contains_text` and an equality check after trimming and lowercasing the returned text. Paginate each path and emit only a match count if duplicates exist.

**PAT markers:** none — the repo is not opted in.

**Verification contract:** both test files pass. No test fixture value appears in a `MondayError` message or detail.

**Contract preservation:**
- Lookup by verified email, lowercased and trimmed.
- The `Idempotency-Key` on create.
- `MondayError` reason codes.
- `redirect: 'error'` and `cache: 'no-store'`.

- [x] **Task complete:** see report

- [x] **Step 1: Bring in PR #142.** Run `git checkout origin/fix/monday-sync-column-detail -- lib/integrations/monday/errors.ts`, then apply the regex above. Port that PR's error tests from `lib/integrations/monday.test.ts` and drop its `deploy/db-roles/reachability.json` change.
- [x] **Step 2: Write failing tests:**
  - `buildCoachColumnValues writes every mapped column in its documented format`. One CA Education fixture and one Other fixture, each with an exact `toEqual` on the object. Checkboxes are `{ checked: 'true' }`; unchecked is `null`. Dropdowns are `{ labels: [...] }`. Empty values are omitted.
  - `toMondayPhone normalizes US formats and returns null for blank or invalid`. Cover the four inputs from Review Focus 2.
  - `coachStatusLabel maps fee waived, payment and scholarship`.
  - `upsertCoach looks up by the email text column and updates an existing item`. The lookup variables carry the trimmed, lowercased email (Review Focus 4).
  - `upsertCoach creates an item named with the full name when none matches`.
  - `requests use API-Version 2026-10`.
  - `a ColumnValueException carries operation and column detail but no values`.
- [x] **Step 3: Run** `pnpm exec vitest run lib/integrations/monday`. Expected: FAIL.
- [x] **Step 4: Implement** the produced interfaces. In `monday.ts`, remove the `boardMapper` use and `findItemIdByEmail`'s `EmailValue` fragment, and read the item `id` only in the exact lookup. On an exact miss, read the fixed Email Text column for the approved whitespace fallback.
- [x] **Step 5: Run** the tests. Expected: PASS.
- [x] **Step 6: Commit** with message `Monday: coach upsert by fixed column ids on API 2026-10`, ending with the `SOT: none — SOT updated in Task 7` trailer.

### Task 5: Registration emails

**Files:**
- Create: `lib/coach-registration/emails.ts`
- Modify: `lib/integrations/sendgrid/send-email-alert.ts`
- Test: `lib/coach-registration/emails.test.ts` (new), `lib/integrations/sendgrid/send-email-alert.test.ts` (create it if absent)

**Interfaces:**
- Consumes: Task 2's `REGISTRATION_SEASON`, `RegistrationMetaV2` and `RegistrationEmailKind`.
- Produces:
  - `selectRegistrationEmails(meta: RegistrationMetaV2): RegistrationEmailKind[]`. It always returns `summary`, plus exactly one of `fee_waived`, `payment` or `scholarship`.
  - `renderRegistrationEmail(kind, ctx: { firstName: string; lastName: string; email: string; mobileNumber: string; liveScanCompleted: boolean; mandatedReporterCompleted: boolean; meta: RegistrationMetaV2 }): { subject: string; html: string; text: string }`.
  - Fable answer 2 requires the two profile booleans in the render context. Task 6 passes the profile values for the summary screening lines.
  - A new optional field on `EmailAlertInput`: `replyTo?: string`. It is sent as `reply_to: { email }`.

**Risk:** normal. The send happens in Task 6.

**Prior-art use:** `sendEmailAlert` with `subject`, `html` and `text`.

**PAT markers:** none — the repo is not opted in.

**Verification contract:** both test files pass.

**Contract preservation:** the existing `sendEmailAlert` callers' payloads are unchanged when `replyTo` is absent.

- [x] **Task complete:** see report

- [x] **Step 1: Write failing tests:**
  - `selects summary plus fee_waived for the waived option`.
  - `selects summary plus payment for Payment`.
  - `selects summary plus scholarship for Scholarship`.
  - `summary lists the answers and omits division, teams, players`.
  - `escapes coach-supplied values in html`: the input `<b>&"x"` renders as `&lt;b&gt;&amp;&quot;x&quot;` (Review Focus 3).
  - `subjects match the spec table`.
  - `sendEmailAlert adds reply_to only when replyTo is given`.
- [x] **Step 2: Run** `pnpm exec vitest run lib/coach-registration lib/integrations/sendgrid`. Expected: FAIL.
- [x] **Step 3: Implement.** Write one `escapeHtml(value: string): string` in `emails.ts`; there is no shared helper today. The text part is the plain-text version of the same content.
- [x] **Step 4: Run** the tests. Expected: PASS.
- [x] **Step 5: Commit** with message `Registration: summary and fee-path emails`, ending with the `SOT: none — SOT updated in Task 7` trailer.

### Task 6: The finish step orchestration

**Files:**
- Modify: `app/api/coaches/register/route.ts`
- Test: `app/api/coaches/register/route.test.ts`.
- Remove the temporary Monday legacy input, adapter and test added in Task 4.
- Add the forward email receipt migration and its preview SQL assertion. Fable answer 5 uses the existing standalone scoped-role migration precedent and preserves the historical renderer and catalog pins.

**Interfaces:**
- Consumes:
  - Task 2's `registrationMetaV2Schema`;
  - Task 4's `MondayClient.upsertCoach(record)`;
  - Task 5's `selectRegistrationEmails` and `renderRegistrationEmail`;
  - `sendEmailAlert`;
  - `updateUserById` from `@/lib/supabase/auth-admin`.
- Produces activity rows with action `coach_registration_email_sent` and metadata `{ kind }`, plus a fixed reason-code warning on failure.

**Risk:** high — auth state, the pending flag, external side effects.

**Prior-art use:** append-only `activity_logs` delivery receipts, and Admin `updateUserById`. Fable answer 5 authorizes the narrow read and insert policies and accepts a possible resend between successful delivery and receipt persistence.

**PAT markers:** none — the repo is not opted in.

**Verification contract:** the route tests pass, covering the spec §5 paths listed in Step 1. The generated grants and reachability pass `pnpm db:roles:check`. Fable verifies the SQL assertion on the Supabase preview.

**Contract preservation:**
- The `getUser` check.
- The role, pending and must-change-password checks.
- The `assertEmailsUnique` 409.
- The credential 503.
- The MetaCTF path unchanged.
- `monday_coach_id` saved through the service client.
- Preserve the existing auth, password setup, concurrency and conflict coverage with fixtures that reflect v2 and the approved receipt flow.

- [x] **Task complete:** see report

- [x] **Step 1: Write failing tests:**
  - `reads registration_meta from the profile and passes a MondayCoachRecord to upsertCoach`.
  - `sends summary and the fee-path email in order and records each successful delivery in activity_logs`.
  - `skips an email with a delivery receipt`.
  - `leaves the failed email without a receipt and keeps pending`, and `a later finish sends only the missing email` (Review Focus 5).
  - `keeps pending when Monday fails and still sends no duplicate emails on retry`.
  - `clears the registration keys from user_metadata only after every step succeeds`.
  - `keeps pending true if clearing user_metadata fails`.
  - `rejects a stored meta that fails registrationMetaV2Schema with a fixed reason and keeps pending`.
  - `logs reason codes only`: no email, name or answer in `mocks.warn` calls.
- [x] **Step 2: Run** `pnpm exec vitest run app/api/coaches/register`. Expected: FAIL.
- [x] **Step 3: Verify the Admin API semantics.** Read `node_modules/@supabase/auth-js` `updateUserById` and the GoTrue admin update docs. Record whether `user_metadata` keys merge or replace, in the commit message. Clear the keys this way:
  - If keys merge, pass each registration key as `null`.
  - If they replace, pass the remaining non-registration keys.
- [x] **Step 4: Implement the route.**
  - Order: profile update and handle, then Monday and MetaCTF in parallel, then emails in sequence, then clear metadata, then clear pending.
  - Add `registration_meta`, `live_scan_completed` and `mandated_reporter_completed` to the profile select.
  - Look up an existing receipt in `activity_logs` by the verified `user_id`, reserved `action` and `metadata->>kind`. Append the receipt after a successful send.
  - GoTrue's Admin handler calls `UpdateUserMetaData`, which merges existing metadata and deletes keys assigned `null`. Send only the registration keys as `null`.
  - Keep v1 parser failures. Fable owns cleanup of the three pending v1 test profiles before release.
- [x] **Step 5: Run** the tests. Expected: PASS.
- [x] **Step 6: Commit** with message `Registration: finish step sends Monday, emails, and clears metadata`, ending with the `SOT: none — SOT updated in Task 7` trailer.

### Task 7: Source of truth, full verification, pull request

**Files:**
- Modify: `docs/source-of-truth/architecture/authentication-standards.md` §"Self-service registration" (steps 1–4)
- Modify: `docs/source-of-truth/architecture/README.md` row
- Modify: `docs/source-of-truth/features/coach-email-notification-spec.md`: new section "Registration emails"
- Modify: `docs/source-of-truth/features/README.md` row
- Create: `docs/source-of-truth/integrations/monday-integration.md`
- Modify: `docs/source-of-truth/integrations/README.md` row
- Modify: `docs/source-of-truth/operations/coach-self-registration-deploy-runbook.md`: live checks for the three fee paths, and the Monday column check
- Modify: `docs/source-of-truth/operations/README.md` row
- Modify: `docs/superpowers/codex/post-lockdown-list.md` items 2 and 3
- Modify: `deploy/db-roles/reachability.json`, only if `pnpm db:roles:check` reports changed fingerprints

**Interfaces:** N/A.

**Risk:** normal.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — the repo is not opted in.

**Verification contract:** run the following checks. Fable accepted the documented baseline exceptions for full lint and unit.

- `pnpm lint`
- `pnpm test:unit`
- `pnpm db:roles:check`
- `vercel pull --yes --environment=preview && vercel build`

In addition, `grep -rn "EmailValue\|2024-01\|getColumnIds(this.boardId" lib/integrations/monday.ts` returns nothing.

**Contract preservation:** each SOT claim is checked against the final code. The `Last verified` footers name the commit.

- [x] **Implementation handoff:** source-of-truth commit `5365649f`. Fable owns Step 5.

- [x] **Step 1: Edit each document.** Describe shipped behavior in the present tense, citing file paths and the spec's column map, subjects and states.
- [x] **Step 2: Check for stale text.** `grep -rn "registration_meta\|upsertCoach\|Monday" docs/source-of-truth` and fix any contradiction.
- [x] **Step 3: Run the verification contract.** If needed, run `pnpm exec tsx scripts/db-roles/scan.ts --candidate` and copy only the changed fingerprint lines.
  - The role check and local Vercel preview build passed. Full lint reported one error and three warnings. Full unit ran 978 tests and reported seven messaging failures. Fable accepted the existing lint findings on 2026-12-05 and reproduced the same seven `resolveRecipients` failures on `main` at `f6488a6`. Those failures are tracked in the shared backlog. All 97 focused registration tests passed.
- [x] **Step 4: Commit** with message `Registration rebuild: source of truth and reachability`.
- [ ] **Step 5: Push and open the PR.**
  - The PR body identifies the tracked receipt migration `20261206034016` and the Supabase Preview assertion. Fable owns the push, PR and hosted checks.
  - It lists Scott's live checks: one registration per fee path, the Monday item, the emails, and the SendGrid sender for cyber@syned.org.
  - It says the PR supersedes PR #142.
  - Then `gh pr checks --watch`. Do not merge.
