# Admin Notification Specification

## Data Model
- **admin_alert_queue**
  - `recipient_id` (auth.users.id), `message_id` (messages.id), `created_at`.
  - Unique index on `(recipient_id, message_id)` prevents duplicate enqueues.
  - RLS and the central workload grants protect the queue.
- **messages**: standard message rows; enqueue uses `conversation_members` membership to find admins.
- **profiles**: `email`, `email_alert_address`, name fields. Used for targeting emails.
- **alert_log** (shared): optional downstream logging if needed.

## Enqueue Flow (per-message)
- Route: `POST /api/messaging/conversations/[id]/messages`
  - After inserting a message, uses the central database client to:
    - Select `conversation_members` for the conversation (excluding sender and members whose `muted_until` is in the future).
    - Filter members with `profiles.role = 'admin'`.
    - Upsert rows into `admin_alert_queue` for each admin recipient and the new `message_id`.
  - Message send is not blocked if enqueue fails (errors logged).

## Job/Processor
- Job: `admin_alert_dispatch` (registered in `lib/jobs/handlers/adminAlertDispatch.ts`)
  - Reads all rows from `admin_alert_queue`.
  - Groups by `recipient_id`, counts messages.
  - Fetches recipients from `profiles` with `email_alert_address`, `email`, `full_name`, `first_name`.
  - Target email: `to = email_alert_address || email` (override honored).
  - Sends one email per admin via the app’s SendGrid `sendEmailAlert` module with `templateData.messages = pendingMessages.length`.
  - On success, deletes processed queue rows for that recipient/message_ids to avoid resends.
  - Summary output includes per-recipient results.
- Scheduling: create a recurring job (`admin_alert_dispatch`) via Admin Tools → Job Queue; recommend every 5 minutes.
- High-priority bypass: when `POST /api/messaging/conversations/[id]/messages` is called with `highPriority: true`, the route enqueues an immediate `admin_alert_dispatch` job (`force: true`, `windowMinutes: 5`) in addition to writing to the queue, so latency-sensitive notifications do not wait for the recurring tick. Admins who muted the conversation are not queued, so a high-priority message reaches only unmuted admins; if none remain, no job is enqueued. Inbox rows and the reader show a "High priority" badge.

## Email sender

The application sends alerts directly through SendGrid. B8 retired the legacy Supabase Edge Function source after the hosted delivery check.
- `lib/integrations/sendgrid/send-email-alert.ts` also serves the coach unread route and the parent-email verification job. The module reads `sendgridMail` through the `coach_app` Vault reader and calls SendGrid directly.

## Behavior Summary
- Exactly one email per admin per batch of new messages (deduped by queue uniqueness).
- Admin email override is honored; falls back to base email if no override.
- No unread-count dependence; driven by queued message events.

## Deployment/Config
- Ensure migration `20251120180000_admin_alert_queue.sql` applied (table, index, RLS).
- Admin alert job must be scheduled in the job queue.
- The Vercel runtime uses the central Supabase workload client for job data. Configure `SENDGRID_FROM_EMAIL` and `SENDGRID_TEMPLATE_ID` for admin alerts. `SENDGRID_FROM_NAME` defaults to `Coach Dashboard`, and `SENDGRID_SANDBOX_MODE=true` validates the payload without delivery. The SendGrid credential is enrolled in Vault.

## Flow Diagram (Messaging + Job Queue)
```
POST /conversations/{id}/messages
          ↓ insert
      messages
          ↓ database workload
  conversation_members
          ↓ admins only
  admin_alert_queue (recipient_id, message_id)
          ↓ dedup by unique idx

job_queue (admin_alert_dispatch)
          ↓ every run
   read queue rows
          ↓ group by recipient_id, count messages
   fetch profiles (email_alert_address || email)
          ↓ one email per admin (app SendGrid sender)
   delete processed queue rows
          ↓
      job success
```

---

**Earlier verification:** 2026-05-03 against commit `e5b937b9`. The Vercel worker environment names were verified against the handler and config source on 2026-12-01. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). The direct SendGrid request and response contract was verified locally on 2026-12-03. The B8 production check confirmed one admin alert sent by the app and received on 2026-12-03. On 2026-12-03 local tests verified recipient selection, SendGrid template input and queue deletion only after email acceptance.
**Notes:** Verified `admin_alert_queue` table + RLS, `admin_alert_dispatch` handler, the in-app SendGrid sender, and the `highPriority` immediate-enqueue path in the messages route. Note: doc says "name is admin alert job — recommend every 5 minutes" — actual cadence is admin-configured and not enforced in code.

History: delivery design before the 2026-12-03 retirement — [archived specification](../../history/sot/retired-text-message-notifications.md).

**Last verified** on 2026-12-03 for B8 A6. The hosted worker dispatched the test alert through the in-app sender and the recipient confirmed delivery.

**Mute change** on 2026-12-06: the send route skips admins whose `muted_until` is in the future (`lib/coach-messaging/send-route-alerts.test.ts`). Not yet checked against a hosted send.
