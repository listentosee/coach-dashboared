# Student dashboard

## Access and activation

A coach shares the profile-update link with the student. When a save consumes that link and records a non-pending profile, the server creates or reuses the linked Supabase Auth account and issues a seven-day, single-use activation token. Provisioning failure leaves the saved profile in place. The student sets a password on the activation page, then signs in with the game handle. If a student loses their password or Auth rejects it after activation-token redemption, the coach issues a fresh profile link for a new completing save. [Profile save](../../../app/api/competitors/profile/%5Btoken%5D/update/route.ts) · [Student account and token logic](../../../lib/students/account.ts) · [Activation endpoint](../../../app/api/student/activate/route.ts) · [Authentication standards](../architecture/authentication-standards.md#student-account-activation-and-recovery)

The Auth account carries trusted `app_metadata.account_type = 'student'`. Middleware sends student sessions to `/student` when they request the coach dashboard. The student page verifies the session again and queries the competitor row by the caller's Auth UUID using the central workload client. The browser Data API and Storage boundary are documented under Authentication Standards. [Middleware](../../../middleware.ts) · [Student dashboard route](../../../app/student/page.tsx) · [Workload role resolver](../../../lib/supabase/workload-role.ts) · [Data API and Storage controls](../architecture/authentication-standards.md#data-api-pre-request-guard)

## What students see

- A pending profile shows **Finish your profile with the link from your coach**. The dashboard offers sign-out. The student obtains a profile link from their coach.
- A completed profile shows the student's first name and game handle. The page renders **Enter the game** only when a handle is present. Both coach and student controls open the SAML launch endpoint.
- **Scores coming soon** and **Report card coming soon** are Phase 1 placeholders. The student dashboard projects only the fields for the current student page and coach audience lookup.
- **Announcements** shows the newest 50 published posts for all students or for that student's coach. The fixed-height panel scrolls independently. It renders Markdown with GFM and line breaks, with raw HTML shown as text.
- **Sign out** ends the local Auth session and goes to `/auth/login`.

[Student page](../../../app/student/page.tsx) · [Layout and sign-out](../../../app/student/layout.tsx) · [Game launch control](../../../components/student/enter-game-button.tsx) · [Scores placeholder](../../../components/student/scores-card.tsx) · [Announcement reader](../../../lib/students/announcements.ts) · [Announcement panel](../../../components/student/announcements-panel.tsx)

## Publishing announcements

Verified administrators use the competitor mailer to queue email, post to student dashboards, or choose both. The coach selection targets the dashboard post to that coach's students. Leaving the coach selection open publishes to all student dashboards. The student role can read only rows marked for the dashboard with a publication timestamp. The reader applies the verified student's coach filter. Drafts store content, and the database rejects setting a publication timestamp on a draft. [Mailer composer](../../../components/dashboard/admin/mailer-composer.tsx) · [Send route](../../../app/api/messaging/announcements/competitors/send/route.ts) · [Dashboard publication migration](../../../supabase/migrations/20261205120500_dashboard_announcements.sql)

## Release verification

Verify that Supabase Auth's hosted password requirements match the activation page. Then use the synthetic test student to complete the profile, activate the account, sign in, open `/student` and launch the SkillBit Labs test organization. Repeat by starting at SkillBit. The checked-in SAML parameters and separate retirement gate for HS256 are in the partner SSO guide. [Activation page](../../../app/auth/activate/page.tsx) · [Phase 1 release checks](../../superpowers/plans/2026-12-05-student-identity-phase1.md#release-check-after-all-tasks-merge-production) · [Partner SSO](../integrations/sso-partner-integration.md#skillbit-saml-launch)

**Last verified:** 2026-12-05 against Phase 1 implementation commit `1e27069d`. Route and component tests used fixtures. The student layout and sign-out were checked in Chromium at 375 px and 1440 px, and the announcement visibility policy was checked on disposable PostgreSQL. Hosted Auth and SkillBit verification remain release checks. [Dashboard tests](../../../app/student/page.test.tsx) · [Announcement visibility assertion](../../../supabase/migrations/__tests__/20261205120500_dashboard_announcements.assert.sql) · [Activation tests](../../../app/api/student/activate/route.test.ts)
