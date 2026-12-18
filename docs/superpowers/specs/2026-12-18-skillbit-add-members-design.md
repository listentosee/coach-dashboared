# SkillBit: add students to the organization (design)

Status: built 2026-12-18 on Scott's instruction ("Push it to production and run some real ones and adjust as needed"). Open decisions 2 and 3 take the recommended answers (keep rule (d); report only). Not in this build: the interval change (the jobs stay paused; production tests use one-time syncs from the admin trigger). "Waiting more than a day" is reported as `pendingOverDay`, a pending invite older than a day. Nothing here resumes the paused game platform jobs.

Supersedes the 2026-12-15 draft (kept only in session notes). What changed is driven by four live tests against the "IE Mayors Cyber Cup 2027" organization (2026-12-15 and 2026-12-18) and Roman Bohuk's replies of 2026-12-18 06:23 UTC and 21:39 UTC.

## What the live tests showed

All tests used the synthetic test student on Scott's test roster. Reports hold counts, codes and field names only.

| # | Request | Result |
|---|---|---|
| 1 | `POST /members`, `invite_if_missing: false`, student had signed in by SAML but never opened SkillBit Labs | HTTP 400, row `INVALID_IDENTIFIER`, "No user found". Nothing changed. |
| 2 | Same, `invite_if_missing: true` | HTTP 200, row `ok`, `kind: ghost_invite`, `created: true`, no `user_id`. One invite in the org; member search finds nothing. |
| 2 | Repeat while invited | HTTP 400 with a bulk body, row `ALREADY_INVITED`. No second invite. |
| 3 | Invite values | `auto_add: true`, `status: not_registered`, `role: member`, `invite_type: org`, lifetime 90 days. |
| 4 | Add after the student clicked Access and opened SkillBit Labs | Student is an `active` `member` with a `user_id`; the invite is gone. Each add returns HTTP 200, `kind: already_member`, `created: false`, with `user_id`. |
| 4 | `GET /members?org_id=…&search=<email>` | One exact row: `active`, `member`, `user_id`. |
| 4 | `GET /users/{id}?view=progress` | HTTP 200: `challenges` (689 rows: `challenge_id`, `title`, `date_solved`, `points_earned`, `total_points`, `is_solved`, `is_private`, `tags`, `groups`), `tags`, `scope`, and `summary`. `summary` carries `first_name`, `last_name`, `email`, `username` plus totals. |
| 4 | `GET /users/{id}?view=activity` | HTTP 200, 0 rows (the student has solved nothing). |

Roman, 2026-12-18: the add failed because a SAML sign-in alone does not create a SkillBit Labs account; the student must open Labs with the Access button. "Add "invite_if_missing": true to the request, which will let you add users to the org." Progress on public challenges is now readable with `view=progress`. cyber-guild.org accounts can no longer join a group with a join code.

## SkillBit's answers (Roman, 2026-12-18 21:39 UTC)

Scott sent eight follow-up questions at 2026-12-18 17:18 UTC. Answers, verbatim except where marked:

| # | Question | Answer |
|---|---|---|
| 1 | Does a ghost invite email the cg- address? | "No, invites don't send any emails" |
| 2 | How does an expired invite appear in `GET /orgs/{org_id}/invites`; can it be re-sent first? | "Expired invites drop off GET /invites. To extend one before then, revoke it and POST /members again. After it expires, just POST again." |
| 3 | Can SAML sign-in land the student directly in SkillBit Labs, so the account exists after the first sign-in? | "Done" (no further detail; not yet tested on our side) |
| 4 | Does `POST /members` reactivate an inactive or removed member? | "Removed members, yes. POST /members adds them back (re-add them to their groups too). Inactive is only set on our end, so that won't come up." |
| 5 | Does `view=activity` include public-challenge solves? | "view=activity only covers public challenges and depends on each student's privacy settings. Use view=progress, which covers public and your private challenges." |
| 6 | Format of `date_solved` in `view=progress` | "An ISO 8601 UTC timestamp, like 2026-12-18T15:04:05+00:00. It's null until the challenge is solved." |
| 7 | Is a solve one question or a whole challenge? | "A whole challenge. A correct answer to a single question shows as a "submission"." |
| 8 | Does the old Flash CTF token still work? | "Yes, same token" |

## Design

**Who does it.** Unchanged: a step inside `linkStudents` in the existing `game_platform_sync` job, between reading the member list and writing links. No new job. Interval set to 4 so the job really runs every 5 minutes.

**Who is sent.** A student is sent only when all hold: (a) no active member has their cg- address, (b) no pending invite for that address in `GET /orgs/{org}/invites`, (c) no verified link, (d) a recorded SAML launch, (e) the launch route's rules still pass (`auth_user_id` set, handle matches `GAME_HANDLE_PATTERN`, status not `pending`, `is_active` not false, coach `is_approved`). Rule (b) is new: without it every invited student is re-sent each run and gets `ALREADY_INVITED`.

**The call.** `POST /members` as `{items:[…]}`, 100 rows per call, one attempt. Each row: `org_id`, `identifier` = cg- address, `role: 'member'`, **`invite_if_missing: true`** (was false).

**Outcomes per row** (from tests 2 and 4):

| Row result | Meaning | Action |
|---|---|---|
| `ok`, `kind: ghost_invite` | Invite created; student has no Labs account yet | Count as invited. Nothing else. |
| `ok`, `kind: already_member`, `user_id` | Already a member | Linking on the re-read member list handles it. |
| `ok`, other `kind` with `user_id` (not yet seen) | Hypothesis: a direct add of a student who already has a Labs account | Same as above. |
| `ALREADY_INVITED` | Invite still pending | Count as invited, not as an error. |
| any other error | Failure | One fixed code `skillbit_member_add`; linking and scores continue. |

The POST helper accepts a valid bulk body on 200, 201, 207 and 400 (400 confirmed in test 2). Success is still judged by re-reading the active member list, never by the reply. Free text in `message`, `data` and `detail` is never stored or logged; `detail` and `data` carry the address.

**When a student becomes a member.** A student becomes a member once they have a SkillBit Labs account. In test 4 that took the Access button, and SkillBit then turned the invite into membership (`auto_add: true`). SkillBit now says SAML sign-in lands the student directly in Labs (answer 3). If so, the first SAML sign-in creates the account. The next add should then return a direct membership with a `user_id`, not a ghost invite. That is a hypothesis until a fresh student is tested. Students who signed in before the change may still hold a ghost invite; the invite turns into membership when they reach Labs. Either way the delay from first sign-in to link is up to one sync cycle (about 5 minutes) once the account exists. `invite_if_missing: true` stays, to cover both paths.

**No email to students.** A ghost invite sends no email (answer 1), so the add step never causes mail to a cg- address.

**Invites expire after 90 days.** An expired invite drops off `GET /orgs/{org}/invites` (answer 2). Rule (b) therefore needs no special case: a student whose invite lapsed is no longer listed and is sent again on the next run, which creates a new invite. The design does not revoke or extend invites before expiry.

**Reporting.** Job output adds counts only: sent, invited (new + already), failed, waiting more than a day, invited more than 7 days without becoming a member. No names or addresses.

**Unchanged from the 2026-12-15 draft:** no immediate add at sign-in (no SAML success signal reaches us); coaches are not added; a linked student later removed from the organization is reported, not re-added (rule (c) keeps them out of the add; SkillBit confirms a `POST /members` would add a removed member back, with groups re-added separately, and that "inactive" is set only on SkillBit's side, answer 4); Sentry message when the launch row cannot be written; disclosure purpose text on the launch row widened to cover organization membership; no organization ID column.

## Progress data (affects scores, not the add)

SkillBit says to use `view=progress`: `view=activity` "only covers public challenges and depends on each student's privacy settings", while `view=progress` covers public and our private challenges (answer 5). The current sync reads `view=activity` (`lib/integrations/game-platform/skillbit-client.ts:88`), so it misses private-challenge solves and any student whose privacy settings hide activity. Switching to the progress read is a separate change and is not part of this design. Recommended: make that switch before the paused jobs resume. When it is designed:

- Never store `summary.first_name`, `summary.last_name` or `summary.email`. Parse only the fields used.
- One read returns 689 challenge rows per student; size the per-run batch accordingly.
- `date_solved` is an ISO 8601 UTC timestamp (example `2026-12-18T15:04:05+00:00`), null until solved (answer 6). Solved rows are those with `is_solved` true and a `date_solved`.
- A solve is a whole challenge. A correct answer to one question is a "submission" (answer 7). Solve counts and points come from challenge rows, not submissions.
- Flash CTF results still read with the existing Flash CTF token in its own Vault entry (answer 8). No change.

## Open questions

For SkillBit: none. All five earlier questions are answered above (2026-12-18 21:39 UTC).

To verify ourselves:
1. Answer 3 ("Done"): a fresh test student signs in by SAML once, without clicking Access, then one add. Expected: a direct membership with a `user_id`, not a ghost invite. Needs Scott's go-ahead (a SkillBit write).

For Scott:
2. Keep the "recorded SAML launch" rule (d)? It means no student's address goes to SkillBit before that student has signed in once. Recommended: keep.
3. A student invited for more than 7 days who has not opened Labs: report only (recommended), or prompt them on the dashboard? If answer 3 holds, this case should only arise for students who signed in before the change.

## Prior Art and Sanctioned Primitives

Capabilities audited: organization membership, invite handling, member lookup, progress read, scheduling.
Leveraged components: SkillBit Partner API v1; the existing job queue.

- **SkillBit Partner API v1** (OpenAPI at `https://app.skillbit.com/developers/openapi.json`, fetched 2026-12-18). Sanctioned primitives: `POST /members` with `AddMemberItem.invite_if_missing` ("Ghost-invite an email with no account (default: true for groups, false for orgs)"); `GET /members?org_id&search` ("Org level only: filter by username or email"); `GET /orgs/{org_id}/invites`; `GET /users/{user_id}?view=progress` ("full progress of a user on a domain whitelisted for your organization"). Repository precedent: `lib/integrations/game-platform/skillbit-client.ts`, `http.ts`. Deviation: none.
- **Job queue** (existing `game_platform_sync`): repository precedent `lib/integrations/game-platform/service.ts`, `linking.ts`. Deviation: none.

Custom mechanisms approved:
- none

## Source-of-Truth Impact

- Canonical documents consulted: none re-read for this revision; the 2026-12-15 draft listed them.
- Binding invariants: no student PII beyond the cg- address goes to SkillBit; anon gets nothing; central data access; no PII in logs or job records.
- Conflicts discovered: none.
- Required documentation updates (same PR as the build): `docs/source-of-truth/integrations/game-platform-integration.md`, `integrations/sso-partner-integration.md`, `operations/job-processor.md`, `architecture/authentication-standards.md`, `security-and-compliance/legal/dpa-tracking.md`, `security-and-compliance/ferpa-compliance-audit-2025.md`, and the bucket READMEs.

## Build notes

Files and migration as in the 2026-12-15 draft, with these differences: `addMembers` sends `invite_if_missing: true`; the client gains `listInvites(orgId)`; tests cover each outcome row above, including `ALREADY_INVITED` on HTTP 400 and the pending-invite skip. Merging the migration applies it to production and needs Scott's go-ahead. Resuming the jobs is a separate go-ahead.
