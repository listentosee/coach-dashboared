# Student dashboard

## Access and activation

An approved coach uses the competitor row actions to issue two separate seven-day links. Each link has a single use.

| Link | Student action |
|---|---|
| Profile link | Save the student profile. A successful non-pending save creates or reuses a passwordless Auth account and ends with **Your profile is saved**. |
| Account link (the coach's key action, labeled **Student personal Game Dashboard password reset link** since 2026-12-11) | Set or reset the password after the profile leaves pending. The key action copies the link to the coach's clipboard and a browser alert asks the coach to email it to the student. The student signs in with their game handle and can bookmark `/student`. |

The coach issues a fresh account link when the student forgets their password or Auth rejects the requested password after token redemption. A provisioning failure leaves the profile saved. [Profile save](../../../app/api/competitors/profile/%5Btoken%5D/update/route.ts) · [Account-link route](../../../app/api/competitors/%5Bid%5D/account-link/route.ts) · [Activation endpoint](../../../app/api/student/activate/route.ts)

The Auth account carries trusted `app_metadata.account_type = 'student'`. Middleware sends student sessions to `/student` when they request the coach dashboard. The student page verifies the session again and queries the competitor row by the caller's Auth UUID using the central workload client. It verifies the coach's current approval before showing student information or announcements. The same approval check runs before student SkillBit launch, which also refuses a deactivated competitor (`is_active = false`) with a readable 403 page. An unapproved, revoked, or disabled coach's students receive a generic HTTP 401 and an access audit keyed by competitor ID and surface. The browser Data API and Storage boundary are documented under Authentication Standards. [Middleware](../../../middleware.ts) · [Student dashboard route](../../../app/student/page.tsx) · [Workload role resolver](../../../lib/supabase/workload-role.ts) · [Data API and Storage controls](../architecture/authentication-standards.md#data-api-pre-request-guard)

## What students see

- A pending profile shows **Ask your coach for your profile link.**. The dashboard offers sign-out. The student obtains a profile link from their coach.
- A completed profile shows the student's first name and game handle. The page renders **Enter the game** only when a handle is present. Both coach and student controls open the SAML launch endpoint in a new tab (`target="_blank"`, `rel="noopener noreferrer"`), so the dashboard stays open (2026-12-11).
- **Scores coming soon** and **Report card coming soon** are Phase 1 placeholders. The student dashboard projects only the fields for the current student page and coach audience lookup.
- **Announcements** shows the newest 50 published posts for all students or for that student's coach. The fixed-height panel scrolls independently. It renders Markdown with GFM and line breaks, with raw HTML shown as text.
- **Sign out** ends the local Auth session and goes to `/auth/login`.

[Student page](../../../app/student/page.tsx) · [Layout and sign-out](../../../app/student/layout.tsx) · [Game launch control](../../../components/student/enter-game-button.tsx) · [Scores placeholder](../../../components/student/scores-card.tsx) · [Announcement reader](../../../lib/students/announcements.ts) · [Announcement panel](../../../components/student/announcements-panel.tsx)

## Publishing announcements

Verified administrators use the competitor mailer to queue email, post to student dashboards, or choose both. The coach selection targets the dashboard post to that coach's students. Leaving the coach selection open publishes to all student dashboards. The student role can read only rows marked for the dashboard with a publication timestamp. The reader applies the verified student's coach filter. Drafts store content, and the database rejects setting a publication timestamp on a draft. [Mailer composer](../../../components/dashboard/admin/mailer-composer.tsx) · [Send route](../../../app/api/messaging/announcements/competitors/send/route.ts) · [Dashboard publication migration](../../../supabase/migrations/20261205120500_dashboard_announcements.sql)

### Seen count

Campaign History shows a **Dashboard** column, such as "1 of 2 seen", for posts sent to student dashboards. It shows numbers only: the app never lists which students saw a post (Scott's 2026-12-11 ruling, to avoid revealing PII). An email-only campaign shows a dash. Total through Unconfirmed count email only.

- **Seen** means the post's heading scrolled into view in the Announcements panel. Loading the page is not enough. The browser reports each post to `POST /api/student/announcements/seen`, which takes the student from the verified session, applies the coach-approval check and keeps the first view only.
- **The total** is the active students who can open the post today: an account, a non-pending profile and an approved coach in the post's audience. An account may not have set a password yet. Students who already saw the post stay counted after deactivation. The total grows as students are added, because new students see earlier posts.
- **Storage:** `competitor_announcement_views` holds one row per student per post (internal IDs and the first-seen time). `coach_student` can insert only for a published post addressed to that student. Admin pages read totals through `get_dashboard_announcement_stats`. Coaches and browser sessions have no access. Deleting a student, including in the season archive, deletes their rows without a snapshot. Views before this shipped were not recorded.

[Seen route](../../../app/api/student/announcements/seen/route.ts) · [Seen marker](../../../components/student/seen-marker.tsx) · [Campaign table](../../../components/dashboard/admin/campaign-status-table.tsx) · [Views migration](../../../supabase/migrations/20261212010000_dashboard_announcement_views.sql)

## Release verification

Verify that Supabase Auth's hosted password requirements match the activation page. Then use the synthetic test student to complete the profile using a profile link, obtain a separate account link, set the password, sign in, open `/student` and launch the SkillBit Labs test organization. Repeat by starting at SkillBit. The checked-in SAML parameters and separate retirement gate for HS256 are in the partner SSO guide. [Activation page](../../../app/auth/activate/page.tsx) · [Phase 1 release checks](../../superpowers/plans/2026-12-05-student-identity-phase1.md#release-check-after-all-tasks-merge-production) · [Partner SSO](../integrations/sso-partner-integration.md#skillbit-saml-launch)

**Last verified:** 2026-12-11 for the announcement seen count, in route and component tests, headless Chrome (panel scrolling, synthetic posts) and a local migration replay; production check pending. 2026-12-11 for the renamed key action and its copy alert, in the roster column and dashboard tests. 2026-12-11 for the new-tab launch, in the Enter the game button and student page tests. 2026-12-11 in production: the synthetic test student signed in, opened `/student`, chose Enter the game and landed signed in on the SkillBit dashboard; SkillBit created the account just in time and gave it a SkillBit username of its own, not the `cg-` handle. The deactivated-competitor refusal was verified in route tests and its `is_active` grant on a local migration replay; it reaches production with that migration. 2026-12-08 in production for the dashboard page: after the `coach_student` issuer was registered in Supabase Third-Party Auth, a signed-in student saw their name, handle, Enter the game, Scores, Report card and Announcements. On 2026-12-08 the SkillBit launch reached SkillBit's sign-in service, which answered with its own error page because SkillBit had not yet loaded the IdP configuration. Earlier: 2026-12-06 for approval checks and the two-link flow using local route and component tests plus disposable PostgreSQL. 2026-12-05 against Phase 1 implementation commit `1e27069d`. Route and component tests used fixtures. The student layout and sign-out were checked in Chromium at 375 px and 1440 px, and the announcement visibility policy was checked on disposable PostgreSQL. Hosted Auth and SkillBit verification remain release checks. [Dashboard tests](../../../app/student/page.test.tsx) · [Announcement visibility assertion](../../../supabase/migrations/__tests__/20261205120500_dashboard_announcements.assert.sql) · [Activation tests](../../../app/api/student/activate/route.test.ts)
