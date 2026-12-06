# Monday Status write and welcome webhook — design (2026-12-06)

Scott approved this design on 2026-12-06 after these answers:
- Use the board's existing labels.
- Fee-waived coaches get "Form Submision".
- The webhook re-reads the item before acting.
- The welcome email uses the SendGrid "Coach Dashboard Invitation" template, rewritten for "Coach Dashboard Only": it tells coaches to sign in and has one Coach Library button.

## Authority (quoted)

- **Scott, 2026-12-06:** "We need to change the way the monday record is written with these conditions: Scholarship: Change the status field to "Scholarship Approval". Payment Required: Change status field to "Payment Confirmation Required"."
- **Scott, 2026-12-06:** "We also need to create a webhook that will send a welcome email when the monday status field changes to "Complete" meaning form is verified complete, Scholarship approved, or Payment received."
- **Scott, 2026-12-06, on links:** "links need to be modified to our current "Coach Dashboard Only" approach. This body lives on SendGrid as a template. I would like to pull it in so we only send through sendgrid and not deal with their templating system."
- **Standing rule:** no route reaches `anon` for internal data. Like the Zoho webhook, this route is a signed-out ingress. It returns no data and acts only on what it reads back from Monday.

## Facts (verified 2026-12-06)

- **Board:** Registered Coaches `9846525471`. The Status column is `status5` (type status). Its labels:
  - `0` Form Submision (spelled this way on the board)
  - `4` Completed
  - `7` Scholarship Approval
  - `8` Payment Confirmation Needed

  Form State is `dropdown_mkwhth7p`. The app already writes `Submitted`, `Scholarship` and `Payment` to it.
- **Existing board automations:**
  - Create-time automations set Status from Form State: Payment→8, Scholarship→7, Submitted→0. New items also default to 0.
  - These fire only on item creation, so a returning coach whose item is updated gets no Status change.
  - A "When Status changes to Completed, send a webhook" automation (`484471888`) exists. It has been deactivated.
- **Monday webhooks** ([reference](https://developer.monday.com/api-reference/reference/webhooks)):
  - URL check: Monday POSTs `{"challenge": "<token>"}`, and the endpoint must return the same JSON.
  - Signing: only webhooks created with an integration app token carry a JWT. Board automation and personal-token webhooks have no documented signature.
  - Payload: `event.boardId`, `event.pulseId`, `event.columnId`, `event.value.label.{index,text}`.
  - Retries: once a minute for 30 minutes.
- **Database access:** with no session, the central factory resolves `coach_app` (`lib/supabase/workload-role.ts`). `coach_app` already holds SELECT/UPDATE on `profiles`, and SELECT/INSERT on `activity_logs`, where SELECT is limited to `coach_registration_email_sent` rows. Webhook verifier secrets are read by `coach_ingress`, e.g. `zohoVerify` → `ZOHO_WEBHOOK_SECRET` in `deploy/db-roles/vault-readers.json`. The signed-out school lookup reads `mondayApi` with `coach_app`.

## Behaviour

### 1. Status write (finish step)

`buildCoachColumnValues` writes `status5` as `{ label: <text> }` on create and on update:

| Registration | Form State (unchanged) | Status |
|---|---|---|
| Fee waived | Submitted | Form Submision |
| Scholarship requested | Scholarship | Scholarship Approval |
| Payment | Payment | Payment Confirmation Needed |

- Keep the label strings exact. Put them in one exported map next to `coachStatusLabel`.
- Add `status: 'status5'` to `MONDAY_COACH_COLUMNS`. It always carries a value, so the update loop never sends `null` for it.
- **Owner step after deploy:** Scott may turn off the three create-time Status automations and the default-value automation. They write the same values, so leaving them on does no harm.

### 2. Welcome webhook `POST /api/monday/webhook?key=<secret>`

Each step runs in order.

1. **Admission.**
   - Read `MONDAY_WEBHOOK_SECRET` through a new `mondayWebhookVerify` reader for the `coach_ingress` role.
   - Compare it with the `key` query value using `crypto.timingSafeEqual` on equal-length buffers.
   - A missing or wrong key returns 401 and reads no body.
   - If the credential is unavailable, return 503.
   - Apply `rejectPublicRateLimit` with `RATE_LIMITS.serviceBroker` (120 per minute) before the key check. Monday sends from shared egress, so the default 10-per-minute budget would throttle a bulk Status change (audit change, 2026-12-06).
2. **Challenge.** If the JSON body has a string `challenge`, return `{ challenge }` with 200.
3. **Trigger only.**
   - Parse `event.boardId` and `event.pulseId` as numeric strings with Zod. Ignore every other field, including the label.
   - If they are missing or invalid, return 200 with an `ignored` result (no retry).
4. **Re-read.**
   - Read the item with `MondayClient` and the `coach_app` Monday token, fetching `board { id }` and `status5` text.
   - Continue only if the board is `9846525471` and the Status text is exactly `Completed`. Otherwise return 200 `ignored`.
   - A Monday failure returns 502, so Monday retries.
5. **Recipient.**
   - Select the profile where `monday_coach_id = pulseId`, `role = 'coach'`, `coach_registration_pending = false`, and `registration_meta->>'version' = '2'`.
   - If no profile matches, return 200 `ignored`. This covers coaches from earlier seasons and items with no dashboard account.
   - Send to `profiles.email` only, never Monday's email column.
6. **Once only.**
   - Check `activity_logs` for an `action = 'coach_registration_email_sent'` row with `metadata.kind = 'welcome'` for that user, the same check the finish step uses.
   - If a receipt exists, return 200.
   - Otherwise send with `sendEmailAlert`, using the season sender. Then insert the receipt.
   - A failed send returns 502, so Monday retries. A failed receipt write is logged and returns 200: the mail is already sent, and a retry could send it twice.
7. **Logging.** Log fixed reason codes only, never names, emails or provider text.

**Monday side (owner step):** set the existing automation `484471888`'s URL to `https://coach.cyber-guild.org/api/monday/webhook?key=<MONDAY_WEBHOOK_SECRET>`, or recreate it, and activate it. Monday's challenge is answered by step 2.

### 3. Welcome email

- Add `'welcome'` to `RegistrationEmailKind` and to `REGISTRATION_SEASON.emails`. The welcome is not returned by `selectRegistrationEmails`.
- **Subject:** `Ready, Set, Go Coaches!!!`
- **Body:** the content of `docs/forms/Email Bodies/Coach Dashboard Invitation.html` (the SendGrid "Coach Dashboard Invitation" template), carried into the repo as the season HTML. Keep its layout, header image and button styling, with these edits:
  - `{{LastName}}` becomes `{{lastName}}`. `renderRegistrationEmail` gets an escaped `lastName` value.
  - "Your registration is complete and you may now register on the Coach Dashboard." becomes "Your registration is complete and your Coach Dashboard is ready."
  - "To create your coach account, select register and use the same email address you used for the Mayors Cup registration. The system will verify you and take you right into the dashboard." becomes "Sign in with the email address and password you used to register."
    - The bookmark sentence and its link stay, changed to `https://coach.cyber-guild.org`.
  - "Use the links below to view the recent training we had for coaches and a workflow document with further detailed instructions." becomes "Training materials and the workflow document are in the Coach Library on your dashboard."
  - The VIDEO TRAINING SESSION (Vimeo) and COACH WORKFLOW DOCUMENT (syned.org) buttons become one COACH LIBRARY button to `https://coach.cyber-guild.org/dashboard/library`.
  - The header image URL changes from `http://` to `https://` on the same SendGrid CDN host.
- `renderRegistrationEmail` must still produce a plain-text part. Check that the button links show up in it.

## Prior Art and Sanctioned Primitives

Capabilities audited: Monday Status write, Monday item re-read, webhook URL verification, webhook authenticity, one-time email delivery, email rendering, credential reads, public rate limit.
Leveraged components: Monday API (GraphQL and board automations), SendGrid v3 mail send (through `sendEmailAlert`), Supabase Vault (through `readCredential`), Node `crypto.timingSafeEqual`.

- **Monday API:**
  - Official docs: [Webhooks](https://developer.monday.com/api-reference/reference/webhooks), [Status column](https://developer.monday.com/api-reference/reference/status).
  - Sanctioned primitives:
    - Write Status with `change_multiple_column_values` and `{ label }`.
    - Use the board automation "When status changes to something, send a webhook" (recipe 130).
    - Echo the challenge.
  - Repository precedent: `MondayClient.upsertCoach` and `requestGraphql`.
  - Deviation: the app re-reads the item instead of verifying a JWT. Board automations are not signed, and the signed path needs a Monday integration app (Scott chose re-read on 2026-12-06).
- **Inbound webhook admission:** the repository precedent is `app/api/zoho/webhook/route.ts`, which reads a `coach_ingress` verifier credential and compares in constant time. No deviation.
- **Email:** the repository precedent is the finish step's `sendRegistrationEmails`: `sendEmailAlert` with season HTML, and receipts in `activity_logs`. No deviation.
- **Credentials:** use `readCredential` with a `vault-readers.json` entry, rendered by `pnpm db:roles:render`. No deviation.

Custom mechanisms approved: none.

## Source-of-Truth Impact

- **Canonical documents consulted:**
  - `integrations/monday-integration.md`
  - `features/coach-email-notification-spec.md`
  - `architecture/authentication-standards.md`
  - `architecture/api-route-inventory.md`
  - `deploy/db-roles/vault-readers.json`
- **Binding invariants:**
  - No PII in logs.
  - Signed-out routes return no internal data.
  - Credentials come only from named Vault readers.
  - `supabase/migrations/` stays the deployed source of truth. Do not apply migrations by hand.
  - One email per receipt kind per coach.
- **Conflicts discovered:**
  - The email body tells coaches to register, but they already have accounts. Resolved by the copy edits above.
  - The board labels differ from Scott's wording. Resolved: use the board labels.
- **Required documentation updates:**
  - `monday-integration.md`: column map row for `status5`, and a new "Welcome webhook" section.
  - `coach-email-notification-spec.md`: the welcome email and its trigger.
  - `authentication-standards.md`: public route gates (the Monday webhook key).
  - The generated route inventory row and the db-roles snapshots.
  - The bucket README rows.

## States and failure paths

Registration finishes, and Status is Form Submision, Scholarship Approval or Payment Confirmation Needed. A person sets Status to Completed, and Monday POSTs to the route.

| Outcome | Response | Monday retries? |
|---|---|---|
| Wrong or missing key | 401 | — |
| Credential unavailable | 503 | Yes |
| Invalid event, board isn't Registered Coaches, Status isn't Completed, no matching profile, or receipt already exists | 200 `ignored` | No |
| Monday read failure or send failure | 502 | Yes |
| Mail sent but receipt write failed | 200, logged | No |

Setting Status back to Completed later sends nothing, because the receipt already exists.

## Tests

- **Status map:** each fee path writes the right `status5` label on create and update, and the update loop never nulls `status5`.
- **Route:**
  - The key is checked before the body is read.
  - The challenge is echoed.
  - Payload label text is ignored: a forged `Completed` with the real item not Completed sends nothing.
  - Wrong board → ignored.
  - Non-v2 or pending profile → ignored.
  - An existing receipt → no send.
  - Send failure → 502 with no receipt.
  - Receipt failure → 200.
  - No PII appears in logger calls.
- **Email:** the welcome renders `lastName` escaped, contains the Coach Library link and no Vimeo or syned.org link, and has a text part.

## Delivery

- **Branch:** `feat/monday-welcome-webhook`, in a worktree with its own `pnpm install`.
- **Migration:** one new reader migration from `pnpm db:roles:render`. The version must sort after `20261206034016`.
- **Gates:**
  - `pnpm db:roles:check`
  - `pnpm lint:patterns --check`
  - Focused tests
  - `vercel build`
  - The Supabase Preview check
- **Ownership:** Codex commits. Fable audits, pushes and opens the PR.
- **Owner steps after merge:** add the `MONDAY_WEBHOOK_SECRET` Vault secret, point and activate the Monday automation, and optionally turn off the create-time Status automations.
