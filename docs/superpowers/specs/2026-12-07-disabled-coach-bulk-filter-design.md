# Disabled coaches are skipped by every bulk path

**Date:** 2026-12-07 · **Status:** Approved by Scott 2026-12-07 ("Approve the spec"). Revision 4 the same day adds what planning found; see §9 · **Path:** architectural · **Follows:** PR #216 (`2026-12-06-coach-approval-gate-and-student-links-design.md` §3.5)

## 1. Intent

Scott, 2026-12-07: "We need to make sure that all message functions and other items that bulk touch a coach needs to filter out the disabled coaches." And: "This impacts almost every part of the system so it needs to be considered carefully."

PR #216 made Disable stop a coach signing in and stop their students' access. It changed nothing about what the system sends to, or does on behalf of, that coach. Success means: once a coach is disabled, nothing messages them, emails them, lists them in a selector, counts them, or runs work for them, and a new bulk path cannot be added without making that choice.

## 2. Decisions (Scott, 2026-12-07)

| # | Decision | Scott's words |
|---|---|---|
| D1 | Coach counts exclude disabled coaches. | "Excludes" |
| D2 | An admin cannot select a disabled coach. To work with one, the admin enables them; approval stays revoked. | "An admin cannot see a disabled coach in the selector. If they need to do anything with the coach they can enable them and keep their approval revoked." |
| D3 | A coach cannot be disabled while they still have live students or activity. | "We should probably not allow a coach to be disabled until all their students and activity have been archived." |
| D4 | Disabled coaches are hidden in the coach switcher. | "Hide them in the coach switcher." |
| D5 | Past announcement memberships: investigate the impact. | "I don't think that will impact anything but it should be looked into." Finding in §4.5: no impact; the rows stay. |

D3 was worded "probably". §3.2 turns it into a concrete rule, which Scott confirmed on 2026-12-07 (§8).

## 3. Design

### 3.1 The rule

A **disabled coach** is a `profiles` row with `disabled_at IS NOT NULL`. The constraint `profiles_disabled_not_approved` already guarantees such a coach is unapproved.

1. **A disabled coach owns no live records** (D3). This is an invariant the database enforces, so no path that walks students, teams or agreements needs a filter.
2. **A disabled coach is never selected as a target**: not as a recipient, a conversation member, a selectable coach, a counted coach, or the subject of an external call.

The rule keys on `disabled_at`, not `is_approved`. A revoked but enabled coach still signs in, appears in selectors and receives messages. Their students stay blocked by the existing approval gate.

### 3.2 The invariant: no live records (D3)

"Live records" means rows in `public.competitors` or `public.teams` with that `coach_id`. Agreements, team members, game statistics and student activations all hang off those two tables, and the season archive (`run_season_archive`) removes them together. The coach's own history (messages, survey answers, their Game Platform profile, activity log) is not student data and stays.

Enforced at three points:

| Point | Behavior |
|---|---|
| `POST /api/admin/coach-access`, action `disable` | Before the Auth ban, count the coach's competitors and teams. If either is non-zero, answer 409 "Archive this coach's students and teams before disabling. Revoke approval to block access now." Nothing changes. |
| Trigger on `profiles`, before update of `disabled_at` | Raises when `disabled_at` goes from NULL to a value and the coach owns a competitor or team. Backstop for a race or a caller other than the route. |
| Trigger on `competitors` and `teams`, before insert or update of `coach_id` | Raises when the new `coach_id` is a disabled coach. Keeps the invariant true after Disable. |

If the profile trigger refuses after the Auth ban succeeded (a student was added between the route's count and its write), the route lifts the ban again and answers the same 409.

Verified 2026-12-07 in production: 46 coaches, 2 disabled, and both disabled coaches own 0 competitors, 0 teams and 0 agreements. The invariant already holds, so the migration needs no data repair. Its assertion re-checks this before adding the triggers and aborts if it is false.

Consequence: there is no per-coach archive, only the season archive. A coach who retires mid-season with students is **revoked**, which already blocks every student surface, and is disabled after the season archive runs.

### 3.3 One predicate in SQL

```sql
CREATE FUNCTION public.coach_is_disabled(p_profile_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.profiles p
                     WHERE p.id = p_profile_id AND p.disabled_at IS NOT NULL) $$;
```

- It returns one boolean and no profile data. No role is granted EXECUTE (revision 4). Its only callers are the definer RPCs in §4.1, which run as their owner. No API caller can invoke it, so the grants manifest and the catalog pin's grants do not change.
- The ownership triggers in §3.2 do not call it. They read the coach's row `FOR SHARE`, so a concurrent Disable and a concurrent student insert cannot both succeed.

### 3.4 One helper in TypeScript

New module `lib/coaches/disabled.ts`:

| Export | Use |
|---|---|
| `excludeDisabledCoaches(query)` | Appends `.is('disabled_at', null)` to a `profiles` query. |
| `isCoachDisabled(supabase, coachId): Promise<boolean>` | For paths given one explicit coach ID. Fails closed: an unreadable row counts as disabled. |

Revision 1 also had owner-side helpers (`getDisabledCoachIds`, `excludeDisabledCoachOwners`). The invariant in §3.2 makes them unnecessary, so they are dropped.

### 3.5 Explicit single-coach requests

Paths that accept a coach ID (job payloads, the mailer's coach filter, certificate send `ids`, the admin context) treat a disabled coach as not found. A job succeeds with `skipped: coach_disabled`; it does not fail or retry.

### 3.6 Where a disabled coach is still shown

Only Assist Coach, because that is where an admin enables them. Its list already reads `disabled_at` and shows the state. Historic records keep the coach's name where it is already stored: sent messages, conversation member lists, read receipts and the activity log.

### 3.7 A gate so the next path cannot forget

The `lint-patterns` CI workflow already fails pull requests on findings (B7). Add a second script to it, `pnpm lint:disabled-coaches`: any source file that filters `profiles` to `role = 'coach'` must import from `lib/coaches/disabled`, or carry a `// disabled-coaches: included — <reason>` comment. Assist Coach gets that comment. It is a separate script (revision 4) because `lint-patterns.ts` generates the route inventory and scans routes only. SQL has no equivalent lint, so the migration assertion file (§7) checks each function in §4 by behavior.

## 4. Inventory and changes

"Catalog" means the definition was read from production `pg_proc` on 2026-12-07.

### 4.1 Messages and email to a coach

| # | Path | Today | Change |
|---|---|---|---|
| 1 | `create_announcement_and_broadcast(p_title, p_body)` and `(p_body)` (catalog) | Adds every `role = 'coach'` profile as a member | Coach insert adds `AND p.disabled_at IS NULL` |
| 2 | `list_users_minimal()` (catalog) → `/api/messaging/users` recipient picker, `/api/users/directory` | Lists every coach and admin | Adds `AND p.disabled_at IS NULL` |
| 3 | `fetch_unread_alert_candidates(…)` (catalog) → `/api/internal/notifications/unread`, job `coach_alert_digest` (weekly) | Emails every profile with unread messages | `recipients` CTE adds `AND p.disabled_at IS NULL` |
| 4 | `create_dm_conversation`, `create_or_get_dm`, `create_group_conversation` (catalog) | Accept any user ID | Raise when any other member is disabled. The routes already answer a generic 400. `create_or_get_dm` has no caller in the app; it is changed because it is callable |
| 5 | `POST /api/admin/certificates/send`, audience `coach` (survey and certificate email, plus a DM per coach) | Every coach, or the given `ids` | `excludeDisabledCoaches`; given IDs that are disabled are counted as skipped |

Not changed: `admin_alert_queue` and job `admin_alert_dispatch` address admins only (`messages/route.ts:158-162` filters `role = 'admin'`). `post_private_reply` writes into a conversation the sender already belongs to and sends nothing.

### 4.2 Selectors (D2, D4)

| # | Path | Today | Change |
|---|---|---|---|
| 6 | `list_coaches_minimal()` (catalog) → `/api/users/coaches` → admin coach switcher, dashboard coach names, mailer coach filter | Every coach | Adds `AND p.disabled_at IS NULL` |
| 7 | `POST /api/admin/context` (sets the acting-coach cookie) | Accepts any coach, admin or gm profile | Answers 404 for a disabled coach |
| 8 | `GET /api/admin/context` | Returns the cookie's coach | If that coach is now disabled, clears the cookie and returns no coach |
| 9 | Coach list in `/api/admin/analytics` (`route.ts:24-28`) | Every coach | `excludeDisabledCoaches` |
| 10 | `PATCH /api/admin/school-geo/[id]` | Any coach | 404 for a disabled coach |

| 10a | Server pages that list coaches directly: `admin-tools/mailer/page.tsx:33` (mailer coach filter), `admin-tools/game-platform-roster/page.tsx:80`, `admin-tools/school-geo/page.tsx:32`, `admin-tools/analytics/page.tsx:200` | Every coach | `excludeDisabledCoaches` |
| 10b | `components/dashboard/admin/create-job-dialog.tsx:91` (coach picker for manual jobs) | Every coach | `.is('disabled_at', null)` through the helper |
| 10c | `app/coach-survey/[id]/page.tsx:62` (public survey page reached by an emailed coach ID) | Any coach | A disabled coach gets the existing "Coach Survey Link Not Found" page |

### 4.3 Counts (D1)

| # | Path | Today | Change |
|---|---|---|---|
| 11 | Coach total in `/api/admin/analytics` (`route.ts:42`) | Every coach | `excludeDisabledCoaches` |
| 12 | Coach total and coach list in the donor share report (`lib/analytics/shared-report.ts:229,233`) | Every coach | `excludeDisabledCoaches` |

| 12a | Operations Analytics page: school map and coach total (`admin-tools/analytics/page.tsx:214,249`) | Every coach | `excludeDisabledCoaches` |

Student and team totals need no change: a disabled coach has none (§3.2).

### 4.4 External calls for a coach

| # | Path | Today | Change |
|---|---|---|---|
| 13 | Job `game_platform_onboard_coaches` backfill | Every coach | `excludeDisabledCoaches`; explicit IDs per §3.5 |
| 14 | `onboardCoachToGamePlatform` (`service.ts:271`) | Any coach | Refuse a disabled coach (covers every caller) |

### 4.5 Covered by the invariant, no code change

These walk competitors, teams or agreements. A disabled coach has none, and the triggers in §3.2 keep it so.

- Student and parent email: `resolveRecipients` (mailer and job `competitor_announcement_dispatch`), job `release_parent_email_verification`, certificate send with audience `competitor`.
- Game Platform: `syncAllCompetitorGameStats` and `fetchCompetitorBatch`, `sweepPendingTotalsRefresh`, `refreshGamePlatformProfiles`, `syncAllTeamsWithGamePlatform`, jobs `game_platform_onboard_competitors` and `game_platform_flash_ctf_sync`.
- Job `team_image_bulk_generate`.
- Releases, reports and exports that list students by coach.

**Past announcement memberships (D5).** The two disabled coaches hold 36 and 13 `conversation_members` rows (31 and 9 in announcements). Every reader of those rows was checked:

| Reader | Effect of keeping the rows |
|---|---|
| Unread digest (`fetch_unread_alert_candidates`) | None after row 3 |
| Member list (`list_members_with_profile`) | The coach still appears as a member of past conversations. Historic and accurate |
| Read status (`/api/messaging/read-status`, `get_message_read_status`) | Lists who has read a message. A disabled coach never reads, so they never appear. No "unread by" list exists |
| Admin alerts | Admins only; unaffected |
| A new message in an existing DM or group with the coach | Stored; no email (row 3); the sender is not told. If the coach is re-enabled they find it unread |

Finding: no functional impact. The rows stay, so re-enabling a coach restores their history.

## 5. States and failure paths

| Event | Result |
|---|---|
| Admin disables a coach who has students or teams | 409, nothing changes; the message points to Revoke |
| Student is added between the route's count and its write | Profile trigger raises; route lifts the Auth ban; 409 |
| Lifting that ban also fails | Coach is banned in Auth but `disabled_at` is unset: they cannot sign in, are not filtered, and show as enabled. The route answers 500 "Could not update coach sign-in"; the admin repeats Disable (now refused cleanly) or uses Enable. Logged without PII |
| Anything inserts a competitor or team for a disabled coach | Trigger raises `42501`; the calling route answers its existing generic error |
| Broadcast sent while a coach is disabled | Not added as a member; if re-enabled later they do not see that announcement |
| Coach disabled with unread messages | No digest email. After re-enable the next weekly digest includes them |
| Coach re-enabled | Every path includes them at its next run; nothing to replay |
| Job names one disabled coach | Succeeds with `skipped: coach_disabled` |
| DM or group names a disabled user | RPC raises; generic 400; no conversation created |
| Admin has a coach selected, then that coach is disabled | Next context read clears the cookie |
| Disable succeeds in Auth but the profile write fails for another reason | Unchanged from PR #216: repeat the action |

Legal transitions: enabled → disabled only with zero competitors and zero teams. All others are unchanged from the 2026-12-06 spec §4.

## 6. Deviation from the approved 2026-12-06 spec

§3.5 of that spec lets an admin disable any coach at any time, and describes Disable as the way to cut off a retired coach's students ("Students get 401"). D3 changes that: Disable is refused while students or teams exist, and Revoke is the way to cut off students. The Assist Coach copy and `authentication-standards.md` change to match.

## 7. Testing

- **Migration assertions** (`supabase/migrations/__tests__/…assert.sql`, run on a local replay per the runbook), with one enabled coach, one disabled coach and one admin:
  - a broadcast adds exactly the enabled coach and the admin;
  - `list_users_minimal` and `list_coaches_minimal` omit the disabled coach;
  - `fetch_unread_alert_candidates` omits them with unread present;
  - each DM and group RPC raises for a disabled member and succeeds for an enabled one;
  - setting `disabled_at` on a coach with a competitor, and separately with a team, raises;
  - inserting a competitor or a team for a disabled coach, and moving one to them, raises;
  - `coach_is_disabled` is not executable by `anon`.
- **Coach access route tests**: Disable is refused with students, refused with teams, allowed with neither; no Auth call is made on refusal; the trigger-refusal path lifts the ban.
- **Unit tests** for `lib/coaches/disabled.ts`, including fail-closed.
- **Per-path tests** for rows 5 and 7–14.
- **Lint rule** test: a fixture with an unfiltered coach query fails; with the helper import or the comment it passes.
- **Production check after merge**, with the synthetic coach `scott+p2p4` (3 students): Disable is refused; Revoke works. Then with a synthetic coach who has no students: disable, send a broadcast, confirm no membership row, no digest candidate and no switcher entry; enable.

## 8. Question answered by Scott (2026-12-07)

1. **D3 as written in §3.2.** "Students and activity archived" is defined as zero competitors and zero teams, and the consequence is that a coach with students can only be revoked until the season archive runs. Is that the rule you want? The alternative is a per-coach archive action, which is a separate feature and not in this spec.
ANS: "Yes, that rule"

## 9. Revision 4: found while planning (2026-12-07)

All fall under decisions already made; none adds a decision.

- Rows 10a, 10b, 10c and 12a: seven more places list or count coaches by querying `profiles` directly. D1, D2 and D4 cover them.
- §3.3: the predicate is granted to no role. This is narrower than revision 3 and removes the "a signed-in user can ask" exposure.
- §3.2: the ownership triggers lock the coach's row, closing the race between Disable and a new student.
- §3.7: the regression gate is its own script in the same CI workflow.

## Prior Art and Sanctioned Primitives

Capabilities audited: a single definition of "disabled coach" in SQL, the same in application code, recipient filtering in definer RPCs, an ownership invariant, a precondition on Disable, a CI gate against regressions, and skip reporting in jobs.
Leveraged components: Supabase Postgres (functions, triggers, grants), Supabase Auth Admin, PostgREST through `@supabase/supabase-js`, the repository's job runner and pattern lint.

- **Postgres function privileges.** Official docs: https://www.postgresql.org/docs/current/sql-createfunction.html and https://supabase.com/docs/guides/database/functions. Sanctioned primitive: a `STABLE SECURITY DEFINER` function with an empty `search_path`, `REVOKE … FROM PUBLIC`, then `GRANT EXECUTE`. Repository precedent: `caller_may_act_as`, `is_admin`, and the B3x rule that no routine is executable by `PUBLIC`. Deviation: none.
- **Row triggers for an invariant across tables.** Official docs: https://www.postgresql.org/docs/current/sql-createtrigger.html. Sanctioned primitive: `BEFORE INSERT OR UPDATE OF <column>` triggers that `RAISE EXCEPTION`. A `CHECK` constraint cannot reference another table. Repository precedent: `guard_profile_privileged_columns`, `guard_competitor_server_owned_writes`, `guard_team_image_pointer`. Deviation: none.
- **Replacing the RPCs.** Sanctioned primitive: `CREATE OR REPLACE FUNCTION` with unchanged signatures, which keeps existing grants. Repository precedent: `20261207000000_coach_approval_gate.sql`. Deviation: none.
- **Lifting a ban.** Official source: Supabase Auth `AdminUserAttributes.ban_duration` (`'none'` lifts the ban), through `lib/supabase/auth-admin.ts`. Repository precedent: the Enable action in `app/api/admin/coach-access/route.ts`. Deviation: none.
- **PostgREST filter.** Official docs: https://supabase.com/docs/reference/javascript/is. Sanctioned primitive: `.is('disabled_at', null)`. Repository precedent: `app/api/monday/webhook/route.ts:84`. Deviation: none.
- **Central data access.** Repository precedent: the workload client from `getServiceRoleSupabaseClient()` and the `central_*` grants; `coach_app` and `coach_admin` already read `profiles.disabled_at`. No new table grant and no per-route definer RPC.
- **Regression gate.** Repository precedent: `scripts/lint-patterns.ts`, enforced in CI since PR #182. Reused with one added rule.
- **Job skip reporting.** Repository precedent: the `skipped` counters in `gamePlatformOnboardCompetitors.ts`. Reused.

Custom mechanisms approved:
- `public.coach_is_disabled(uuid)`: a one-line predicate. RLS cannot supply it, because its callers include coaches who may not read other coaches' rows. Lifecycle cost: one function in the catalog.
- Three guard triggers (one function for `profiles`, one shared by `competitors` and `teams`). They replace twelve application filters with a rule the database keeps. Lifecycle cost: a refused write surfaces as a generic error in the calling route.
- `lib/coaches/disabled.ts`: two small exports, so the rule has one spelling and the lint has something to look for.

## Source-of-Truth Impact

- Canonical documents consulted:
  - `docs/source-of-truth/architecture/authentication-standards.md` ("Coach approval and disable");
  - `docs/source-of-truth/architecture/messaging-architecture.md` (announcements, sender binding);
  - `docs/source-of-truth/operations/db-migration-runbook.md`;
  - `docs/superpowers/specs/2026-12-06-coach-approval-gate-and-student-links-design.md`;
  - `docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md`;
  - `docs/superpowers/specs/2026-11-30-student-data-archive-design.md`.
- Binding invariants:
  - `disabled_at` stays server-owned; a disabled coach is never approved.
  - Anon never gets internal data; no routine is executable by `PUBLIC`.
  - Central data access uses grants and policies, not per-route definer routines.
  - Login errors stay generic; nothing here changes a sign-in response.
  - No PII in logs; skip reports and refusals carry counts and IDs only.
  - `list_conversations_enriched` and `list_conversations_summary` stay in sync (neither is changed).
  - Merging the migration applies it to production; it is replayed locally first.
- Conflicts discovered: the 2026-12-06 spec §3.5 allows Disable at any time. Resolved by D3; see §6.
- Required documentation updates:
  - `authentication-standards.md`, "Coach approval and disable": the rule in §3.1, the Disable precondition, the ownership triggers, the two primitives, and Revoke as the mid-season action.
  - `messaging-architecture.md`: broadcast membership, the recipient picker, the digest, and DM or group refusal.
  - `coaches-dashboard-architecture.md`: the coach switcher and admin context.
  - `docs/source-of-truth/integrations/game-platform-integration.md`: coach onboarding skips disabled coaches.
  - `api-route-inventory.md`: the new 409 on coach access and the 404s in §4.2.
  - The affected bucket README rows and Last verified footers.
