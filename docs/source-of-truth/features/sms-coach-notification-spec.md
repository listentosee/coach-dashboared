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
