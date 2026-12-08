# Replacing a coach mid-year and designating one assistant coach

Status: revision 4 (2026-12-07). Approved by Scott at revision 3 ("Approve the spec"). Revision 4 records what planning found (§10). Follows PR #218 (disabled-coach guards).

## 1. Intent

Two things a school needs during a season, without weakening the FERPA boundary that each coach sees only their own roster:

1. **Replace a coach.** A coach leaves mid-year. An admin moves the whole roster to a replacement coach, and the old coach's access ends in the same step.
2. **Assistant coach.** A head coach designates one assistant, who works on that roster with the same access while ownership and responsibility stay with the head coach.

Success means: the roster is never without exactly one owning coach, no person keeps access after their role ends, and every assignment, deactivation and transfer has an audit row that cannot be skipped.

## 2. Decisions (Scott, 2026-12-07)

| # | Decision |
|---|---|
| D1 | School authorization of a coach happens through the school and teacher, outside the app. The app only asks a coach to self-confirm a background check and Mandated Reporter certification. An assistant and a replacement both go through the normal coach registration. No separate school-approval step. |
| D2 | The assistant has the same read and write access to the roster as the head coach. Ownership and responsibility stay with the head coach. |
| D3 | Transfer to a coach, and assignment and deactivation of a coach or assistant coach, are all recorded in the audit log. |
| D4 | Only an admin performs a roster transfer. |
| D5 | One role only: an account is a head coach or an assistant to exactly one head coach, never both. No roster switcher for coaches. |
| D6 | At transfer the admin chooses: the current assistant may be the replacement (promotion). Otherwise the assistant link ends and the new head coach designates their own. Superseded 2026-12-08 by E3 in [the assistant-only accounts design](2026-12-07-assistant-only-accounts-design.md#2-decisions). |
| D8 | A roster can be transferred only to a coach with an empty roster. Merging rosters is not in this sprint ("No, not yet"). |
| D9 | Assistants stay in coach messaging and are left out of the coach count. |
| D10 | The release PDFs do not name the coach. They name only the Mayors Cup program and cover only the media release. A replacement or an assistant needs no new releases. |
| D11 | An assistant's registration creates the Monday item with Status `Ast. Coach` and sends the fee-waived confirmation. |
| D12 | Approved additions: the coach-access actions fail when their audit row cannot be written; the plan keeps team image paths working after a transfer. |
| D13 | An assistant is approved by designation: the link becomes active when the assistant finishes registration, with no operator step. If the assistant is later promoted in a transfer, the transfer approves them and sets Monday Status to `Completed`. Superseded 2026-12-08 by E3 in [the assistant-only accounts design](2026-12-07-assistant-only-accounts-design.md#2-decisions). |
| D14 | Scott, 2026-12-07: “A, skip sync.” Assistant team creation, edits and membership changes save locally. The head coach or an admin runs team sync and sends those changes to Game Platform. An assistant who requests sync is directed to the head coach or an admin. |
| D15 | Scott, 2026-12-07: “A, block synced.” An assistant can delete an unsynced team locally. A synced team requires deletion by its head coach or an admin. |
| D16 | Scott, 2026-12-07: “Yes, reserve them.” The authenticated browser role cannot insert the four feature audit actions. The assistant and transfer routines write them through the existing workload roles. |
| D7 | The game platform (MetaCTF, now SkillBit) is rewriting its API. Scott will ask for a coach-reassignment endpoint. Until it exists the transfer moves our side only. |

## 3. FERPA basis

Source: 34 CFR Part 99, 2024 edition (govinfo `CFR-2024-title34-vol1-part99`), read 2026-12-07. This section records what the regulation says and how the design answers it. It is not legal advice.

| Section | Requirement | Design answer |
|---|---|---|
| §99.30(b)(3) | Written consent must "identify the party or class of parties" receiving the records. | The release prefill carries participant name, school and grade, and no coach name (`app/api/zoho/send/route.ts`). D10 (Scott): the release PDFs name only the Mayors Cup program and cover only the media release, so the consent does not depend on who the coach is. |
| §99.31(a)(1)(i) | Disclosure without consent is allowed to school officials the institution "has determined to have legitimate educational interests". | D1: the school makes that determination outside the app; registration with self-confirmation is how it reaches us. Both new people register. |
| §99.31(a)(1)(ii) | "Reasonable methods to ensure that school officials obtain access to only those education records in which they have legitimate educational interests." | Access is technical, not policy: RLS and route checks key on the roster owner. An assistant reaches one roster. Access ends in the same transaction as the role. |
| §99.33(a) | A recipient may use the information "only for the purposes for which the disclosure was made" and may not redisclose it. | The outgoing coach loses the roster and approval at transfer. An ended assistant loses access immediately. What a person already downloaded cannot be recalled; the audit rows show when their access ended. |
| §99.32(a), (d) | A record of each disclosure is required, except (d)(2) to school officials and (d)(3) to parties with written consent. | The regulation does not require these events to be logged. D3 makes it our policy, and CLAUDE.md already requires activity logging. |

## 4. Design

### 4.1 Terms

- **Roster owner:** the head coach whose `profiles.id` is in `competitors.coach_id` and `teams.coach_id`. Unchanged meaning.
- **Assistant:** a `profiles` row with `role = 'coach'` that has an active row in the new `coach_assistants` table. An assistant owns no competitors or teams.
- **Acting roster:** the one roster a signed-in person works on. Head coach: their own. Assistant: their head coach's. Admin: the coach chosen in the existing switcher.

No new value in the `user_role` enum. An assistant is a registered coach plus a link, which is what D1 asks for.

### 4.2 Table `public.coach_assistants`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `head_coach_id` | uuid, FK `profiles(id)` | The roster owner. |
| `assistant_id` | uuid null, FK `profiles(id)` | Null until the invited person has an account. |
| `invited_email` | text | Lower-cased. Used only to match the registration. |
| `status` | text | `invited`, `active`, `ended`. |
| `designated_at`, `activated_at`, `ended_at` | timestamptz | |
| `ended_by` | uuid null | Head coach or admin. |
| `end_reason` | text null | `head_coach`, `admin`, `transfer`, `promoted`, `head_disabled`. |

Constraints, all enforced by the database:

- One open link per head coach: partial unique index on `head_coach_id` where `status in ('invited','active')`.
- One open link per assistant: partial unique index on `assistant_id` where `status in ('invited','active')`, and on `invited_email` likewise.
- A head coach cannot be an assistant and an assistant cannot be a head coach (D5): a trigger on `coach_assistants` refuses a link whose assistant owns a competitor or team or is a head coach with an open link, and refuses a head coach who is an open assistant. The existing `guard_owner_coach_enabled` trigger on `competitors` and `teams` is extended to refuse an owner who is an open assistant.
- Rows are never deleted. An ended link stays as history.

RLS: the head coach and the assistant can read their own link. No client writes; every change goes through the functions in §4.5. Nothing is granted to `anon` or `PUBLIC`.

### 4.3 One predicate in SQL: `public.roster_owner_id()`

`STABLE SECURITY DEFINER`, empty `search_path`, EXECUTE to `authenticated` only. It returns the head coach's ID when `auth.uid()` is an **active** assistant whose own profile is not disabled, and `auth.uid()` otherwise. The assistant's own `is_approved` is not consulted (D13). Student links and game access keep depending on the roster owner's approval, as today.

The 17 `authenticated` policies that key a coach's rows on `auth.uid()` are replaced, same names and commands, with `auth.uid()` swapped for `public.roster_owner_id()`. Verified in the production catalog on 2026-12-07, they sit on these tables:

`competitors` (3), `teams` (3), `team_members` (1), `agreements` (2), `competitor_certificates` (1), `game_platform_stats` (1), `game_platform_teams` (3), `game_platform_profiles` (1, competitor branch only), `game_platform_sync_events` (1, competitor branch only), `survey_results` (1, the competitor policy).

Left on `auth.uid()` because they are about the person, not the roster: `profiles` policies, `alert_log_select_self`, the coach's own survey results, the coach's own game platform profile.

Three definer functions compare `coach_id` with `auth.uid()` and get the same swap: `readable_game_activity_synced_user_ids`, `recompute_owned_competitor_status`, `regenerate_competitor_profile_link`. `run_season_archive` is admin-run and is not changed.

### 4.4 One helper in TypeScript: `lib/coaches/acting-roster.ts`

Twenty-four routes resolve the acting coach inline today, each with its own copy of "admin reads the `admin_coach_id` cookie, coach uses `user.id`". The workload roles (`coach_app`, `coach_admin`) are not row-scoped by user, so these route checks are the real boundary for most writes.

```ts
resolveActingRoster(supabase, user, cookieStore): Promise<
  | { ok: true; ownerId: string; actor: 'coach' | 'assistant' | 'admin' }
  | { ok: false; reason: 'admin_needs_context' | 'not_a_coach' }
>
```

- Admin: the cookie value, as today.
- Coach with an active assistant link: the head coach's ID, `actor: 'assistant'`.
- Any other coach: `user.id`.
- It fails closed: a lookup error resolves to the caller's own ID, never to someone else's roster.

All 24 routes switch to it. The pattern lint (`scripts/lint-patterns.ts`) gains a rule that a route reading `admin_coach_id` must import this module, so a new route cannot reintroduce the inline copy.

Rows the assistant creates carry `coach_id = ownerId` (D2: ownership stays with the head coach). `activity_logs.user_id` stays the person who acted, so the log shows the assistant, and metadata carries `roster_owner_id`.

### 4.5 Actions

Each action is one Postgres function so the change and its audit row commit together or not at all (D3). They are `SECURITY INVOKER`, run under the existing workload roles with the grants those roles already have plus grants on the new table, and are executable only by the role named.

| Action | Who | Function | Effect |
|---|---|---|---|
| Designate assistant | Head coach | `designate_assistant(p_email)` (`coach_app`) | Creates an `invited` link. Refused if the coach has an open link, is an assistant, or the email belongs to a head coach with a roster. If an enabled, roster-free coach account that finished registration already has that verified email, the link is created `active`. |
| Activate | System | `activate_assistant_link(p_profile_id)` | Called by `POST /api/coaches/register` when a registration whose verified email matches an open `invited` link is finalized. Sets `assistant_id` and `active` (D13). |
| End assistant | Head coach or admin | `end_assistant(p_link_id, p_reason)` | Sets `ended`. Access stops at commit because `roster_owner_id()` no longer resolves. The former assistant remains a registered coach with an empty roster. |
| Transfer roster | Admin | `admin_transfer_roster(p_from, p_to)` (`coach_admin`) | See §4.6. |

**Registration of an invited assistant (D11).** The finish route recognizes the registrant by the verified email matching an open `invited` link. For that registrant it writes Monday Status `Ast. Coach` and Form State `Submitted` instead of the fee-path values, sends the fee-waived confirmation and no fee email, then activates the link. An existing coach account designated directly gets Status `Ast. Coach` written at designation. A Monday failure leaves registration pending for retry, as it does today.

The invitation email to the assistant contains the registration link and the head coach's name and school. It contains no student information.

### 4.6 Transfer

Preconditions, checked inside the function under row locks on both profiles:

- Caller is an admin.
- `p_to` is an enabled coach who finished registration, and is either approved or `p_from`'s active assistant.
- `p_to` owns no competitors or teams (D8), and is not an assistant to a different coach.
- `p_from` and `p_to` differ.

In one transaction:

1. `competitors.coach_id` and `teams.coach_id` move from `p_from` to `p_to`. The owner trigger from PR #218 locks `p_to`'s profile, so a concurrent Disable cannot interleave.
2. If `p_to` is `p_from`'s active assistant, that link ends with `promoted`. Otherwise any open link of `p_from` ends with `transfer`.
3. If `p_to` was the assistant, `p_to.is_approved` becomes true (D13).
4. `p_from.is_approved` becomes false. `p_from` is not disabled by the transfer; with the roster now empty, the admin can use **Disable** from PR #218 as a separate, audited step.
5. One `activity_logs` row is written (§4.7).

After the transaction commits, a promotion also sets the promoted coach's Monday Status to `Completed`. That is an external call and cannot be part of the transaction: a failure is logged without PII, the transfer stands, and the admin screen shows that the Monday update is still owed and offers a retry. Setting `Completed` fires the existing welcome webhook, which finds the coach already approved and sends the welcome email once.

What does not move, and why:

- `syned_coach_user_id`, `teams.coach_game_platform_id` and every game platform link: D7. They move when SkillBit provides the endpoint. The spec's dependency is named in §7.
- The old coach's conversations, per-user message state, `alert_log` rows and own survey results: they belong to the person.
- `student_archive` rows and past `competitor_announcement_campaigns.audience_coach_id`: history.
- Signed agreements: they hang off the competitor, so they follow the roster with no change.

One storage item needs handling: team image paths embed the owner (`_team_uploads/<coach_id>/<team_id>/` and `_team_published/<coach_id>/<team_id>` in `app/api/teams/[id]/upload-image/route.ts`). Resolved while planning (§10): `teams.image_url` stores the full path, and both the storage policy function and the pointer guard compare the path's coach segment with the owner. The plan authorizes team images by the team's current owner instead, so stored paths stay valid and no object is moved.

Profile links and activation links issued by the old coach keep their expiry; they are keyed to the competitor, and the approval check reads the competitor's current coach.

### 4.7 Audit rows

All in `activity_logs`, written inside the function that makes the change. Metadata holds IDs and counts only, never names or emails.

| `action` | `user_id` | `entity_id` | Metadata |
|---|---|---|---|
| `coach_assistant_designated` | head coach | link | `head_coach_id` |
| `coach_assistant_activated` | assistant | link | `head_coach_id`, `assistant_id` |
| `coach_assistant_ended` | who ended it | link | `head_coach_id`, `assistant_id`, `end_reason` |
| `admin_roster_transferred` | admin | `p_from` | `from_coach_id`, `to_coach_id`, `competitors_moved`, `teams_moved`, `assistant_outcome` |
| `admin_coach_revoke` / `admin_coach_disable` | admin | coach | existing rows from the coach-access route |

The existing coach-access route writes its audit row after the change and only warns if the write fails. Bringing Revoke, Restore, Disable and Enable under the same "cannot succeed without its row" rule is the smallest change that makes D3 true for "deactivation of a coach": the audit insert moves ahead of the success response and a failed insert returns an error. This is called out as a behavior change in §8.

### 4.8 Screens

- **Head coach, Settings:** an "Assistant coach" card. Enter an email to designate; shows `Invited` or `Active` with the assistant's name; **Remove assistant** with a confirm.
- **Assistant:** the normal dashboard on the head coach's roster, with a fixed line "Assisting <head coach name>, <school>". No assistant card, no designation.
- **Admin, Assist Coach:** per coach, shows the assistant link and its state; **End assistant**; **Transfer roster** with a picker of eligible recipients (the coach's active assistant listed first), a summary of how many students and teams will move, and a typed confirm.
- The admin coach switcher (from PR #218) also hides assistants, since they have no roster of their own.
- Coach counts (admin analytics, shared report) leave out a coach with an open assistant link (D9). Coach messaging, announcements and digests include them.

Copy is written in the plan and follows the plain-language rules used for PR #216.

## 5. States and failure paths

Assistant link:

| From | Event | To |
|---|---|---|
| none | head coach designates, email has no eligible account | `invited` |
| none | head coach designates, email matches an enabled, registered, roster-free coach | `active` |
| `invited` | invited person finishes registration | `active` |
| `invited` or `active` | head coach or admin ends it | `ended` |
| `active` | head coach's roster is transferred to someone else | `ended` (`transfer`) |
| `active` | assistant is chosen as the replacement | `ended` (`promoted`), assistant becomes roster owner |
| `active` | assistant is disabled | `ended` (`admin`); Disable from PR #218 already requires an empty roster, which an assistant always has |
| `active` or `invited` | head coach is disabled | `ended` (`head_disabled`); Disable already requires an empty roster |

Refusals, each with a plain message and no change:

- Designating a second assistant; designating yourself; designating a head coach who owns students or teams; an assistant trying to designate.
- Creating or reassigning a competitor or team to an assistant as owner (database trigger).
- Transfer to a disabled or roster-owning coach, to an unapproved coach who is not the outgoing coach's assistant, or to another coach's assistant.
- Two admins transferring the same roster at once: the second finds zero rows under the lock and is refused.

Partial failure: every action is one transaction, so there is no half-applied state on our side. The game platform is not called by the transfer (D7), so there is no external step to roll back.

Sessions: an ended assistant or replaced coach may still hold a valid session. Their next request resolves to their own, empty roster. Nothing is cached per session.

## 6. Testing

- SQL assertion file replayed on a disposable database: constraints, both guard triggers, `roster_owner_id()` for head coach, active assistant, ended assistant, unapproved assistant and admin; the 17 roster policies exercised as an assistant and as an unrelated coach; transfer with and without promotion; the two-session transfer race.
- Unit tests for `resolveActingRoster` (all actors, fail-closed) and for each of the 24 routes' ownership branch.
- Negative tests: an ended assistant gets no rows; an unrelated coach gets no rows; `anon` cannot execute any new function; no new routine is executable by `PUBLIC`.
- Audit tests: each action writes exactly one row; a forced audit failure leaves the change unapplied.
- `pnpm db:roles:check`, `lint:patterns --check`, `lint:disabled-coaches`, `vercel build`.
- After merge: a signed-in production pass with synthetic accounts (designate, register the assistant, edit a student as the assistant, end the link, transfer, promote), Scott driving the sign-ins.

## 7. Dependencies and limits

- **SkillBit coach-reassignment endpoint (D7).** Requested by Scott. Until it exists, a transferred roster keeps the old coach's game platform linkage. The current client (`lib/integrations/game-platform/client.ts`) has no call that changes a team's or a student's coach. **Unverified:** what the new coach sees in SkillBit for a transferred team, and whether team sync for a transferred team still succeeds with the old `syned_coach_user_id`. The plan must test team sync after a transfer and, if it fails, hold sync for transferred teams rather than send a mismatched coach.
- Monday: the transfer does not edit either coach's Monday item.
- An assistant's game platform access to the head coach's teams is out of scope until the SkillBit API is known.

## 8. Changes to existing behavior

- Seventeen `authenticated` RLS policies and three definer functions key on `roster_owner_id()` instead of `auth.uid()`. For anyone who is not an active assistant the result is identical.
- Twenty-four routes resolve the acting coach through one helper.
- The coach-access route fails the request if its audit row cannot be written (§4.7).
- The admin coach switcher hides assistants.
- The owner guard from PR #218 also refuses an assistant as owner.
- `team_image_security.can_access_object` and `guard_team_image_pointer` authorize by the team's current owner (§10).
- Game platform team sync is held for a transferred team until the SkillBit endpoint exists (§10).
- Merging applies two migrations to production.

## 9. Questions for Scott

All answered on 2026-12-07 and recorded as D8–D13. None open.

One point the answers do not cover, noted so it is not assumed: a promoted assistant registered on the fee-waived path, and this design does not charge or record a fee at promotion.

## 10. Revision 4: found while planning (2026-12-07)

- **Workload tokens carry no user.** `lib/supabase/scoped-token.ts` signs `claims: {}`, so `auth.uid()` is null under `coach_app` and `coach_admin`. The action functions in §4.5 therefore take the actor's profile ID as a parameter, and the route verifies the caller first. Precedent: `regenerate_competitor_profile_link(uuid, uuid)`, `caller_may_act_as`.
- **Team images.** `team_image_security.can_access_object` and `team_image_security.guard_team_image_pointer` (migration `20261201202100`) tie an image path to the owning coach's ID. Unchanged, the guard would refuse the transfer of any team with an image, and the new coach and any assistant could not read it. Both functions change to authorize by the team's current roster owner.
- **Dashboard pages.** Seven dashboard files filter by the signed-in user's ID as `coach_id` in the browser. They need the acting roster too, through a small read-only endpoint and hook.
- **Coach-access audit rule.** The audit row and the profile write can only be atomic inside one function, so §4.7's rule is implemented as an invoker function `admin_set_coach_access`, not as reordered route code.
- **Game platform sync after a transfer.** §7 said to test sync after a transfer and hold it if it fails. There is no way to test against the live platform from the build, so the plan holds sync for a transferred team until the SkillBit endpoint exists.
- **Existing grants suffice for the transfer.** `coach_admin` already holds UPDATE on `competitors.coach_id`, `teams.coach_id` and `profiles.is_approved`, and INSERT on `activity_logs` (production catalog, 2026-12-07).

## Prior Art and Sanctioned Primitives

Capabilities audited: delegated row access in RLS, a single acting-roster rule in application code, an atomic multi-table change with its audit row, a one-per-owner constraint, role exclusivity, invitation through existing registration, and a regression gate.
Leveraged components: Supabase Postgres (RLS, functions, triggers, partial unique indexes), PostgREST through `@supabase/supabase-js`, the repository's registration flow, workload roles and pattern lint.

- **Delegated access in RLS.** Official docs: https://supabase.com/docs/guides/database/postgres/row-level-security (helper functions in policies; wrap in `SECURITY DEFINER` when the policy must read a table the caller cannot). Sanctioned primitive: a `STABLE SECURITY DEFINER` function with an empty `search_path` called from the policy. Repository precedent: `is_admin`, `is_admin_user`, `coach_is_disabled`, `caller_may_act_as`. Deviation: none.
- **Atomic change with its audit row.** Official docs: https://supabase.com/docs/guides/database/functions and https://docs.postgrest.org/en/stable/references/api/functions.html (a function call runs in one transaction; the REST API has no multi-statement transaction). Sanctioned primitive: one function per action, called with `.rpc()`. Repository precedent: `run_season_archive`, `regenerate_competitor_profile_link`. Deviation from the 2026-12-02 rule "central data access uses grants and policies, not per-route definer routines": these functions are `SECURITY INVOKER` and rely on the workload roles' own grants, so they add no privilege; they exist only because the transaction and the audit row must commit together.
- **One open link per coach.** Official docs: https://www.postgresql.org/docs/current/indexes-partial.html. Sanctioned primitive: a partial unique index. Deviation: none.
- **Role exclusivity across tables.** Official docs: https://www.postgresql.org/docs/current/sql-createtrigger.html. Sanctioned primitive: `BEFORE INSERT OR UPDATE` triggers that raise. Repository precedent: `guard_owner_coach_enabled`, `guard_disable_requires_empty_roster` (PR #218). Reused and extended.
- **Onboarding the assistant and the replacement.** Repository precedent: `/auth/register`, `POST /api/coaches/register`, the Monday welcome webhook approval. Reused unchanged apart from the activation hook. No second invitation or account system.
- **Admin acting for a coach.** Repository precedent: the `admin_coach_id` cookie and `app/api/admin/context/route.ts`. Kept. The parked design `docs/features/historical-assistant-coach-delegation.md` proposed a second cookie and switcher for assistants; D5 removes the need, because an assistant has exactly one roster and it is read from the database.
- **Audit log.** Repository precedent: `activity_logs` and the `admin_coach_*` actions. Reused; no new log table.
- **Regression gate.** Repository precedent: `scripts/lint-patterns.ts` in CI. Reused with one added rule.

Custom mechanisms approved:
- `public.coach_assistants`: there is no existing table that relates two profiles. Lifecycle cost: one table, three indexes, two policies.
- `public.roster_owner_id()`: one predicate replacing `auth.uid()` in roster policies. Lifecycle cost: every new roster policy must use it; the assertion file lists the policies so a drift is caught.
- `lib/coaches/acting-roster.ts`: replaces 24 inline copies of the same rule.
- Four action functions (§4.5).

## Source-of-Truth Impact

- Canonical documents consulted:
  - `docs/source-of-truth/architecture/authentication-standards.md` ("Coach registration and password reset", "Coach approval and disable", "Student account activation and recovery");
  - `docs/source-of-truth/security-and-compliance/ferpa-compliance-audit-2025.md`;
  - `docs/source-of-truth/integrations/game-platform-integration.md`;
  - `docs/source-of-truth/integrations/zoho-sign-integration.md`;
  - `docs/source-of-truth/features/coach-email-notification-spec.md`;
  - `docs/source-of-truth/operations/db-migration-runbook.md`;
  - `docs/superpowers/specs/2026-12-07-disabled-coach-bulk-filter-design.md`;
  - `docs/features/historical-assistant-coach-delegation.md` (parked, not canonical).
- Binding invariants:
  - A coach sees only their own roster; an assistant sees exactly one roster, their head coach's.
  - A disabled coach owns no competitors or teams (PR #218). An assistant owns none either.
  - `is_approved`, `disabled_at` and the registration flags stay server-owned.
  - Anon never gets internal data; no routine is executable by `PUBLIC`.
  - No PII in logs or audit metadata.
  - Login errors stay generic; nothing here changes a sign-in response.
  - Migrations reach production only by merge.
- Conflicts discovered:
  - The 2026-12-02 rule against per-route definer routines: resolved by using invoker functions (see Prior Art).
  - `ferpa-compliance-audit-2025.md` states §99.32 requires a record of all access. §99.32(d) exempts school officials and consented parties. The audit document should be corrected when it is next touched; this spec does not rely on the stricter reading.
- Required documentation updates (same PR as the code):
  - `authentication-standards.md`: new section "Assistant coach and roster transfer"; update "Coach approval and disable" for the audit-row rule.
  - `coaches-dashboard-architecture.md`: the acting-roster rule and the helper.
  - `api-route-inventory.md`: new routes and the 24 changed routes.
  - `game-platform-integration.md`: the SkillBit reassignment dependency.
  - `monday-integration.md`: Status `Ast. Coach` for an invited assistant and `Completed` at promotion.
  - `coach-email-notification-spec.md`: the assistant invitation email and the fee-waived confirmation for assistants.
  - `security-and-compliance/README.md` and the FERPA audit's status section: assistant access and transfer.
  - `CLAUDE.md`: one pointer line under Authentication & Authorization.
  - Move `docs/features/historical-assistant-coach-delegation.md` to superseded with a pointer to this spec.
