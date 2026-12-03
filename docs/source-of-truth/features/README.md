# Features

Live-feature specifications.

## Files

| File | Status | Last verified | Summary |
|---|---|---|---|
| [analytics-implementation.md](./analytics-implementation.md) | Verified | 2026-05-03 (`e5b937b9`) | Original feature checklist; admin analytics dashboard at `app/dashboard/admin-tools/analytics/page.tsx` is shipped and exceeds the checklist. Game activity binding and report access verified locally on 2026-12-01. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). |
| [sms-admin-notification-spec.md](./sms-admin-notification-spec.md) | Verified | 2026-05-03 (`e5b937b9`) | Admin SMS/email alerts via `admin_alert_queue` + `admin_alert_dispatch` job + app SendGrid sender. SMS disabled in this flow. 2026-12-01: updated the current application environment names. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-03 verified the app SendGrid sender locally. |
| [sms-coach-notification-spec.md](./sms-coach-notification-spec.md) | Verified | 2026-05-03 (`e5b937b9`) | Coach unread-message alerts via `fetch_unread_alert_candidates` RPC + `/api/internal/notifications/unread` + `sms_digest_processor` job. 2026-12-01: updated the current application environment names. 2026-12-03 verified app email tracking without the legacy SMS key in email-only runs. |
| [email-sms-coding-spec.md](./email-sms-coding-spec.md) | Partially shipped | 2026-05-03 (`e5b937b9`) | Original implementation plan. Data-model and Edge Functions shipped; proposed `sms_alerts_enabled` rename and `unreadAlertProcessor` rename did NOT ship. 2026-12-01: updated the current application environment names. 2026-12-03 verified the app’s SendGrid request contract locally. 2026-12-03 verified the `SENDGRID_API_KEY` Vault lookup name locally. |

## Moved out of SOT (Phase 2)

| File | New location | Reason |
|---|---|---|
| `assistant-coach-delegation.md` | [`docs/features/historical-assistant-coach-delegation.md`](../../features/historical-assistant-coach-delegation.md) | Parked design (1/35 coaches requesting). Zero references in code as of `e5b937b9`. Followed precedent set by `docs/game-platform/historical-nice-full-design.md`. |
