# Coach Email Notification Specification

## Data Model
- **profiles**: columns `email`, `email_alerts_enabled`, `email_alert_address`, `last_unread_alert_at`, `last_unread_alert_count`.
- **alert_log**: records each alert attempt (`coach_id`, `channel`, `unread_count`, `sent_at`, `error_text`). RLS enabled.
- **RPC** `public.fetch_unread_alert_candidates(p_window_minutes int DEFAULT 1440, p_coach_id uuid DEFAULT NULL, p_force boolean DEFAULT false, p_roles text[] DEFAULT ARRAY['coach'])`
  - Returns unread candidates with the email address and preference fields.
  - Filters by unread count changes/cooldown; `p_roles` limits roles (use `NULL` or include `coach`).
  - Counts unread messages by read receipt, leaving out conversations the recipient has muted (`conversation_members.muted_until` in the future). Since `20261206004500` it runs as its owner (`SECURITY DEFINER`) so the `coach_app` workload can count without EXECUTE on `count_unread_by_receipts`; `caller_may_act_as` still limits a signed-in caller to their own row. Grants are unchanged (`authenticated`, `coach_app`, `coach_admin`).

## Email sender
- The app’s `lib/integrations/sendgrid/send-email-alert.ts` module sends the selected address using the `coach_app` Vault reader for `sendgridMail`. Input here is `{ to, templateData, coachId }`. This is the same application sender used by admin alerts and verified in the B8 delivery check.

## Server Code & Flow
- **Internal API** `/api/internal/notifications/unread`
  - Verifies the inbound automation proof, then validates the JSON POST. The route returns the summary under `data` in the standard `{ data, error }` envelope.
  - Calls `fetch_unread_alert_candidates` with provided `windowMinutes`, `coachId`, `force`, `roles`.
  - For each candidate:
    - Email target: `alertEmail = candidate.email_alert_address || candidate.email`.
    - Sends the email template through the app’s SendGrid module.
    - Writes `alert_log` rows for email and updates `last_unread_alert_*` on success. Failed delivery records a fixed message and the HTTP status in the run summary and alert log.
- **Job handler** `coach_alert_digest` (registered in job handlers)
  - Invokes the internal route with payload parameters (windowMinutes, force, coachId, roles).
  - Records the response `data` as the job output. An HTTP 503 schedules a retry. The job queue drives manual and recurring sends.
- **Settings UI** `/dashboard/settings`
  - Stores `email_alert_address` override and `email_alerts_enabled`.
  - Toggle writes to `profiles` via client Supabase calls.

## Deployment/Config
- If deployment protection is enabled on Vercel, include bypass header (`x-vercel-protection-bypass`) in automation calls. The job handler (`coachAlertDigest.ts`) automatically attaches this header from `INTERNAL_JOBS_BYPASS_TOKEN` / `VERCEL_AUTOMATION_BYPASS_SECRET` / `VERCEL_AUTOMATION_BYPASS_TOKEN` if set.
- The job reads `internalAutomation` from the `coach_app` Vault identity and sends `x-internal-automation-secret`. The route checks the proof using its `coach_ingress` identity and also accepts `x-internal-sync-secret` or a bearer proof.

## Behavior Summary
- Coaches receive unread-count email alerts when their preference allows it.
- Override is honored: if `email_alert_address` is set, all coach alerts use it; otherwise base `email`.
- Cooldown/unread gating handled by `fetch_unread_alert_candidates`; `force` bypasses cooldown but still requires unread > 0.
- Muted conversations do not count toward the digest. A coach whose only unread messages are in muted conversations gets no digest.
- Assistant coaches remain eligible for coach messaging, announcements and unread digests under the existing role and preference rules. [Coach directory](../../../app/api/users/coaches/route.ts) · [Announcement route](../../../app/api/messaging/announcements/send/route.ts) · [Digest selector](../../../supabase/migrations/20261206004500_mute_skips_alerts_allows_replies.sql)

- Announcements an administrator emails from the Mailer are separate from these alerts. They use the same address override, ignore `email_alerts_enabled`, and honor the SendGrid unsubscribe group. An announcement also posted to the coach inbox counts as unread, so the digest may email the coach about it too. [Coach announcements](../architecture/messaging-architecture.md#coach-announcements-from-the-mailer)

## Flow Diagram (Messaging + Job Queue)
```
Coach settings (email_alert_address, email_alerts_enabled)
          ↓ (stores override)
      profiles
          ↓
      job_queue (coach_alert_digest)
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
          ↓
  alert_log + last_unread_alert_*
          ↓
      job success
```

---

## Registration emails

For a standard coach registration, the finish route sends the summary and the message for the coach’s fee path after the Monday upsert succeeds. An invited assistant receives the fee-waived confirmation alone. This flow uses the app SendGrid sender with the name `IE Mayors Cyber Cup Administrator` and the From and Reply-To address `cyber@syned.org`. The registration configuration provides the subjects and copy. Registration runs year-round, so the form and every registration email carry no year, event date, location or deadline (Scott's 2026-12-06 ruling). Each message has plain text and HTML with escaped coach-supplied values. [Finalization route](../../../app/api/coaches/register/route.ts) · [Season configuration](../../../lib/constants/registration-season.ts) · [Rendering](../../../lib/coach-registration/emails.ts)

| Kind | When it sends | Subject |
| --- | --- | --- |
| `summary` | Standard coach registration | Thank you for completing "IE California Mayors Cyber Cup Coach's Registration" |
| `fee_waived` | Inland Empire K-12 public school fee waiver or invited assistant registration | Registration Confirmation |
| `payment` | Payment selected | Mayors Cup Registration |
| `scholarship` | Scholarship selected | Mayors Cup Scholarship Request Received |

Before each send, the route checks `activity_logs` for the verified user's `coach_registration_email_sent` receipt with that `kind`. It appends the receipt after SendGrid accepts the message. Migration `20261206034016` grants `coach_app` SELECT with a row policy limited to this action and adds a restrictive INSERT policy that reserves the action from authenticated client sessions. A retry skips any recorded kind. An interrupted or concurrent attempt before a receipt is recorded can resend. [Finalization route](../../../app/api/coaches/register/route.ts) · [Receipt migration](../../../supabase/migrations/20261206034016_coach_registration_email_receipts.sql)

Registration rendering, provider payloads, and finish retries were verified locally through `55051b8f` on 2026-12-05. Verify the sender and both messages on each fee path during the [hosted release checks](../operations/coach-self-registration-deploy-runbook.md#10-release-the-v2-registration-form).

### Assistant coach invitation and registration

After saving an invited link, the app sends **Invitation to register as an assistant coach** through the application SendGrid sender. It includes an `/auth/register/assistant` link carrying the invited address after `#`, the head coach’s name and school when available, and instructions to register using the address that received the invitation. The HTML escapes the head coach’s name and school. The invitation contains no student information. If delivery fails, the invitation stays open. The Settings card explains how to remove it and designate the assistant again. [Designation route](../../../app/api/coaches/assistant/route.ts) · [Invitation rendering](../../../lib/coach-registration/emails.ts) · [Assistant coach card](../../../components/dashboard/assistant-coach-card.tsx)

The finish route uses the registrant’s confirmed Supabase Auth email to match the invitation. It sends **Registration Confirmation** using the `fee_waived` template after Monday sync succeeds, and then activates the link. If saving the pending flag fails, the same registrant can retry with the same verified email. The existing receipt suppresses a repeat send once it has been recorded. [Registration finalizer](../../../app/api/coaches/register/route.ts) · [Receipt migration](../../../supabase/migrations/20261206034016_coach_registration_email_receipts.sql)

### Coach welcome

The Monday welcome webhook sends `Ready, Set, Go Coaches!!!` when a registered coach's board item reaches `Completed` and the app confirms that the item still has that status. Eligibility requires an enabled, finalized v2 coach profile. The webhook sets `is_approved = true` before checking the welcome receipt. A failed approval write returns 502 before delivery. An existing receipt suppresses another welcome even when the event restores approval. The webhook sends to `profiles.email` with the registration sender. The message welcomes and orients the coach with no dates: dashboard sign-in, a Getting started list (Bulk Upload, MetaCTF practice labs and monthly Flash CTF, Coach Library training materials) and in-app messaging for questions. Its undated header image is served by the app at `/email/mayors-cup-header.jpg` ([public/email](../../../public/email/mayors-cup-header.jpg)). The HTML and plain-text versions include the dashboard and Coach Library destinations. The webhook uses the same activity action as registration and records `kind: welcome` after SendGrid accepts the message. [Welcome webhook and receipt behavior](../integrations/monday-integration.md#welcome-webhook)

**Last verified:** 2026-12-08 for the roster-transfer route and the existing board-operated welcome flow. 2026-12-07 for the assistant form link in the invitation (mocked route test). 2026-12-07 for assistant invitation rendering and mocked delivery, the confirmed-email fee-waived registration path, and receipt reuse after a pending-flag write failure. [Email rendering tests](../../../lib/coach-registration/emails.test.ts) · [Designation tests](../../../app/api/coaches/assistant/route.test.ts) · [Registration tests](../../../app/api/coaches/register/route.test.ts)

Earlier mocked webhook tests on 2026-12-06 covered approval before the receipt check and delivery, including failed writes and disabled coaches. 2026-12-06 for the undated registration and welcome copy in unit tests. 2026-12-06 for the welcome content, receipt handling, and provider payload in mocked tests. 2026-12-05 for the registration email trigger, which no longer waits on MetaCTF, in route tests. 2026-05-03 against commit `e5b937b9`. The Vercel unread-route environment names were verified against the route source on 2026-12-01. On 2026-12-03 local fixtures verified email delivery tracking with the app sender, and PostgreSQL replay verified the unread selector and schedule-preserving job rename. On 2026-12-03 the scheduler cutover preserved the unread route’s automation credential and header. Hosted delivery remains a release check.
**Notes:** Verified profiles columns, `alert_log` table + RLS, RPC signature for `fetch_unread_alert_candidates` (matches migration `20251119140000_update_fetch_unread_alert_candidates.sql`), `/api/internal/notifications/unread` route, and `coach_alert_digest` handler in `lib/jobs/handlers/coachAlertDigest.ts`. The automation secret and Vercel bypass header preserve the existing internal request admission.

History: delivery design before the 2026-12-03 retirement — [archived specification](../../history/sot/retired-text-message-notifications.md).

**B7d verification** on 2026-12-03 covered the route and job envelope, the provider failure summary, and retry handling when the route cannot read its credential.

**B8 A6 verification** on 2026-12-03 confirmed hosted delivery through the shared application sender with an admin alert. The weekly coach digest remains a separate hosted check.

**Mute change** on 2026-12-06 (`20261206004500`): the candidate count skips muted conversations and runs as its owner. Before it, the 2026-12-05 production catalog showed `coach_app` without EXECUTE on `count_unread_by_receipts` and `count_unread_messages`, which the function called; the digest's last run was 2026-11-30, before that grant state. Checked by the local replay assertion only; the hosted weekly digest is still unverified.

**Mailer announcements** on 2026-12-16: the address override, the ignored alerts toggle and the unsubscribe group were checked in the recipient helper, send route and dispatch handler tests. Hosted delivery to coaches is still to be checked.
