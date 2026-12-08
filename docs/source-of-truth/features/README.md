# Features

Live-feature specifications.

## Files

| File | Status | Last verified | Summary |
|---|---|---|---|
| [analytics-implementation.md](./analytics-implementation.md) | Verified | 2026-05-03 (`e5b937b9`) | Original feature checklist; admin analytics dashboard at `app/dashboard/admin-tools/analytics/page.tsx` is shipped and exceeds the checklist. Game activity binding and report access verified locally on 2026-12-01. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). |
| [admin-email-notification-spec.md](./admin-email-notification-spec.md) | Verified | 2026-05-03 (`e5b937b9`) | Admin email alerts via `admin_alert_queue` + `admin_alert_dispatch` job + app SendGrid sender. 2026-12-01: updated the current application environment names. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-03 verified the app SendGrid sender locally. 2026-12-03 B8 confirmed one hosted admin alert through the app and retired the Edge Function source. 2026-12-06: admins who muted the conversation are not queued; high-priority badge in inbox and reader. |
| [coach-email-notification-spec.md](./coach-email-notification-spec.md) | Verified | 2026-12-07 (local tests and mocked delivery) | Coach unread-message alerts via `fetch_unread_alert_candidates` RPC + `/api/internal/notifications/unread` + `coach_alert_digest` job. 2026-12-01: updated the current application environment names. 2026-12-03 verified app email tracking for the coach digest. 2026-12-03 verified the scheduler cutover preserves the unread route credential and header. 2026-12-03 B7d verified the route envelope, safe delivery failures, and job retry handling. 2026-12-03 B8 confirmed the shared app sender through the hosted admin alert. 2026-12-06: the candidate count skips muted conversations and runs as its owner (`20261206004500`); hosted digest still unverified. 2026-12-05 (`55051b8f`): registration subjects, SendGrid payloads, and receipt handling verified locally. 2026-12-05: registration emails no longer wait on MetaCTF; hosted payment and scholarship deliveries confirmed. 2026-12-06 verified the welcome email and its webhook receipt behavior locally. 2026-12-06: registration and welcome copy are undated for year-round registration (unit tests). 2026-12-06 verified approval before the welcome receipt and delivery with mocked webhook tests. 2026-12-07 verified assistant invitation rendering, fee-waived registration, and retry receipt reuse locally. |
| [student-dashboard.md](./student-dashboard.md) | Phase 1 verified locally | 2026-12-06 (local tests and disposable replay) | Student profile activation, private dashboard, game sign-in and audience-scoped announcements. Hosted SkillBit verification is pending. 2026-12-06 verified the approval gate and separate profile and account links locally. |

## Moved out of SOT (Phase 2)

| File | New location | Reason |
|---|---|---|
| `assistant-coach-delegation.md` | [`docs/features/historical-assistant-coach-delegation.md`](../../features/historical-assistant-coach-delegation.md) | Parked design (1/35 coaches requesting). Zero references in code as of `e5b937b9`. Followed precedent set by `docs/game-platform/historical-nice-full-design.md`. The [coach replacement and assistant coach design](../../superpowers/specs/2026-12-07-coach-replacement-and-assistant-coach-design.md) now defines the feature. |
