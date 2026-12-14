# Student identity, SkillBit SAML sign-on and the student dashboard

**Status:** design, awaiting Scott's review (2026-12-04; revised 12:44 PST for SkillBit JIT creation, D16; split into two phases 12:57 PST, D17; SkillBit's answers to §9 folded in 2026-12-05, D18; approved 2026-12-05 08:58 PST; data boundary amended D19).
**Season:** 2027. The student population starts empty; there is nothing to migrate.
**Source request:** Scott, 2026-12-04 10:29 PST: SAML "will give us the ability to assign a domain (cyber-guild.org) based ID for every student. Then we would like to implement a student dashboard where they can enter the gaming platform by clicking a link. This dashboard will also become a way for us to push announcements to the students without getting blocked by the school email servers."
**Partner document:** `docs/source-of-truth/integrations/SkillBit _ MetaCTF SSO Instructions for SynED.pdf` (group id `iesyned-g7wq1k`).

## 0. Phasing (D17)

SkillBit is moving to a new platform and rewriting its API (Scott, 12:49 PST). Everything that calls the game API waits for that definition.

**Phase 1 — planned now (no game API calls):**

- Handles, the `game_handles` registry and the immutability trigger (§4.1); coach handle at profile setup (§4.5).
- Student auth accounts, the `handle_new_user` change, middleware confinement, the student role and the RLS audit including `coach_library_select` (§4.2, §4.3).
- Activation tokens and lost-password regeneration (§4.4).
- Stop sending student data to MetaCTF at profile complete: the onboarding `createUser` call is switched off (removal only; nothing replaces it in Phase 1).
- The SAML signer, Vault reader, metadata route and launch route (§5), with constants in one module so new-platform values can be swapped in. The end-to-end check runs against SkillBit's test org "IE Mayors Cyber Cup 2027 (Test)" in SkillBit Labs (D18) once SkillBit gives that org's ACS URL and RelayState (§9); the HS256 route (§5.5) is retired only after that check passes.
- The student dashboard shell, report card access and announcements (§6). The scores card shows "Scores coming soon" until Phase 2.
- Season archive ban and restore of student accounts (§7.3).

**Phase 2 — provisional, planned when SkillBit sends the new API definition (SkillBit, 2026-12-05: "The API specs for SkillBit Labs are still in progress."):**

- §4.6 (linking after first sign-in, pending team assignment), §4.7 (school codes in team payloads), §7.2 (game-link states), the scores card data and the Phase 2 rows of §7.4. These sections describe today's API (`syned_user_id`-keyed calls) and will be rewritten against the new definition. Known so far (D18): the Flash CTF progress call takes `email` (`GET https://api.metactf.com/integrations/syned/v1/scores/get_flash_ctf_progress?email=<handle>@cyber-guild.org`; today's client sends `syned_user_id` to the same path, `lib/integrations/game-platform/client.ts:242-245`), and users are matched by email.
- Retiring `sendPasswordReset` and the coach `createUser` path along with the rest of the old client.

## 1. Intent

Today the app creates a MetaCTF/SkillBit account through the game platform API and the student must then change that account's password before signing in. Students lose track of those credentials and some create their own accounts, which coaches and admins then merge by hand.

This design replaces that with:

1. a name-free game identity for every student and coach, `cg-xxxxxx@cyber-guild.org`;
2. a student sign-in to the coach-dashboard;
3. SAML single sign-on from the coach-dashboard into SkillBit, signed with a key held in Supabase Vault;
4. a student dashboard with scores, the report card PDF, the game launch button and an announcements panel.

Every external system receives abstracted data. Personal data stays in the coach-dashboard, which holds the only mapping from handle to person. Scott, 11:06 PST: "If we are providing and educational institution access to that service all personal data remains in the Coaches-Dashboard and the external system get abstracted information. That is why the IDs are so important."

## 2. Goals, non-goals, anti-goals

**Goals**

- A student reaches SkillBit with one click from the dashboard and never handles a SkillBit password.
- The coach-dashboard UUID (`syned_user_id`) and SkillBit's user id stay linked for the life of the student, across seasons, whatever happens to names or emails. With JIT creation (D16) the link is carried by the signed assertion, not by an API create call. SkillBit matches users by email (D18), so the immutable handle email (NameID) is the key; the `syned_user_id` attribute is still sent.
- Admins can post announcements that students read on the dashboard, independent of school mail filtering.
- No long-lived signing secret outside Vault; the retired HS256 hand-off and its shared secret are removed.

**Non-goals (v1)**

- Coach-authored announcements (Scott: "Option 1, admins only for now").
- Read/unread tracking for announcements.
- Student email delivery of any kind to `cyber-guild.org` handles (they have no mailbox).
- Parsing SP-initiated `AuthnRequest`s. A student who starts at SkillBit is handled by the unsolicited Response in §5.6, which SkillBit supports (D18).
- Rebuilding the rest of the Game API integration (post-lockdown list item); this design changes only the user/team payloads and the SSO path.

**Anti-goals**

- Sending a student's last name, email or school name to SkillBit.
- Parsing inbound SAML in the coach-dashboard.
- A student session ever resolving to the `coach_app` or `coach_admin` workload role, or reading any coach-only table.
- A student auth user creating a `profiles` row (which today makes an approved coach, §4.2).

## 3. Decisions (Scott, 2026-12-04)

| # | Decision | Scott's words |
|---|---|---|
| D1 | No migration; the 2027 student table starts empty. | "there are no existing account. This start with the 2027 season" |
| D2 | The `cyber-guild.org` address is a sign-in name only, no mailbox. | "Sign-in name only" |
| D3 | Sign-in and game access both start at profile complete; the media release is collected in parallel (legal cleared last season). | "Option 1 gets them on the platform quickly while faculty can get the release forms signed." |
| D4 | Dashboard content: Game Platform scores, report card PDF link, announcements in a fixed panel with internal scroll. | "Scores from the Game Platform dashboard. A link to their report card PDF, and a scrolling panel with announcements. Fixed panel with internal scroll." |
| D5 | Announcements are admin-authored only. | "Option 1, admins only for now" |
| D6 | Keep API creation of SkillBit users for the immutable `syned_user_id` ↔ SkillBit id link. | "we have an immutable record of the coach-dashboard game uuid for the student crosslinked with SkillBits internal user ID" |
| D7 | Handles are name-free. | "Name free id as that prevents any PII leaks." |
| D8 | COPPA: covered by the school–parent agreement; external systems get abstracted data. | see §1 quote |
| D9 | SkillBit first name = real first name; last name = the `cg-` handle. | "the handle is the first name (real) last name is the cg handle. That will help with the game platform board listing." |
| D10 | School affiliation sent to SkillBit is an abstracted code. | "Abstracted code" |
| D11 | Coaches also get handles; coach registration and sign-in are unchanged; the handle is assigned at coach profile setup and used for SkillBit. | "On profile setup we assign them a game platform id which is their handle@cyber-guild.org." |
| D12 | Returning students keep their handle and SkillBit link. | "Keep handle and link" |
| D13 | No Supabase OAuth 2.1 Server. | "I don't want to use the supabase route as it seems dead and unmaintained." |
| D14 | SAML, signing key in Vault. | "Yes, SAML via Vault" |
| D15 | A narrow in-app signer (fixed template + `xml-crypto`), IdP-initiated only. | "Option 1, narrow signer" |
| D17 | Split into two phases. Phase 1 is planned now; Phase 2 waits for SkillBit's new API definition (they are moving to a new platform and rewriting the API). | "They are rewriting the API because they are on a new platform. That means we have to rewrite the API." / "Yes, split it" |
| D16 | SkillBit creates accounts just-in-time at first SSO sign-in; the profile-complete API user creation is retired. Supersedes the API-creation part of D6; the `syned_user_id` link it protects is kept (§4.6). | "SkillBit confirmed that the accounts will be JIT created in SSO. That means we need to retire the API call with the profile complete metaCTF user creation." (12:44 PST) |
| D18 | SkillBit's answers to §9 (relayed by Scott, 2026-12-05 08:47 PST): IdP- and SP-initiated sign-in both work; accounts are JIT-created with no pre-provisioning; users are matched by email (Flash CTF API confirmed, SkillBit Labs data to be confirmed); the Response may be signed; test org "IE Mayors Cyber Cup 2027 (Test)" is ready in SkillBit Labs; the Flash CTF API now takes `email`; the SkillBit Labs API specs are still in progress. | "Yup, IdP-initiated login works. So does SP-initiated" / "By email, at least for the Flash CTF API." / "You can sign the Response." / "The API specs for SkillBit Labs are still in progress." |
| D19 | Student data access runs only through the central helpers. `resolveWorkloadRole` (behind `getServiceRoleSupabaseClient()`) maps a student session to `coach_student`; `public.data_api_guard()` refuses student tokens, and one restrictive Storage policy blocks students, as database backstops. Replaces the student RLS policies in §4.3. Reason: 57 SECURITY DEFINER functions and the coach-library bucket are reachable by any `authenticated` token, which RLS cannot separate by user type (production catalog, 2026-12-05). | "This will be built into the supabase helper and not outside it. Correct? All DB access needs to flow through the helpers to centralize security and access management." / "Yes, write the plan" |
| D20 | *(Amended 2026-12-14: plus the student's own score totals, see the [SkillBit API design](2026-12-14-skillbit-partner-api-design.md) S3.)* A student session reaches only the game launch, the student's own first name and handle, and announcements. Demographic updates stay on the one-time profile link, which is never reachable from the student dashboard. | "We still need the \"one access\" key for the student to update their demographic data. That path should never be available in their dashboard. If their dashboard access is compromised it should only allow the attacker into the gaming platform. Never into the Coach Dashboard system." |
| D21 | Profile completion gates dashboard access: the account and activation token come only from a completing save on the one-time link, and the dashboard and launch refuse a student whose profile is pending. | "Completing that data is the gate to access their dashboard." |

Calls I made, for Scott to check while reading: lost passwords are handled by the coach regenerating the student's link (§4.4); a returning student is restored from the coach's archived list, not re-entered (§7.3); no read tracking (non-goal); attribute names in §5.3; key type and validity in §5.4; the student role mechanism is decided at planning under the constraint in §4.3; the signer signs the Response, not the Assertion (§5.3, D18); the scores card stays in Phase 2 although the Flash CTF endpoint is defined, because the rest of the new API (including SkillBit Labs data) is not (§0).

## 4. Identity and accounts

### 4.1 Handles

- Format `cg-` followed by six characters from a lowercase base32 alphabet without look-alike characters (`abcdefghjkmnpqrstuvwxyz23456789`); generated with `crypto.randomInt`, retried on collision.
- Stored once per person: `competitors.game_handle` and `profiles.game_handle` (coaches), each `UNIQUE`, with one shared uniqueness check across both tables (a single `game_handles` registry table with the handle as primary key and an owner reference is the simplest way to enforce it).
- Immutable: a trigger rejects any `UPDATE` that changes a set handle. A handle is never reused, including after archive.
- The game platform id is `<handle>@cyber-guild.org`.
- Coaches see their students' handles in the roster; students see their own on the dashboard and activation page.

### 4.2 Student auth account

- Created server-side when a student's profile first becomes complete (status leaves `pending`), through `lib/supabase/auth-admin.ts` `createUser` with: email `<handle>@cyber-guild.org`, `email_confirm: true`, no password, and `app_metadata.account_type = 'student'` (`app_metadata` is writable only through Auth Admin).
- `competitors.auth_user_id` (unique, nullable) links the competitor to the auth user.
- **`handle_new_user` must skip students.** Production's trigger (read 2026-12-04) inserts a `profiles` row with `role 'coach'` and `is_approved true` for every new auth user with an email. The migration adds an early return when `NEW.raw_app_meta_data->>'account_type' = 'student'`. Students never get a `profiles` row.
- Sign-in reuses `/auth/login` (Turnstile stays on). The student types the handle; the page appends `@cyber-guild.org` when the input matches the handle pattern.
- `/auth/forgot-password` refuses `cyber-guild.org` addresses in the app. Residual risk: a direct call to Supabase's recover endpoint would send a reset to a nonexistent mailbox and bounce; accepted for v1 and noted for the post-launch review.

### 4.3 Authorization for students

- Middleware: a user whose `app_metadata.account_type` is `student` may reach only `/student`, `/auth/*` and `/api/student/*`; any `/dashboard` request redirects to `/student`. A coach or admin requesting `/student` is redirected to `/dashboard`.
- Constraint for planning: a student session must never resolve to `coach_app` or `coach_admin` in `lib/supabase/workload-role.ts` (today any non-admin resolves to `coach_app`). Planning reads `lib/supabase/server.ts` and `workload-role.ts` and picks one of: a new workload role (proposed name `coach_student`, **name for Scott's approval before use**) or student reads only through the user-session client under RLS. Either way the student path gets its own grants in `deploy/db-roles/`.
- RLS audit: production has 100 `public` policies granted to `authenticated` or `public` (counted 2026-12-04). Every one is re-read for a student identity. Three are unconditional reads: `coach_library_documents.coach_library_select`, `nice_framework_work_roles.allow_read`, `nice_framework_work_roles.allow_read_nice_work_roles`. `coach_library_select` must be restricted to coach and admin profiles; the NICE work-role reference table may stay readable.
- Superseded by D19: students read through `coach_student` in the central helper (own competitor row and announcements, filtered by the verified user id); the guard refuses student tokens at the Data API; a restrictive Storage policy blocks students. The coach-library restriction above stays.
- `anon` gets nothing new (standing rule; checked against the production catalog, not a replay).

### 4.4 Activation and lost passwords

- When the auth account is created, the server issues an activation token: 32 random bytes, stored only as a SHA-256 hash with an expiry (7 days) on a `student_activations` row (competitor id, token hash, expires_at, used_at). Unlike `profile_update_token`, it is never stored in plain text and never shown to coaches.
- The profile page, after a successful save that completes the profile, continues straight to "Set your password", showing the student's handle. `POST /api/student/activate` takes the token and password, checks the hash, expiry and single use, sets the password through Auth Admin `updateUserById`, marks the row used and writes `activity_logs` (no PII).
- Lost password: the coach uses the existing "regenerate link" action (`app/api/competitors/[id]/regenerate-link/route.ts`); when the student already has an auth account it also issues a fresh activation token, and the link leads to "Set a new password".

### 4.5 Coaches

- Coach registration and coach sign-in are unchanged (real email).
- At coach profile setup the server assigns `profiles.game_handle`. SkillBit creates the coach's user at their first SSO sign-in (D16), from the assertion: first name = real first name, last name = handle, email = handle email, `syned_user_id` = the coach's profile id.
- Coaches launch SkillBit from the dashboard through the same SAML route as students (§5).

### 4.6 SkillBit link under JIT creation (D16) — Phase 2, provisional

> **Amended 2026-12-14.** Replaced by the [SkillBit API design](2026-12-14-skillbit-partner-api-design.md) §4: each score sync links students by handle email, there is no separate linking job, and teams are not sent.

- Retired: the profile-complete `createUser` call for competitors (`lib/integrations/game-platform/service.ts`, the onboarding path that sends `syned_user_id: competitor.id`) and the coach `createUser` path, plus the coach "reset game password" action (`sendPasswordReset`), since SSO users have no SkillBit password.
- Kept: every other API call. They are keyed by `syned_user_id` (`getUser`, `assignMemberToTeam`, `getScores`, `getFlashCtfProgress` in `lib/integrations/game-platform/client.ts`), so the assertion carries `syned_user_id` (§5.2). SkillBit matches users by email (D18): the new API is expected to be keyed by the handle email, which is immutable (§4.1), so the link holds without SkillBit storing `syned_user_id` (hypothesis until the new API definition arrives).
- Linking: after a launch, a queued job looks the user up by handle email (today's `getUser` takes `syned_user_id`; the new call is defined by SkillBit's rewrite). When SkillBit returns the user, the job records `metactf_user_id` and `metactf_username` through the existing `upsertGamePlatformProfile`, checks that the returned identity matches (the existing identity-mismatch guard, re-keyed to the handle email), creates the initial `game_platform_stats` row, and then applies any pending team assignment. Until then the coach roster shows "waiting for first sign-in".
- Team assignment for a member who has not signed in yet is held as pending and applied by the linking job (whether SkillBit can assign before first sign-in is a §9 question; if it can, the hold is skipped).

### 4.7 School codes — Phase 2, provisional

> **Amended 2026-12-14.** Not built. The [SkillBit API design](2026-12-14-skillbit-partner-api-design.md) (S4) stops sending teams, so no school value leaves the dashboard.

- New table `school_codes` (`code` primary key, `school_name` unique). The code is `sch-` plus six characters from the handle alphabet, assigned the first time a school name is sent to SkillBit.
- `affiliation` in every SkillBit payload is the code. The current fallback in `lib/integrations/game-platform/service.ts` that treats only null as missing (B4 hypothesis) is replaced: a blank school name never reaches the code lookup.

## 5. SAML sign-on to SkillBit

### 5.1 Flow (IdP-initiated)

1. The signed-in student or coach clicks "Enter the game".
2. `GET /api/game-platform/saml/launch` checks `getUser()`, loads the caller's handle, real first name and `syned_user_id`, and refuses (409, generic message) when there is no handle. A SkillBit user is not required: the first launch creates it (D16). After responding, the route queues the linking job (§4.6) when the caller is not yet linked.
3. It reads the signing key and certificate from Vault (§5.4), builds the SAML Response (§5.2), signs it (§5.3) and returns a small HTML page that auto-submits a POST form to SkillBit's ACS with `SAMLResponse` (base64) and `RelayState` = SkillBit's start URL. The page sets `Cache-Control: no-store`; the app's CSP must allow `form-action https://app.metactf.com`.
4. SkillBit validates the signature against the certificate we registered and signs the user in.

Fixed values from SkillBit's document (current platform), held as constants in one module. The test org "IE Mayors Cyber Cup 2027 (Test)" in SkillBit Labs is the end-to-end target (D18); its ACS URL, RelayState and entity ID are not yet given (§9) and may differ from these:

| Value | Constant |
|---|---|
| SP entity ID / audience | `https://app.metactf.com/` |
| ACS URL / Recipient / Destination | `https://app.metactf.com/saml/module.php/saml/sp/saml2-acs.php/iesyned-g7wq1k` |
| RelayState | `https://app.metactf.com/authroute.php?p=iesyned-g7wq1k` |

Our IdP entity ID: `https://coach.cyber-guild.org/saml/idp`. Our IdP "Single Sign-On URL" given to SkillBit: the launch route (§5.6).

### 5.2 Response content

- `samlp:Response` with `ID` (`_` + 32 random hex), `Version="2.0"`, `IssueInstant`, `Destination` = ACS; `saml:Issuer` = our entity ID; `StatusCode` Success.
- One `saml:Assertion`: `ID`, `IssueInstant`, `Issuer`; `Subject` with `NameID` format `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` = `<handle>@cyber-guild.org`; `SubjectConfirmation` method bearer with `SubjectConfirmationData` `Recipient` = ACS and `NotOnOrAfter` = now + 5 minutes (no `InResponseTo`: unsolicited); `Conditions` `NotBefore` = now − 1 minute, `NotOnOrAfter` = now + 5 minutes, `AudienceRestriction` = SkillBit entity ID; `AuthnStatement` with `AuthnInstant`, `SessionIndex` and `AuthnContextClassRef` `urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport`; `AttributeStatement` with `firstName`, `lastName`, `email`, `syned_user_id`.
- Values: `firstName` = real first name; `lastName` = handle; `email` = handle email; `syned_user_id` = the competitor id (students) or profile id (coaches), the same UUID the API already uses. No other personal field is sent.
- The XML comes from a fixed template. Every substituted value is XML-escaped for both element text and attributes (the class of bug in samlify CVE-2026-46490). Only the handle, the first name, generated IDs and timestamps are substituted.

### 5.3 Signing

- `xml-crypto` `SignedXml` signs the **Response** (reference by the `samlp:Response` `ID`; SkillBit: "You can sign the Response", D18) with RSA-SHA256 (`http://www.w3.org/2001/04/xmldsig-more#rsa-sha256`), digest SHA-256, transforms enveloped-signature + exclusive C14N, and `publicCert` set so `KeyInfo` carries the certificate. The `Signature` element is placed immediately after the Response's `Issuer`, as the SAML protocol schema requires. The enveloped signature covers the Assertion inside it. Signing the Assertion as well stays available in the signer if SkillBit's test org asks for it.
- A unit test verifies every produced Response with `xml-crypto`'s own verifier against the certificate and checks the schema order of the signed Response. The production code path never verifies or parses inbound SAML.

### 5.4 Key custody

- An RSA 3072 key and a self-signed X.509 certificate valid for 3 years, generated by Scott locally with `openssl` (the private key never passes through chat, the repository or logs).
- Both are stored in Vault and read through `lib/secrets` `get_coach_secret` with a new reader entry in `deploy/db-roles/vault-readers.json`. **Proposed Vault names, for Scott's approval before use:** `GAME_PLATFORM_SAML_PRIVATE_KEY`, `GAME_PLATFORM_SAML_CERTIFICATE` (they follow the existing `GAME_PLATFORM_*` names). Reader roles: whichever role the launch route runs under for coaches and students (decided with §4.3).
- Vault missing or unreadable → the launch route answers 503 with a generic message; there is no environment-variable fallback.
- Rotation: generate a new pair, give SkillBit the new certificate, wait for their confirmation, then replace both Vault entries. The certificate is also served at `GET /api/game-platform/saml/metadata` as IdP metadata (entity ID, SSO URL, certificate) for SkillBit's setup.

### 5.5 Retired

- `app/api/metactf/sso/route.ts` (HS256 JWT with `GAME_PLATFORM_SSO_KEY`), its `gamePlatformSso` Vault reader entry and the `GAME_PLATFORM_SSO_KEY` Vault entry, once the SAML launch is verified in production.

### 5.6 SP-initiated sign-in

SkillBit's document asks for our "Single Sign-On URL". We give the launch route. If a user starts at SkillBit and SkillBit redirects there with a `SAMLRequest`, the route ignores the request entirely (no parsing) and answers with the same unsolicited Response after sign-in. SkillBit says SP-initiated sign-in works (D18); that it accepts an unsolicited Response in reply to its redirect is checked in the test org. If it does not, answering the `AuthnRequest` with `InResponseTo` is a follow-up design, not part of v1.

## 6. Student dashboard

### 6.1 Page

`/student`, server-rendered, desktop and mobile:

- Header: the student's first name and handle.
- Scores card (Phase 1 shows "Scores coming soon"; data arrives in Phase 2): the student's own Game Platform figures, from the same tables and helpers the coach Game Platform dashboard uses (`game_platform_*`), filtered to the student. Totals come from SQL aggregation, never from summing a `.select()` result (row cap).
- Report card: a link to the PDF (§6.2).
- "Enter the game" button (§5.1); always available once the student has a handle (the first launch creates the SkillBit user).
- Announcements: a panel of fixed height with internal scroll (`overflow-y-auto`), newest first.

### 6.2 Report card

`app/api/game-platform/report-card/[competitorId]/route.ts` and `.../pdf/route.ts` (both check `getUser()` on main) add one allowed caller: the student whose `competitors.auth_user_id` equals the user id. Any other competitor id returns 403. The student page builds the link from the student's own competitor id only.

### 6.3 Announcements

- Reuse `competitor_announcement_campaigns` (columns verified 2026-12-04: `id, subject, body_markdown, body_html, created_by, status, created_at, completed_at`). Add `post_to_dashboard boolean not null default false`, `audience_coach_id uuid null` (null = all students), `published_at timestamptz null`.
- The admin mailer composer (`/dashboard/admin-tools/mailer`) gains "Post to student dashboards", alone or with email. Its coach filter becomes `audience_coach_id` for dashboard posts.
- Student RLS: `post_to_dashboard and published_at is not null and (audience_coach_id is null or audience_coach_id = <the student's coach_id>)`.
- `body_html` is sanitized at write time and rendered as sanitized HTML on the dashboard.

## 7. States and failure paths

### 7.1 Student account

| State | Entered by | Leaves to |
|---|---|---|
| none | competitor created | created (profile complete) |
| created (no password) | auth user created | active (activation) |
| active | password set | disabled (season archive) |
| disabled | `run_season_archive` sweep: Auth Admin ban | active (coach restores) |

Illegal transitions: creating a second auth user for a competitor that has one; activating with a used or expired token; any change to a set handle.

### 7.2 Game link — Phase 2, provisional

> **Amended 2026-12-14.** The states are now `waiting` and `linked`. See the [SkillBit API design](2026-12-14-skillbit-partner-api-design.md) §8.

`awaiting_first_sign_in` (handle assigned, no SkillBit user) → `linked` (the linking job recorded `metactf_user_id` after the first SSO sign-in, §4.6) → `team_assigned` (pending team assignment applied). A failed `getUser` or assignment keeps the current state and records `sync_error`; the job queue retries. The launch route requires only a handle.

### 7.3 Season archive and restore

- `run_season_archive` keeps `game_handle`, `auth_user_id` and `game_platform_id` in the archived student row. After the sweep, the archive route bans each archived student's auth user through Auth Admin.
- A coach restores a returning student from their archived list: the competitor row returns with the same handle and links, the auth user is unbanned and a new activation token is issued. A returning student is never re-entered as new, so there are no duplicates to merge.

### 7.4 Failures

| Failure | Behavior |
|---|---|
| Auth user creation fails at profile complete | Profile save still succeeds; a queued job retries; the coach roster shows "sign-in pending"; error recorded without PII. Once the account exists, the coach's regenerate link delivers the activation step. |
| SkillBit has no user after a launch (JIT failed or user abandoned) | The linking job finds no user, retries on its schedule, and stays "waiting for first sign-in"; the student can launch again. No API create is attempted. |
| `getUser` returns a different `syned_user_id` | Existing identity-mismatch guard: no link recorded, error recorded without PII, admin alert. |
| Activation token expired or used | Page explains and asks the student to get a new link from their coach. |
| Vault key unavailable | Launch 503, generic message, no fallback. |
| Signing throws | Launch 500, generic message; logged with error name only. |
| SkillBit rejects the assertion | Seen on SkillBit's side; the test group check (§8) is the gate before launch. |

No route returns or logs student names, emails or handles in error bodies or logs.

## 8. Testing

- Handle generator: format, alphabet, collision retry, cross-table uniqueness, immutability trigger.
- `handle_new_user`: a student auth user creates no `profiles` row; coach registration behavior unchanged (existing tests).
- Middleware: student confined to `/student`; coach and admin unchanged.
- RLS on the Supabase preview branch: a student cannot read another student's row, scores, report card, coach library or any coach table; `anon` reads nothing new; checked again against the production catalog after merge.
- Activation: hash-only storage, expiry, single use, regenerate-link issues a fresh token.
- SAML: signed Response verifies; template escaping (element text and attributes, including `<`, `&`, quotes and non-ASCII first names); signature verifies with `xml-crypto` against the certificate; Signature placed after Issuer; timestamps and audience correct; no personal field beyond first name.
- Report card: owner student 200, other student 403.
- Announcements: audience filtering per coach; sanitization.
- End to end once, on the preview deployment against SkillBit's test org "IE Mayors Cyber Cup 2027 (Test)" (SkillBit Labs), both IdP-initiated (dashboard button) and SP-initiated (starting at SkillBit): profile complete → activation → sign-in → dashboard → Enter the game → signed in on SkillBit.

## 9. Questions for SkillBit

Answered 2026-12-05 (D18, relayed by Scott):

- IdP-initiated and SP-initiated sign-in: both work.
- JIT creation: yes, no pre-provisioning.
- Matching: by email for the Flash CTF API; SkillBit Labs data to be confirmed.
- Signing: the Response may be signed (§5.3).
- Test org: "IE Mayors Cyber Cup 2027 (Test)" in SkillBit Labs.

Still open:

1. For the test org (and later the production org on the new platform): the ACS URL, SP entity ID / audience and RelayState, and whether SkillBit Labs is still served from `app.metactf.com`.
2. Does SkillBit Labs data (beyond Flash CTF) also match users by email?
3. Will the JIT-created user store our `syned_user_id` attribute, or should we stop sending it?
4. Can a team assignment be made through the API before the member's first sign-in?
5. Attribute names we will send: `firstName`, `lastName`, `email`. Domain: `cyber-guild.org`. SSO required for users of that domain: yes. Please confirm.

## 10. Approaches considered

1. **Supabase OAuth 2.1 Server (OIDC).** Supabase handles sign-in and publishes keys. Rejected (D13): beta, and LearningNuggets ruled it reference-only for learner auth (overdue beta, open refresh-error bug, no known production adopters).
2. **Our own OIDC issuer signed with Vercel KMS.** Full control of claims, but a custom authorization server, and LearningNuggets' policy keeps signing keys in Vault, not KMS. Not chosen.
3. **SAML identity provider.** SkillBit's documented protocol. Chosen (D14). Sub-options: a Node IdP library (none maintained; see Prior Art), hosted IdP software (another server, key outside Vault), or a narrow in-app signer (chosen, D15).

## Prior Art and Sanctioned Primitives

Capabilities audited: SAML assertion creation and XML signing; signing-key custody; student authentication; account creation; role-based route gating; row-level isolation; announcement storage; scheduled retries.
Leveraged components: Supabase Auth, Supabase Vault, `xml-crypto`, Next.js middleware, the repository's job queue.

- **SAML IdP libraries.** samlify 2.15.1 (2026-10-21, one maintainer): its site says "A minimal identity provider implementation is included for testing and educational purposes", and it has had critical signature bugs (CVE-2025-47949, fixed 2.10.0; CVE-2026-46490 element-text escaping, fixed 2.13.0). Auth0 `samlp` 8.0.0 and `saml` 4.0.0: both repositories archived (1 Jul 2026 and 2 Nov 2026 per their READMEs). `@node-saml/node-saml` is service-provider only. Deviation: no IdP library is used; see "Custom mechanisms approved" below.
- **xml-crypto** 6.4.0 (2026-10-14, node-saml organization). Official docs: https://github.com/node-saml/xml-crypto#signing-xml-documents. Sanctioned primitive: `new SignedXml({ privateKey, publicCert, signatureAlgorithm, canonicalizationAlgorithm })`, `addReference`, `computeSignature`, `getSignedXml`. Repository precedent: none. Deviation: none.
- **Supabase Auth.** Docs: https://supabase.com/docs/reference/javascript/auth-admin-createuser and the existing `lib/supabase/auth-admin.ts`. Sanctioned primitives: Auth Admin `createUser` (with `email_confirm` and `app_metadata`), `updateUserById` (password, `ban_duration`). Repository precedent: `lib/supabase/auth-admin.ts`, `app/api/auth/set-password/route.ts`. Deviation: none.
- **Supabase Vault.** Repository precedent: `lib/secrets/index.ts` (`get_coach_secret`), `deploy/db-roles/vault-readers.json`. Deviation: none. Matches LearningNuggets PAT-SIGNKEY-0001 (keys in Vault).
- **Supabase SAML.** Docs: https://supabase.com/docs/guides/auth/enterprise-sso/auth-sso-saml. Supabase Auth acts only as a SAML service provider, so it cannot issue assertions to SkillBit. Not used.
- **Supabase OAuth 2.1 Server.** Docs: https://supabase.com/docs/guides/auth/oauth-server. Rejected (D13).
- **Vercel OIDC.** Docs: https://vercel.com/docs/oidc. The token identifies the team, project and environment, not a person, so it cannot carry a student's identity. Used only as today: the workload identity behind the Vault read.
- **Job queue.** Repository precedent: `docs/source-of-truth/operations/job-processor.md`. Used for auth-account creation retries and the SkillBit linking job (§4.6).

Custom mechanisms approved:

- **SAML Response template and signer** (Scott, D15). Why available primitives fail: no maintained production Node SAML IdP library exists (above). Lifecycle cost: one module with a fixed template, constants from SkillBit's document, `xml-crypto` signing and its tests; upgrades follow `xml-crypto` releases; no inbound SAML parsing, which removes the signature-verification bug class.
- **Handle generator and activation tokens.** Standard library `crypto.randomInt` / `crypto.randomBytes` and SHA-256; no library offers this domain logic.

## Deviations from LearningNuggets

- LearningNuggets has no SAML. Its learner sign-in uses its own door identity protocol; this design uses Supabase password sign-in plus an in-app SAML signer.
- LearningNuggets keeps `account_type` in `profiles` and injects it into the JWT with `custom_access_token_hook`. This design keeps students out of `profiles` (because `handle_new_user` makes every profile an approved coach) and marks them in Auth `app_metadata`. No access-token hook is added.
- Same as LearningNuggets: signing keys in Vault (PAT-SIGNKEY-0001), not Vercel KMS.

## Source-of-Truth Impact

- Canonical documents consulted: `docs/source-of-truth/integrations/sso-partner-integration.md`, `integrations/game-platform-integration.md`, `integrations/README.md`, `architecture/authentication-standards.md`, `operations/student-archive-runbook.md`, and the SkillBit PDF.
- Binding invariants: `getUser()` for authorization; RLS as the last line; coaches see only their own competitors; no PII in logs or errors; `anon` never reaches internal data; secrets only in Vault; repo migrations applied only by merge; Turnstile on public forms; `must_change_password` and `coach_registration_pending` are server-owned.
- Conflicts discovered: `handle_new_user` creates an approved coach profile for every auth user (resolved, §4.2); `coach_library_select` lets any signed-in user read (resolved, §4.3); `service.ts` sends student real names and emails to MetaCTF (replaced, §4.5, §5.2).
- Required documentation updates, in the PRs that ship the behavior:
  - `integrations/sso-partner-integration.md`: replace the MetaCTF HS256 note with the SAML launch; document constants, key custody, rotation and metadata.
  - `integrations/game-platform-integration.md`: JIT user creation at first SSO sign-in and the retired `createUser`/`sendPasswordReset` paths; the `syned_user_id` linking job; abstracted team payloads (school code); student and coach handles.
  - `architecture/authentication-standards.md`: student accounts, `app_metadata.account_type`, middleware confinement, activation tokens.
  - `operations/student-archive-runbook.md`: ban and restore of student accounts.
  - A new `features/student-dashboard.md`: page, report card access, announcements.
  - Each bucket README status row and `Last verified` footer.
