# Coach approval gate and separate student links

**Date:** 2026-12-06 · **Status:** Approved by Scott 2026-12-06, with §3.5 added from his answer to §7 Q2 · **Path:** architectural

## 1. Intent

Manual accounting and approval in Monday decide when a coach's students can reach the platform. A coach can register, sign in, add and import students and launch the game. No student of that coach can hold a link, open the student dashboard or launch SkillBit until the coach's Monday item reaches `Completed` (scholarship approved, payment received or fee-waived form verified).

Student access also stops depending on links that expire. A student signs in with their game handle and password and can bookmark `/student`. Links are one-use tools a signed-in coach mints for one job each.

## 2. Decisions (Scott, 2026-12-06)

| # | Decision | Scott's words |
|---|---|---|
| G1 | Monday `Completed` is the approval. | "they cannot provision students on SkillBit until they are set as complete in Monday" |
| G2 | Coaches may load students before approval. | "I would suggest that we let them load student" |
| G3 | The coach may launch the game before approval. | Answer: "Allow the coach" |
| G4 | No provisioning job. SkillBit accounts stay just-in-time at the SAML launch. | "We don't onboard any more because the SAML is JIT. We just need to block student access to their dashboard." |
| G5 | Approval queues nothing. The coach sends links after the unlock. | "No need to enqueue but the teach can send students their secure access links when unlock happens." |
| G6 | No link exists for an unapproved coach's students. | "No links should exist for that coaches students until they are cleared." |
| G7 | Student-side access while the coach is unapproved is an attack: 401 and an access-log entry. | "it is an attack and should receive a 401 error and log an attack attempt in the access log" |
| G8 | Students keep handle-and-password sign-in. The profile link and the account link are separate. | Answer: "Keep password, decouple" |
| G9 | The profile link is minted by a signed-in coach, used once, and only updates the profile. Nothing in the student dashboard connects to it. | "The link to access their profile must be minted again by a logged in coach and is a one use token only for the profile update." |
| G10 | The migration sets the four v2 self-registered coaches with no welcome to unapproved and clears their students' links. | §7 Q1: "Agreed" |
| G11 | Admins get a revoke-approval and disable-coach control in Assist Coach, for retired coaches. | §7 Q2: "Create a revocation and coach disable function associated with the coach assist function. We have existing active coaches that have retired so need to disable them and revoke their role privileges." |
| G12 | Approved coaches' outstanding profile links stay valid. | §7 Q3: "agreed" |

## 3. Design

### 3.1 Approval flag

Reuse `profiles.is_approved`. It already exists, the profile guard already makes it server-managed (`20261204033500`), and every current coach and admin has `true`. Today only two readers use it: the coach settings page shows it read-only, and game-platform team sync (`lib/integrations/game-platform/service.ts`) refuses a team whose coach has `is_approved = false`. So team sync also waits for approval, which is consistent with G1.

- The Auth insert trigger writes `is_approved = NOT is_self_registration`. Self-registered coaches start unapproved; admin-created coaches and admins stay approved.
- The Monday welcome webhook (`app/api/monday/webhook/route.ts`), after it re-reads the item and confirms `Completed`, sets `is_approved = true` for the matched coach before it sends the welcome email. It runs as `coach_app`, which already holds UPDATE on that column with the `central_app_update_profiles` policy. A failed write returns 502, so Monday retries. The write is idempotent.
- Moving the Monday item off `Completed` does not revoke approval (the webhook acts only on `Completed`). Revocation is an admin action in Assist Coach; see §3.5.
- The webhook never approves a disabled coach (`disabled_at` set). It sets approval before the welcome-receipt check, so a repeat `Completed` after an admin revoke re-approves an enabled coach.

### 3.2 Links

| Link | Minted by | Use | Lifetime | Opens |
|---|---|---|---|---|
| Profile link (`competitors.profile_update_token`) | A signed-in, approved coach, from the Competitors row action | Once, for the profile update only | 7 days (unchanged) | `/update-profile/[token]` |
| Account link (`student_activations`) | A signed-in, approved coach, from a new Competitors row action, for a student whose profile is not `pending` | Once, to set or reset the password | 7 days (unchanged) | `/auth/activate` |

Changes:
- **No automatic profile link.** Drop the `set_profile_update_token` insert trigger, so creating or importing a competitor mints nothing. The create route stops returning a `profileUpdateUrl`.
- **Minting is gated in the database.** `regenerate_competitor_profile_link` returns no row unless the competitor's coach has `is_approved`. That covers the admin acting-coach path. Account-link issuance moves to a coach route with the same check. The database enforces it: `central_app_insert_student_activations` (today `WITH CHECK (true)`) is replaced by a check that the competitor's coach has `is_approved`.
- **Profile save stops issuing an activation.** The save still provisions or reuses the student's Auth account (no password) when the profile leaves `pending`, and still consumes the profile link. The page ends with "Your profile is saved" and no password step.
- **The dashboard never shows a profile link.** It already shows none (`app/student/page.tsx`). The pending message changes to "Ask your coach for your profile link."

### 3.3 The gate on student-side access

One shared server check, `assertStudentCoachApproved(surface, competitorId)` in `lib/students/coach-approval.ts`, runs on each student-side surface:

| Surface | Role in use |
|---|---|
| `GET /api/competitors/profile/[token]` and the `/update-profile/[token]` page | `coach_app` (signed out) |
| `POST /api/competitors/profile/[token]/update` and `…/send-participation` | `coach_app` |
| `POST /api/student/activate` | `coach_app` |
| The `/student` page and `GET /api/game-platform/saml/launch` for students | `coach_student` |

When the competitor's coach is unapproved the check:
1. returns 401 with the standard API envelope (code `UNAUTHORIZED`, no detail). The `/student` page calls Next's `unauthorized()`, which renders with status 401. Middleware cannot do this check: it runs as `authenticated`, which cannot read the student's competitor row, and the central data access rule forbids widening that role. `unauthorized()` needs `experimental.authInterrupts: true` in `next.config` (verified in the installed Next 15.5.9); this is a deviation, called out in §5;
2. inserts `activity_logs` `{ action: 'student_access_blocked', entity_type: 'competitor', entity_id, metadata: { surface } }` with no name, email or token;
3. sends a Sentry warning with the surface only.

Under G6 these surfaces cannot be reached legitimately, so every hit is logged.

`coach_student` cannot read `profiles` today. Following the central data access rule (grants and policies, no per-route definer routines), add a column grant `SELECT (id, is_approved) ON profiles TO coach_student` and a policy `central_student_select_profiles` with `USING (true)`. A row filter on `auth.uid()` is not possible: the scoped `coach_student` token is a workload token whose subject is the issuer, not the student (`lib/supabase/scoped-token.ts`). This follows the existing `central_student_select_competitors` (`USING (true)`, column-limited); the server code filters to the student's own competitor and coach. Only `id` and `is_approved` are exposed. Check this against the production catalog under the anon rule: nothing reaches `anon` or `PUBLIC`.

### 3.4 Coach dashboard

- A banner while unapproved: "Your registration is being reviewed. You can add students now. Profile and account links unlock when your registration is approved."
- The profile-link and new account-link actions stay disabled with the reason "Available after your registration is approved." The server refuses regardless.

### 3.5 Revoke and disable (Assist Coach)

Two admin actions on the existing Assist Coach page (`/dashboard/admin-tools/assist-coach`), for a selected coach. The coach list shows each coach's approval and disabled state.

| Action | Effect | Reverse |
|---|---|---|
| Revoke approval | `is_approved = false`. The coach keeps signing in; links cannot be minted; students get 401. | Restore approval (refused while disabled), or Monday `Completed` again |
| Disable coach | Auth ban (`ban_duration: '876000h'`), then `disabled_at = now()` and `is_approved = false`. The coach cannot sign in, and existing sessions stop at the next `getUser()`. Students get 401. | Enable coach: lift the ban (`ban_duration: 'none'`), clear `disabled_at`. Approval stays revoked until restored. |

- New server-owned column `profiles.disabled_at timestamptz`. The profile guard adds it to the server-managed list. A check constraint forbids `is_approved AND disabled_at IS NOT NULL`, so a disabled coach can never be approved.
- One admin route, `POST /api/admin/coach-access` with `{ coachId, action: 'revoke' | 'restore' | 'disable' | 'enable' }`, patterned on `/api/admin/reset-coach-password`: `getUser()`, admin role check, target must be `role = 'coach'` (never an admin, never the caller). Each action writes one `activity_logs` row (`admin_coach_<action>`, `metadata.coach_id`).
- Order for disable: ban first, then the profile write. If the ban fails, nothing changes and the route returns an error. If the profile write fails after the ban, the route returns an error and the admin repeats the action; both steps are idempotent.
- Verified against Supabase Auth source (master, 2026-12-06): `Ban()` writes only `banned_until` and does not delete sessions, but the bearer middleware rejects a banned user's existing access token with 403 "User is banned" on `GET /user`, which `getUser()` calls. Password sign-in is refused. Every server route and the middleware call `getUser()`, so a disabled coach is locked out on the next request. Whether the refresh grant also refuses a banned user was not verified; it does not change the lockout, because the refreshed token still fails `getUser()`.
- Retired coaches' records and students stay. Nothing is deleted.

## 4. States and failure paths

| State | Profile link | Account link | Student access |
|---|---|---|---|
| Coach unapproved | Cannot be minted | Cannot be minted | 401 and logged |
| Coach approved, profile `pending` | Coach mints and sends | Refused (profile not complete) | Sign-in works once an account exists; dashboard shows "Ask your coach for your profile link" |
| Coach approved, profile complete, no password | Coach may mint again | Coach mints and sends | Activation, then sign-in |
| Coach approved, account active | Coach may mint again | Coach mints for a reset | Full dashboard and SkillBit |
| Coach revoked (enabled) | Cannot be minted | Cannot be minted | 401 and logged |
| Coach disabled | Cannot be minted; coach cannot sign in | Cannot be minted | 401 and logged |

Legal approval transitions: unapproved → approved (Monday webhook or admin restore, enabled coaches only); approved → unapproved (admin revoke or disable). Enabled → disabled (admin disable); disabled → enabled (admin enable, approval stays false). Illegal: approving a disabled coach (refused by the check constraint and the route).

Failure paths:
- Disable: the ban succeeds but the profile write fails. The coach is already locked out; the route returns an error and the admin repeats the action.
- Enable: the ban is lifted but clearing `disabled_at` fails. The coach can sign in but stays unapproved; the admin repeats the action.
- Approval write fails: the webhook returns 502, nothing is sent, and Monday retries.
- Approval succeeds but the email fails: the coach is approved, the welcome receipt is missing, and Monday's retry sends it (existing behavior).
- Activation redeemed but Auth rejects the password: the coach mints a new account link. This replaces the current "fresh profile link and save again" recovery.
- Audit insert fails on a blocked access: still return 401 and log the failure without PII.

## 5. Deviations from the approved 2026-12-04 student identity spec

- §4.4: completing the profile no longer continues to "Set your password". Activation has its own coach-minted link.
- §4.4: lost passwords use the account link, not "regenerate link".
- `regenerate_competitor_profile_link` and account linking now depend on coach approval.

Other deviations:
- `experimental.authInterrupts` is turned on in `next.config` so the `/student` page can return 401 with `unauthorized()`. It is an experimental Next flag.
- "Restore approval" is added beside revoke. Scott asked for revoke and disable; without restore, a revoked coach whose Monday item is already `Completed` could only be re-approved by toggling Monday.

## 6. Testing

- Migration assertions on a disposable replay:
  - Inserting a competitor leaves `profile_update_token` null.
  - Regenerate returns nothing for an unapproved coach and a token for an approved one, including the admin acting-coach path.
  - Self-registration creates `is_approved = false`; an admin-created coach gets `true`.
  - `coach_student` can read `profiles.id` and `profiles.is_approved` and no other column; `anon` and `PUBLIC` read nothing.
- Route tests per surface: an approved coach passes; an unapproved coach gets 401, one `student_access_blocked` row with `surface` and no PII, and a Sentry warning.
- Webhook tests: `Completed` sets approval before the send, a failed write returns 502, and a repeat is idempotent.
- Profile save tests: no activation in the response, and the account is still provisioned.
- Account link tests: refused for a `pending` profile and for an unapproved coach.
- Dashboard tests: banner and disabled actions while unapproved.
- Coach access route tests: each action for a coach; refused for an admin target, the caller, a non-admin caller, and restore on a disabled coach; ban failure changes nothing; one audit row per action.
- Migration assertions: the check constraint refuses `is_approved = true` with `disabled_at` set; the guard refuses a client write to `disabled_at`; the four backfilled coaches are unapproved with no student links.

## 7. Questions answered by Scott (2026-12-06)

1. **Backfill.** Production has four v2 self-registered coaches with no welcome email: one pending, three finished, one of them with 3 students and 2 live profile links. Should the migration set those four to unapproved and clear the links? My recommendation: yes. Each is then approved by flipping its Monday item to `Completed` again.
ANS: Agreed
2. **Revocation.** Is approval one-way, or should an admin control in the dashboard revoke it?
ANS: Create a revocation and coach disable function associated with the coach assist function. We have existing active coaches that have retired so need to disable them and revoke their role privileges. 
3. **Outstanding links for approved coaches.** Should their existing 7-day profile links stay valid, or be cleared at release? My recommendation: keep them.
ANS: agreed.

## Prior Art and Sanctioned Primitives

Capabilities audited: an approval flag, its server-owned write, one-use link minting, a database gate on minting, a role-scoped read of the coach's approval, the access-denied audit entry and alerting.
Leveraged components: Supabase Postgres (RLS, column grants, triggers), Supabase Auth (Auth Admin), Next.js middleware, Sentry, the repository's central data access factory.

- **Supabase Postgres RLS and grants.** Official docs: https://supabase.com/docs/guides/database/postgres/row-level-security and https://www.postgresql.org/docs/current/sql-grant.html. Sanctioned primitive: column-level `GRANT SELECT (cols)` plus a role-scoped policy. Repository precedent: `deploy/db-roles/coach-role-grants.json` and the `central_*` policies on `profiles`. Deviation: none.
- **The profile guard trigger.** Repository precedent: `guard_profile_privileged_columns` already makes `is_approved` server-managed. Reused, not changed.
- **One-use tokens.** Repository precedent: `regenerate_competitor_profile_link` and `student_activations` with hashed tokens and atomic redemption (`lib/students/account.ts`). Reused, gated on approval.
- **Supabase Auth.** Official docs: https://supabase.com/docs/reference/javascript/auth-admin-createuser. Sanctioned primitive: Auth Admin `createUser` and `updateUserById` through `lib/supabase/auth-admin.ts`. Deviation: none.
- **Next.js middleware.** Official docs: https://nextjs.org/docs/app/building-your-application/routing/middleware. Sanctioned primitive: return a `NextResponse` with status 401 from `middleware.ts`. Repository precedent: `middleware.ts` already gates `/student`.
- **Audit and alerting.** Repository precedent: `activity_logs` (FERPA activity logging) and `@sentry/nextjs` (`Sentry.captureMessage` in `lib/jobs/runner.ts`). Deviation: none.
- **Disabling a coach.** Official source: Supabase Auth `AdminUserAttributes.ban_duration` (installed `@supabase/auth-js` 2.69.1 types: "Setting the ban duration to 'none' lifts the ban"), and the Auth server source (`internal/api/auth.go` `authenticateBearerToken`, `internal/models/user.go` `Ban`). Sanctioned primitive: `updateUserById(id, { ban_duration })` through `lib/supabase/auth-admin.ts`. Repository precedent: `app/api/admin/reset-coach-password/route.ts`. Deviation: none.
- **401 from a server component.** Official source: installed Next 15.5.9 `next/navigation` `unauthorized()`. Sanctioned primitive: `unauthorized()` with `experimental.authInterrupts`. Deviation: the flag is experimental; see §5.

Custom mechanisms approved:
- None. The shared check is a small helper over existing grants; it adds no new token, signing or session mechanism.

## Source-of-Truth Impact

- Canonical documents consulted:
  - `docs/source-of-truth/architecture/authentication-standards.md` (coach registration, student activation and recovery);
  - `docs/source-of-truth/features/student-dashboard.md`;
  - `docs/source-of-truth/features/coach-email-notification-spec.md` (coach welcome);
  - `docs/source-of-truth/integrations/monday-integration.md` (welcome webhook);
  - `docs/superpowers/specs/2026-12-04-student-identity-saml-dashboard-design.md`.
- Binding invariants:
  - `is_approved` stays server-managed.
  - Anon never gets internal data.
  - Central data access uses grants and policies, not per-route definer routines.
  - No PII in logs.
  - Activation and profile tokens stay hashed or opaque, single-use and 7-day.
  - SkillBit accounts are created just-in-time at the SAML launch.
- Conflicts discovered: the 12-04 spec §4.4 ties activation to the profile save and recovery to the profile link. Resolved by G8 and G9; see §5.
- Required documentation updates:
  - `authentication-standards.md`: the approval gate, the separate links and the recovery path.
  - `student-dashboard.md`: the pending message and both links.
  - `monday-integration.md`: the webhook approval write.
  - `coach-email-notification-spec.md`: the welcome step ordering.
  - `authentication-standards.md`: revoke and disable, the Auth ban, and `disabled_at`.
  - Both bucket README rows and the Last verified footers.
