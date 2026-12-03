# Retired text-message notification design

Archived 2026-12-03 when the project removed the text-message sender. The current email behavior is documented in the coach and admin email specifications.

# Admin Notification Specification

## Data Model
- **admin_alert_queue**
  - `recipient_id` (auth.users.id), `message_id` (messages.id), `created_at`.
  - Unique index on `(recipient_id, message_id)` prevents duplicate enqueues.
  - RLS enabled; policy `admin_alert_queue_service_rw` allows service-role only.
- **messages**: standard message rows; enqueue uses `conversation_members` membership to find admins.
- **profiles**: `email`, `email_alert_address`, name fields. Used for targeting emails.
- **alert_log** (shared): optional downstream logging if needed.

## Enqueue Flow (per-message)
- Route: `POST /api/messaging/conversations/[id]/messages`
  - After inserting a message, uses **service-role** client to:
    - Select `conversation_members` for the conversation (excluding sender).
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
- High-priority bypass: when `POST /api/messaging/conversations/[id]/messages` is called with `highPriority: true`, the route enqueues an immediate `admin_alert_dispatch` job (`force: true`, `windowMinutes: 5`, `allowSms: false`) in addition to writing to the queue, so latency-sensitive notifications do not wait for the recurring tick.

## Email sender
- `lib/integrations/sendgrid/send-email-alert.ts` also serves the coach unread route and the parent-email verification job. The module reads `sendgridMail` through the `coach_app` Vault reader and calls SendGrid directly.
- SMS is disabled for admins in this flow (`allowSms` unused); emails only.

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
          ↓ service role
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

**Last verified:** 2026-05-03 against commit `e5b937b9`. The Vercel worker environment names were verified against the handler and config source on 2026-12-01. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). The direct SendGrid request and response contract was verified locally on 2026-12-03. Hosted delivery remains a release check.
**Notes:** Verified `admin_alert_queue` table + RLS, `admin_alert_dispatch` handler, the original Edge sender, and the `highPriority` immediate-enqueue path in the messages route. Refreshed env-var guidance to mention the new `SUPABASE_SECRET_KEY` (Phase A) with legacy fallback. Note: doc says "name is admin alert job — recommend every 5 minutes" — actual cadence is admin-configured and not enforced in code.

---

# Coach Notification Specification

## Data Model
- **profiles**: columns `email`, `mobile_number`, `email_alerts_enabled`, `email_alert_address`, `sms_notifications_enabled`, `last_unread_alert_at`, `last_unread_alert_count`.
- **alert_log**: records each alert attempt (`coach_id`, `channel`, `unread_count`, `sent_at`, `error_text`). RLS enabled.
- **RPC** `public.fetch_unread_alert_candidates(p_window_minutes int DEFAULT 1440, p_coach_id uuid DEFAULT NULL, p_force boolean DEFAULT false, p_roles text[] DEFAULT ARRAY['coach'])`
  - Returns unread candidates with `email_alert_address` and `sms_notifications_enabled`.
  - Filters by unread count changes/cooldown; `p_roles` limits roles (use `NULL` or include `coach`).

## Senders
- The app’s `lib/integrations/sendgrid/send-email-alert.ts` module sends the selected address using the `coach_app` Vault reader for `sendgridMail`. Input here is `{ to, templateData, coachId }`.
- **send-sms-notification**: Supabase Edge Function; Twilio/AWS via service-role auth. Skips send when `SMS_PROVIDER=disabled`.

## Server Code & Flow
- **Internal API** `/api/internal/notifications/unread`
  - Auth via `x-internal-automation-secret`.
  - Calls `fetch_unread_alert_candidates` with provided `windowMinutes`, `coachId`, `force`, `roles`, `allowSms`.
  - For each candidate:
    - Email target: `alertEmail = candidate.email_alert_address || candidate.email`.
    - Sends the email template through the app’s SendGrid module.
    - Optional SMS when `allowSms && sms_notifications_enabled && mobile_number`.
    - Writes `alert_log` rows per channel; updates `last_unread_alert_*` on success.
- **Job handler** `sms_digest_processor` (registered in job handlers)
  - Invokes the internal route with payload parameters (windowMinutes, force, coachId, roles).
  - Driven by the job queue (manual or recurring).
- **Settings UI** `/dashboard/settings`
  - Stores `email_alert_address` override and `email_alerts_enabled`.
  - Toggle writes to `profiles` via client Supabase calls.

## Deployment/Config
- Email-only runs use the app SendGrid configuration and `coach_app` Vault reader. SMS-enabled runs still check the Supabase service key and Edge URL before any send. The `send-sms-notification` Edge Function deploys separately.
- If deployment protection is enabled on Vercel, include bypass header (`x-vercel-protection-bypass`) in automation calls. The job handler (`smsDigestProcessor.ts`) automatically attaches this header from `INTERNAL_JOBS_BYPASS_TOKEN` / `VERCEL_AUTOMATION_BYPASS_SECRET` / `VERCEL_AUTOMATION_BYPASS_TOKEN` if set.
- Internal route auth: `INTERNAL_AUTOMATION_SECRET` (or legacy `INTERNAL_SYNC_SECRET`) shared between job handler and `/api/internal/notifications/unread`.

## Behavior Summary
- Coaches receive unread-count alerts (email by default; SMS optional).
- Override is honored: if `email_alert_address` is set, all coach alerts use it; otherwise base `email`.
- Cooldown/unread gating handled by `fetch_unread_alert_candidates`; `force` bypasses cooldown but still requires unread > 0.

## Flow Diagram (Messaging + Job Queue)
```
Coach settings (email_alert_address, email_alerts_enabled)
          ↓ (stores override)
      profiles
          ↓
      job_queue (sms_digest_processor)
          ↓ every run
  /api/internal/notifications/unread
          ↓
fetch_unread_alert_candidates
          ↓ candidates?
      ┌───────────────┐
      │ none          │────→ summary: 0
      │ has rows      │
      └───────────────┘
          ↓
  Send email (app SendGrid sender)
  Send SMS (send-sms-notification, optional)
          ↓
  alert_log + last_unread_alert_*
          ↓
      job success
```

---

**Last verified:** 2026-05-03 against commit `e5b937b9`. The Vercel unread-route environment names were verified against the route source on 2026-12-01. On 2026-12-03 local fixtures verified email-only delivery tracking with the app sender and the existing unavailable-SMS preflight. Hosted delivery remains a release check.
**Notes:** Verified profiles columns, `alert_log` table + RLS, RPC signature for `fetch_unread_alert_candidates` (matches migration `20251119140000_update_fetch_unread_alert_candidates.sql`), `/api/internal/notifications/unread` route, and `sms_digest_processor` handler in `lib/jobs/handlers/smsDigestProcessor.ts`. Refreshed env-var guidance for the Phase A `SUPABASE_SECRET_KEY` rotation and added detail on automation secret + Vercel bypass header.

---

# Email + SMS Notification Coding Specification

> **Status (2026-05-03): SHIPPED — spec amended to match current names.** The data-model, RPCs, Edge Functions, and job handler described below are live. The original spec proposed renaming the SMS column and the processor handler; **that rename was not executed and is no longer planned**, so this doc has been amended to reflect the actual current names:
>
> - The profile column is **`sms_notifications_enabled`** (no rename to `sms_alerts_enabled`).
> - The job handler lives at **`lib/jobs/handlers/smsDigestProcessor.ts`**, job-type identifier **`sms_digest_processor`** (no rename to `unread_alert_processor` / `unreadAlertProcessor.ts`).
> - `last_unread_alert_at` / `last_unread_alert_count` exist; refresh path is the **`mark_unread_alert_sent`** RPC (migration `20251109120000`).
>
> For current operational behavior consult `sms-coach-notification-spec.md` and `sms-admin-notification-spec.md`.

Assumptions:
- SendGrid is the existing transactional email provider (API key stored in Supabase
  secrets and Next.js environment variables).
- SMS continues to run through the existing Edge Function
  `send-sms-notification` (Twilio by default, AWS SNS optional later).
- Notification content is the simple alert:
  `Hi {{first_name}}, you have {{n}} unread messages in your Coach Dashboard.`

## 1. Data Model

### 1.1 `profiles` table

| Column | Type | Default | Notes |
| --- | --- | --- | --- |
| `email_alerts_enabled` | boolean | `true` | Every coach receives email alerts unless they explicitly switch them off. **(Shipped.)** |
| `sms_notifications_enabled` | boolean | `false` | Coach opts in to SMS alerts. **(Shipped — kept under the original column name; no rename was executed.)** |
| `mobile_number` | text | `null` | Already exists. Require valid value before enabling SMS. |
| `last_unread_alert_at` | timestamptz | `null` | Updated whenever any channel successfully sends. **(Shipped.)** |
| `last_unread_alert_count` | integer | `null` | Stores the unread count used for the last alert to power throttling. **(Shipped.)** |

Migration steps:
1. Add `email_alerts_enabled`, `email_alert_address`, `last_unread_alert_at`, `last_unread_alert_count` to `profiles`. **(Done — `20251109120000_add_email_alert_preferences.sql`.)** `sms_notifications_enabled` was already present; no rename.
2. Backfill `email_alerts_enabled = true` for all existing coaches. **(Done.)**

### 1.2 `alert_log` table

```sql
CREATE TABLE public.alert_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  unread_count integer NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  error_text text
);

CREATE INDEX idx_alert_log_coach_channel ON public.alert_log (coach_id, channel, sent_at DESC);
ALTER TABLE public.alert_log ENABLE ROW LEVEL SECURITY;

-- Coaches can see their own history
CREATE POLICY alert_log_select_self ON public.alert_log
  FOR SELECT USING (coach_id = auth.uid());

-- Only service role inserts
CREATE POLICY alert_log_insert_service ON public.alert_log
  FOR INSERT WITH CHECK (auth.role() = 'service_role');
```

This replaces the `message_digest_log` + `log_sms_digest_audit` combo. The old table can
remain temporarily to avoid losing history, but new code should use `alert_log`.

## 2. Supabase Functions / RPCs

### 2.1 `fetch_unread_alert_candidates`

```sql
CREATE OR REPLACE FUNCTION fetch_unread_alert_candidates(p_window_minutes integer DEFAULT 1440)
RETURNS TABLE (
  coach_id uuid,
  email text,
  full_name text,
  first_name text,
  mobile_number text,
  unread_count integer,
  email_alerts_enabled boolean,
  sms_notifications_enabled boolean,
  last_unread_alert_at timestamptz,
  last_unread_alert_count integer
) AS $$
  WITH unread AS (
    SELECT p.id AS coach_id,
           p.email,
           p.full_name,
           p.first_name,
           p.mobile_number,
           coalesce(count_unread_by_receipts(p.id), count_unread_messages(p.id)) AS unread_count,
           p.email_alerts_enabled,
           p.sms_notifications_enabled,
           p.last_unread_alert_at,
           p.last_unread_alert_count
    FROM profiles p
    WHERE p.role = 'coach'
  )
  SELECT *
  FROM unread
  WHERE unread_count > 0
    AND (
      last_unread_alert_at IS NULL
      OR last_unread_alert_count IS NULL
      OR unread_count > last_unread_alert_count
      OR last_unread_alert_at < now() - make_interval(mins => p_window_minutes)
    );
$$ LANGUAGE sql STABLE;
```

This RPC encapsulates the throttling rules so the job handler only iterates over rows
that need alerts.

### 2.2 Helper function to update last alert metadata

```sql
CREATE OR REPLACE FUNCTION mark_unread_alert_sent(
  p_coach_id uuid,
  p_unread_count integer
) RETURNS void AS $$
  UPDATE profiles
  SET last_unread_alert_at = now(),
      last_unread_alert_count = p_unread_count
  WHERE id = p_coach_id;
$$ LANGUAGE sql VOLATILE;
```

## 3. Edge Functions / Services

### 3.1 App SendGrid sender

`lib/integrations/sendgrid/send-email-alert.ts` serves admin queue alerts, coach unread email and the parent-email verification job. It accepts template data or a subject with plain-text and/or HTML content. It reads the credential through `sendgridMail` as `coach_app` and posts to SendGrid Mail Send. It returns the status and JSON envelope callers already use and emits no recipient or provider-response logs. The `send-email-alert` Edge Function remains deployed pending hosted delivery checks.

### 3.2 Update `send-sms-notification`

Minimal changes:
- Replace the caller-provided message body with the canonical alert template so the body
  always matches the email.
- Keep existing provider abstraction (Twilio/AWS). No new secrets needed.

### 3.3 Processor job

File: `lib/jobs/handlers/smsDigestProcessor.ts` (job-type identifier `sms_digest_processor`).

The handler is registered in `lib/jobs/types.ts` and surfaced in admin UI under its original name. The job-flow contract:

```ts
const candidates = await supabase.rpc('fetch_unread_alert_candidates', { p_window_minutes: payload.windowMinutes ?? 1440 });
for (const coach of candidates) {
  if (coach.email_alerts_enabled) await callSendEmailAlert(...);
  if (coach.sms_notifications_enabled) await callSendSmsNotification(...);
  await supabase.rpc('mark_unread_alert_sent', { p_coach_id: coach.id, p_unread_count: coach.unread_count });
  await supabase.from('alert_log').insert({...});
}
```

The handler also supports a `dryRun` flag that logs the payload instead of sending.

### 3.4 Instrumentation service

Admin instant alerts use `admin_alert_dispatch` and the app SendGrid sender. The job queue replaced the legacy Realtime worker (`lib/sms/instant-sms-service.ts`).

## 4. UI / UX Updates

File: `app/dashboard/settings/page.tsx`
1. Replace the copy under the SMS toggle with:
   > “Receive a daily text that tells you how many unread messages you have. We will send
   > the same reminder by email automatically.”
2. Add a checkbox for email alerts to allow opting out (default checked and disabled if
   policy requires email).
3. Ensure enabling SMS validates `mobile_number` and sets `sms_notifications_enabled = true`.
4. Remove any references to digest time/timezone. These columns will eventually be
   dropped.

## 5. Environment Variables / Secrets

| Name | Location | Notes |
| --- | --- | --- |
| `SENDGRID_API_KEY` | Supabase Vault | Fixed Vault entry for the app sender through `sendgridMail`. |
| `SENDGRID_FROM_EMAIL` | Environment | From address for alerts (e.g., `coach-notifications@example.edu`). |
| `SENDGRID_TEMPLATE_ID` | Vercel runtime | Default for a template send when the caller supplies no template ID. |
| `SENDGRID_FROM_NAME` | Vercel runtime | Defaults to `Coach Dashboard` when unset. |
| `SENDGRID_SANDBOX_MODE` | Vercel runtime | `true` validates the request without sending mail. |
| `SMS_PROVIDER` | Supabase secrets | Existing; keep as `twilio` until AWS is ready. |
| `DB_SUPABASE_SECRET_KEY` | Server env | Legacy SMS transport credential. `lib/config` still accepts the `DB_SUPABASE_SERVICE_ROLE_KEY` fallback. |

## 6. Testing Plan

1. **Unit / Integration**
   - Add tests around the alert RPC using `supabase/tests` or SQL assertions.
   - Mock SendGrid + SMS fetch calls in `lib/jobs/handlers/smsDigestProcessor.test.ts`
     (Vitest) to verify branching logic.
2. **Manual**
   - Enable email alerts and confirm SendGrid logs show the outgoing message.
   - Enable SMS for a test coach and verify Twilio/AWS receives the new body.
   - Toggle `dryRun` and ensure no external calls occur.
3. **Backfill**
   - Run a one-time script to initialize `last_unread_alert_*` for each coach so the job
     does not fire for everyone immediately after deployment.

## 7. Deployment Checklist

1. Apply migrations (`supabase db push`).
2. Confirm the Vercel sender defaults and Vault reader. Keep the deployed email Edge Function through the hosted email check. The SMS Edge Function has its own rollout.
3. Redeploy Next.js so `register()` boots any updated instrumentation and the
   `smsDigestProcessor` handler is available.
4. Confirm cron/job configuration points at the `sms_digest_processor` job type.
5. Monitor `alert_log` and SendGrid/Twilio dashboards for the first 48 hours.

Following this specification keeps the implementation aligned with the simplified
notification strategy documented in `README.md` while leveraging the existing SendGrid
integration for the email-first rollout.

---

**Last verified:** 2026-05-03 against commit `e5b937b9`. The server environment names were verified against the config source on 2026-12-01. The app’s direct SendGrid email transport was verified locally on 2026-12-03. Local database replays verified the `SENDGRID_API_KEY` Vault lookup. Hosted delivery remains a release check.
**Notes:** Spec amended (2026-05-03) — original `sms_alerts_enabled` column rename and `unreadAlertProcessor` handler rename are **dropped** and no longer planned. Spec now describes the as-built names (`sms_notifications_enabled`, `smsDigestProcessor` / `sms_digest_processor`). The original rollout shipped the data model, RPCs, Edge Functions and handler. `sms-coach-notification-spec.md` and `sms-admin-notification-spec.md` remain the canonical operational descriptions; this file is the implementation spec it grew out of.

---

# Messaging Notifications (Email + SMS)

This folder now tracks one source of truth for the notification strategy used by the
Coach Dashboard. The previous digest-specific docs referenced configurable time windows,
preview text, and AWS-only setup steps that no longer reflect the codebase or roadmap.
This document explains the current implementation, highlights the gaps, and captures the
email-first + opt-in SMS plan that replaces the digest approach.

## 1. Current State Snapshot

- **Unread counter API** – `GET /api/messaging/unread/count` wraps the Supabase RPCs
  `count_unread_by_receipts` → `count_unread_messages` to return the unread total for the
  authenticated coach. The sidebar badge in `app/dashboard/layout.tsx` polls this
  endpoint and subscribes to realtime triggers for freshness.
- **Notification trigger** – A Vercel cron hits `/api/jobs/run` every 5 minutes. The
  job queue claims any due `sms_digest_processor` jobs, whose handler now calls the
  internal route `/api/internal/notifications/unread`. That route collects coaches via
  the `fetch_unread_alert_candidates` RPC and dispatches email + SMS alerts.
- **Email delivery** – `send-email-alert` (Supabase Edge Function) sends templated
  transactional mail through SendGrid using secrets stored in the Edge vault.
- **SMS delivery** – `send-sms-notification` remains the single gateway for Twilio/AWS
  SNS. Both the internal route and the admin instant-SMS service reuse this function.
- **Logging** – `alert_log` records every alert attempt (`email` or `sms`). Coaches
  inherit the last-alert metadata (`last_unread_alert_at`/`_count`) for throttling.
- **UI toggles** – `/dashboard/settings` includes an “Alert Notifications” card that
  lets coaches opt into daily email reminders (with custom address) and optional SMS.
- **Admin instant alerts** – processed by the `admin_alert_dispatch` job every few minutes,
  which calls `/api/internal/notifications/unread` with `roles=['admin']`.

### Why the old digest docs were removed

1. **Digest vs. Alert** – The previous hourly digest/preview flow no longer exists; we
   only send a single unread-count alert.
2. **Channel strategy shift** – Faculty email is now the default channel, with SMS as a
   lightweight opt-in copy. All AWS End User Messaging setup instructions became noise.
3. **Simplified architecture** – Message-level dedupe tables (`message_digest_log`) and
   cron trigger functions are gone, replaced by `alert_log` and profile metadata.
4. **Documentation sprawl** – Maintaining nine digest-specific guides slowed us down, so
   everything now lives in this README + the coding spec.

## 2. Target Architecture

```
┌─────────────────────┐
│   Daily Cron Job    │  ← pg_cron / Supabase Job / Vercel Cron
└─────────┬───────────┘
          │
          ▼
┌────────────────────────────────────────────────────────────────────┐
│ fetch_unread_alert_candidates (SQL/RPC)                            │
│ • Returns coach_id, unread_count, email, phone, alert preferences  │
│ • Applies cooldown rules (unchanged count within last 24h)         │
└─────────┬──────────────────────────────────────────────────────────┘
          │
          ├──────────────┐
          │              │
          ▼              ▼
┌───────────────────┐  ┌────────────────────────┐
│ send-email-alert  │  │ send-sms-alert         │
│ • SendGrid API    │  │ • Existing SMS gateway │
│ • Subject:        │  │ • Same message body    │
│   “Unread messages”│ │ • Optional per coach   │
└─────────┬─────────┘  └──────────────┬────────┘
          │                           │
          ▼                           ▼
┌─────────────────────────────────────────────────────────────────┐
│ alert_log (coach_id, channel, unread_count, sent_at, error)     │
│ • Replaces message_digest_log                                   │
│ • Powers monitoring + throttling                                │
└─────────────────────────────────────────────────────────────────┘
```

**Alert copy (email + SMS)**

```
Hi {{first_name || 'Coach'}}, you have {{unread_count}} unread messages in your
Coach Dashboard. Please log in to read and respond.
```

We intentionally omit message previews, student names, and any other PII so the alert can
travel via email, SMS, Slack, or any future channel without privacy concerns.

## 3. Implementation Plan

### Phase 1 – Email baseline (SendGrid)

1. **Schema additions**
   - `profiles.email_alerts_enabled BOOLEAN DEFAULT true`
   - `profiles.sms_alerts_enabled BOOLEAN DEFAULT false`
   - `profiles.last_unread_alert_at TIMESTAMPTZ`
   - `profiles.last_unread_alert_count INTEGER`
   - Optional new `alert_log` table with `{ id, coach_id, channel, unread_count, sent_at,
     error_text }`
2. **RPC** – `fetch_unread_alert_candidates(p_window_minutes integer)` uses the unread
   count functions plus the last-alert metadata to find coaches who need a notification.
3. **Edge Function** – `send-email-alert` uses the existing SendGrid API key already
   stored in project settings to deliver a transactional email with the copy above.
4. **Job rename** – Update `sms_digest_processor` → `unread_alert_processor` (and the
   cron entry) so the job:
   - Calls the RPC.
   - For each coach with `email_alerts_enabled`, call `send-email-alert`.
   - For coaches with `sms_alerts_enabled`, call the existing
     `send-sms-notification` function with the same body.
   - Records each attempt in `alert_log` and updates `last_unread_alert_*`.

At the end of this phase, **every coach receives an email reminder** whenever unread > 0
and either (a) the count increased since the previous alert or (b) 24 hours have passed
since the last alert.

### Phase 2 – SMS opt-in improvements

1. Update `/dashboard/settings` copy to explain that SMS mirrors the daily email and is
   optional. Store the toggle in `profiles.sms_alerts_enabled`.
2. Support manual verification for personal phone numbers if we run Twilio/AWS in
   sandbox mode, or onboard the Google Voice → Twilio sender workflow.
3. Ensure the Supabase secret `SMS_PROVIDER` is set (Twilio by default) and continue to
   route through `send-sms-notification`. Only the message body changes.

### Phase 3 – Optional enhancements

- Add Slack/Microsoft Teams webhook delivery.
- Provide admin-facing analytics using `alert_log`.
- Allow institutions to adjust cadence (daily vs weekly) via configuration.

## 4. Operational Considerations

- **Scheduling** – A single cron job is sufficient. 10:00 ET works well so the email
  lands before most faculty office hours. The job should be idempotent: rerunning the
  same day should not send a duplicate alert unless the unread count changed.
- **Dry runs** – The job handler already accepts `dryRun` in `lib/jobs/handlers/
  smsDigestProcessor.ts`. Preserve that behavior when renaming the job so we can test
  without hitting SendGrid/Twilio.
- **Logging** – `alert_log` is the single source of truth. Each alert writes one row per
  channel (email/SMS) along with any provider error response.
- **Compliance** – Because the alert only contains counts, there is no FERPA-sensitive
  content in transit. Phone numbers and email addresses remain behind RLS policies, and
  logs contain only IDs and counts.

## 5. Next Steps

1. Apply the schema + RPC changes outlined above.
2. Implement the SendGrid-based email alert function.
3. Update the cron/worker to call both channels and record results in `alert_log`.
4. Refresh `/dashboard/settings` copy + toggles to reflect the new behavior.
5. Follow the coding checklist in `email-sms-coding-spec.md` to keep the delivery work
   consistent across environments.

Questions or implementation details? See the coding spec in this directory or reach out
in `#coach-platform-notifications`.
