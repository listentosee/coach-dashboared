# Mailer: email and message coaches

**Date:** 2026-12-16 · **Status:** Design approved in chat by Scott 2026-12-16 (three sections, "Looks right"); written spec approved 2026-12-16 ("Yes, respect it."), with D7 · **Path:** architectural · **Branch:** `feat/mailer-coach-sends`

## 1. Intent

Scott, 2026-12-16: "I want to be able to email and message coaches from the mailer."

Today the Mailer at `/dashboard/admin-tools/mailer` reaches competitors only (email and/or the student dashboard). Admins can message all coaches only from the messaging workspace, and there is no bulk email to coaches. Success means an admin composes once in the Mailer and sends email, an in-app inbox announcement, or both to all enabled coaches or to selected coaches, and the coach send then shows up in Campaign History with the same delivery stats as a competitor send.

## 2. Decisions (Scott, 2026-12-16)

| # | Decision | Scott's words |
|---|---|---|
| D1 | Recipients are either all enabled coaches (the default) or coaches the admin picks. Disabled coaches are excluded from both the send and the picker. | "I want a combo of both A and B but al disabled coaches should be excluded from send and selection." |
| D2 | Assistant coaches are included in All and can be picked, labeled as the assistant to their head coach. | "Include, pickable (Recommended)" |
| D3 | The in-app message is a read-only announcement sent only to the chosen coaches. A reply opens a DM with the sender, as today. | "Announcement (Recommended)" |
| D4 | Email goes to the coach's alert address when one is set, otherwise to the account email. The alerts on/off toggle is ignored, because these are admin notices. | "Override, else account (Recommended)" |
| D5 | Full parity with competitor campaigns: Campaign History, per-recipient delivery stats, drafts, "Use as template". | "Full parity (Recommended)" |
| D6 | Approach 1: reuse the campaigns table and add a coach recipients table. | "Yes, Approach 1" |
| D7 | Coach emails respect the configured SendGrid unsubscribe group. An unsubscribed coach is recorded as `dropped`, and still receives inbox announcements. | "Yes, respect it. They will still get the app messaging system messages." |

## 3. Design

### 3.1 Composer

- A new top control, **Send to: Competitors | Coaches**, defaulting to Competitors. Competitors mode is unchanged.
- Coaches mode offers two channels, **Email** and **Coach inbox**, and at least one must be chosen. The student-dashboard option and the competitor audience and coach-filter controls are hidden.
- Recipients are **All enabled coaches** (the default) or **Pick coaches**. Pick shows a searchable checklist of enabled coaches, and assistants appear as "Assistant to <head coach name>" (D2). Pick with nothing ticked disables Send.
- When email is chosen, the dry run returns the email recipient count and skip counts by reason (`no_email`, `disabled`). The inbox count is the number of coaches who resolve to enabled.
- Drafts save the audience, the channels and the selection. "Use as template" on a coach campaign restores Coaches mode with its channels and selection. Selected coaches who have since been disabled are dropped silently when the draft or template loads.
- The card title becomes "Compose Announcement". The description reflects the selected mode.

The coach list for the picker comes from the existing page query (`excludeDisabledCoaches`, `role = 'coach'`) plus each active `coach_assistants` row (`status = 'active'`) to label assistants. No new endpoint.

### 3.2 Data (one migration)

`YYYYMMDDHHMMSS_mailer_coach_sends.sql`, idempotent, sorting after production's latest version.

**`competitor_announcement_campaigns`**, new columns:

| Column | Type | Meaning |
|---|---|---|
| `audience` | `text not null default 'competitors'`, check in (`competitors`, `coaches`) | Which recipient table this campaign uses. |
| `post_to_inbox` | `boolean not null default false` | Coach inbox announcement requested. Check: only when `audience = 'coaches'`. |
| `send_email` | `boolean`, null for competitor campaigns | Email channel requested, so an inbox-only draft or template reloads without email. Check: null unless `audience = 'coaches'`. |
| `coach_recipient_ids` | `uuid[]` | Picked coaches; null means all enabled coaches. Check: null unless `audience = 'coaches'`. |
| `inbox_conversation_id` | `uuid references conversations(id) on delete set null` | The announcement conversation the send created. |

A further check rejects `post_to_dashboard` on a coach campaign. The existing `coach_app` column grant (UPDATE on `status` and `completed_at` only) is unchanged; `coach_admin` writes the new columns under its existing table privileges.

**`coach_announcement_recipients`** (new), mirroring `competitor_announcement_recipients`:

`id`, `campaign_id → competitor_announcement_campaigns(id)`, `coach_id → profiles(id)`, `email`, `status` (the competitor table's current status set, `unconfirmed` included), `skip_reason`, `error`, `opened_at`, `clicked_at`, `created_at`, `updated_at`. It has the same two indexes, RLS enabled, and the same grant set as the competitor table: `coach_admin` INSERT, SELECT and UPDATE; `coach_app` SELECT and UPDATE. Nothing is granted to `anon`, `authenticated` or `PUBLIC`; admin pages read it through the workload client. This table holds coach data only, so the student season archive does not touch it.

**`get_campaign_stats(p_campaign_id)`**: same signature and return shape. It counts `coach_announcement_recipients` when the campaign's audience is `coaches`, and otherwise the competitor table.

**`create_announcement_and_broadcast(p_title text, p_body text, p_recipient_ids uuid[])`**: a new three-argument overload with no default, so PostgREST calls naming two arguments still resolve to the unchanged two-argument function. It runs the same admin check, inserts members only for listed profiles with `role = 'coach'` and `disabled_at is null`, adds admins as today, inserts the message, and returns the conversation ID. If no listed ID resolves to an enabled coach it raises an exception and creates nothing. EXECUTE grants mirror the two-argument function. A definer is needed here, and the central-data-access ruling permits one where grants and policies cannot express the rule: the conversation, its members and the message must commit together, and the sender-binding trigger requires the sender's membership before the message insert. Neither can be done atomically through separate Data API writes.

### 3.3 Recipient resolution (shared helper)

`lib/messaging/coach-announcement.ts` exports `resolveCoachRecipients(client, { coachIds })`. With `coachIds` null it returns all enabled coaches; with a list, only those that are enabled. Each recipient carries `coachId` and `email = email_alert_address || email` (D4). A recipient with no address is skipped with reason `no_email`. A picked ID that is disabled or not a coach is skipped with reason `disabled`. The helper never logs names or addresses.

### 3.4 Send route

`POST /api/messaging/announcements/coaches/send`. The handler calls `getUser()`, checks the admin role with `isUserAdmin`, and validates the body with Zod:

```
{ subject, body, dryRun?, coachIds?: uuid[] (min 1 when present),
  sendEmail: boolean, postToInbox: boolean }  // at least one channel true
```

Order:

1. Resolve recipients (§3.3). A dry run returns `{ emailRecipientCount, inboxRecipientCount, skippedCount, skippedReasons }` and stops.
2. Insert the campaign with `audience = 'coaches'`, `post_to_inbox`, `coach_recipient_ids`, `body_html` rendered by `marked`, and `status` set to `pending` when email is requested, otherwise `sent` with `completed_at` now. This uses the central workload client, as the competitor route does.
3. When the inbox is requested, call the three-argument RPC with the admin's cookie session (`createServerClient()`), passing the resolved enabled coach IDs, then save `inbox_conversation_id`.
4. When email is requested, insert `coach_announcement_recipients` rows (`queued`) and enqueue `competitor_announcement_dispatch` with `{ campaignId }`.
5. Write an `activity_logs` row with the campaign ID, the channels and the counts. It contains no names or addresses.

### 3.5 Drafts

The draft routes (`.../competitors/drafts` and `.../drafts/[id]`) accept and return `audience`, `postToInbox`, `sendEmail` and `coachIds`, defaulting to competitors for older drafts. Path names stay as they are; renaming routes is out of scope.

### 3.6 Email delivery

`competitorAnnouncementDispatch` reads the campaign's `audience` and loads queued rows from the matching recipients table. Coach personalizations carry `custom_args { email_type: 'coach_announcement', campaign_id, coach_id }`. Sender, batching and status transitions are unchanged. The configured unsubscribe group (`SENDGRID_UNSUBSCRIBE_GROUP_ID`) applies to coach sends too (D7), so a coach who unsubscribed shows as `dropped`; the inbox announcement still reaches them.

`app/api/sendgrid/events/route.ts` gains a `coach_announcement` branch that mirrors the competitor branch: it updates the recipient row matched on `(campaign_id, coach_id)` and marks the campaign `sent` once every recipient reaches a terminal status. (The 2026-12-02 recorder RPC was retired; the route writes directly.)

### 3.7 Campaign History

The page query adds `audience` and `post_to_inbox`. The table shows an audience badge (Competitors or Coaches) and an Inbox marker for coach campaigns. Stats come from `get_campaign_stats` with no client change.

## 4. States and failure paths

Campaign status runs `pending → sending → sent | failed`, as today. An inbox-only coach campaign is inserted as `sent`.

| Situation | Result |
|---|---|
| The inbox RPC fails | The campaign is marked `failed`; no email rows or job; the route returns 500 with a fixed message. |
| The RPC finds no enabled recipient (all picked coaches disabled since the dry run) | The same as above, with a 400 telling the admin to reselect. |
| The inbox post succeeds, then recipient insert or enqueue fails | The campaign is marked `failed`, and the response says "Posted to coach inbox; email not queued". This mirrors `publishedWithoutConfirmedEmail` in the competitor route. Re-sending is a new campaign. |
| A coach is disabled between the dry run and the send | Dropped at send-time resolution and counted in `skippedReasons.disabled` for an explicit pick. |
| No email recipients after skips, with email requested | The job runs and marks the campaign `sent` with 0, as today. |
| Duplicate job run | The handler skips a campaign that is not `pending`, as today. |
| A coach with alerts enabled receives the inbox post | The unread digest may also email them later. Accepted. |

## 5. Out of scope

- The messaging workspace's own "Announcement" mode stays as it is.
- Student-dashboard posts for coaches, or a new coach-facing announcements panel.
- Filtering by division, region or approval state.

## 6. Testing

- **Unit (Vitest):** `resolveCoachRecipients` (all vs picked, disabled excluded, override address, `no_email` skip); the send route (auth, validation, dry run, each channel alone and both, every failure row in §4); draft routes with the new fields; the dispatch handler choosing the table and its `custom_args`; the webhook coach branch; the composer (mode switch, picker, assistant labels, Send disabled with an empty pick, template restore).
- **Migration replay** (`pnpm db:roles:anon:replay`), with an assert file proving: the new table's grants and no `anon`/`PUBLIC` access; the campaign check constraints; `get_campaign_stats` counting the coach table; the three-argument RPC excluding disabled coaches, raising on an empty effective list, and leaving the two-argument call unchanged.
- **Lint, typecheck and `vercel build`** before push.
- **Production check after merge**, with synthetic coaches and Scott: an email-only, an inbox-only and a combined send to picked coaches; delivery and open recorded; the inbox announcement visible only to the picked coaches; a disabled coach absent from the picker.

## Prior Art and Sanctioned Primitives

Capabilities audited: Bulk email with per-recipient delivery tracking; asynchronous dispatch; in-app broadcast to a chosen set of coaches; exclusion of disabled coaches; assistant labeling; admin-scoped data access; drafts and templates; Markdown to HTML; form validation and UI.

Leveraged components: SendGrid v3 Mail Send and Event Webhook; PostgREST RPC via supabase-js; PostgreSQL function overloading; the repository's job queue, central workload client, campaign tables and messaging RPC; `marked`; Zod; shadcn/ui; Sonner.

Current official docs and sanctioned primitives:

- **SendGrid Mail Send**, `personalizations[].custom_args`: per-personalization values travel with the message and come back in Event Webhook payloads. Personalization keys override message-level keys, and the total must stay under 10,000 bytes. Sources: [Mail Send](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send), [Personalizations](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/personalizations), [Unique Arguments](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/unique-arguments).
- **SendGrid Event Webhook**: delivered, bounce, dropped, open and click events carrying those `custom_args`. Source: [Event Webhook Reference](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event).
- **PostgREST functions as RPC**: overloads that differ by argument count are supported. Overloads sharing argument names with different types return PGRST203. The new three-argument overload, which has no default, therefore cannot shadow the two-argument call. Source: [Functions as RPC](https://docs.postgrest.org/en/latest/references/api/functions.html).

Repository precedent:

- `lib/jobs/handlers/competitorAnnouncementDispatch.ts`: batching by 1000, `custom_args`, status transitions and the unsubscribe group.
- `app/api/sendgrid/events/route.ts`: the competitor branch's recipient match and campaign completion.
- `app/api/messaging/announcements/competitors/send/route.ts`: order of operations and partial-failure response (`publishedWithoutConfirmedEmail`).
- `create_announcement_and_broadcast` in `20261207210000_disabled_coach_guards.sql`: the admin check, member insert with `disabled_at is null`, and admins added.
- `lib/coaches/disabled.ts` (`excludeDisabledCoaches`) and `coach_assistants` (`20261208100000_coach_assistants_and_roster_owner.sql`).
- The central workload client (`authentication-standards.md`, Central workload client), and the competitor recipients table's grants in `20261202213000_central_workload_access.sql`.

Custom mechanisms approved: None. The only new database routine is an overload of the existing broadcast function. It is a definer because the conversation, its members and the message must commit together under the sender-binding trigger (§3.2), which grants and policies cannot express, as the 2026-12-02 central-data-access ruling allows.

## Source-of-Truth Impact

- **Consulted:** `architecture/messaging-architecture.md` (announcement rules, email drafts, `coach_app` campaign column grant), `architecture/authentication-standards.md` (central workload client, definer rule, assistants), `features/coach-email-notification-spec.md` (address override, assistants eligible), `features/student-dashboard.md` (publishing), `operations/job-queue-playbook.md`, `architecture/api-route-inventory.md`, `operations/db-migration-runbook.md`.
- **Binding invariants kept:** disabled coaches are never messaged or listed; announcements are read-only and a reply opens a DM; `coach_app` keeps UPDATE on campaign `status` and `completed_at` only; no PII in logs; anon never reaches internal data; merging applies the migration to production.
- **Conflicts:** none.
- **Updates in the same PR:** `messaging-architecture.md` (new "Coach announcements from the Mailer" section, the RPC overload, the recipients table and grants); `coach-email-notification-spec.md` (admin announcement emails use the override address and ignore the toggle); `job-queue-playbook.md` (`competitor_announcement_dispatch` serves both audiences); `api-route-inventory.md` (new route); `student-dashboard.md` (the Mailer's mode control); each bucket README status table and `Last verified` footer.
