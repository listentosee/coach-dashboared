# Disabled coaches are skipped by every bulk path

**Date:** 2026-12-07 · **Status:** Draft for Scott's review · **Path:** architectural · **Follows:** PR #216 (`2026-12-06-coach-approval-gate-and-student-links-design.md` §3.5)

## 1. Intent

Scott, 2026-12-07: "We need to make sure that all message functions and other items that bulk touch a coach needs to filter out the disabled coaches." And: "This impacts almost every part of the system so it needs to be considered carefully."

PR #216 made Disable stop a coach signing in and stop their students' access. It changed nothing about what the system sends to, or does on behalf of, that coach. Success means: once a coach is disabled, no bulk or scheduled path messages them, emails them, emails their students or parents, or spends an external call on their roster, and a new bulk path cannot be added without making that choice.

## 2. What is true today (verified 2026-12-07)

- `profiles.disabled_at` is set only by `POST /api/admin/coach-access`. The constraint `profiles_disabled_not_approved` guarantees a disabled coach has `is_approved = false`.
- Production holds 46 coaches: 2 disabled, 2 enabled but unapproved.
- Besides the coach-access route, only two places read `disabled_at`: the Monday webhook (refuses to approve a disabled coach) and the Assist Coach list.
- Student-side surfaces are already closed for a disabled coach, because they check `is_approved` (`lib/students/coach-approval.ts`). Game Platform team sync already refuses an unapproved coach (`service.ts:396-400`).
- Nothing else filters. The full inventory is §4.

## 3. Design

### 3.1 The rule

A **disabled coach** is a `profiles` row with `disabled_at IS NOT NULL`. The rule has two halves:

1. **Coach as target.** No bulk or scheduled path selects a disabled coach as a recipient, a conversation member, or the subject of an external call.
2. **Coach as owner.** No bulk or scheduled path acts on a competitor, team or agreement whose `coach_id` is a disabled coach.

The rule keys on `disabled_at`, not `is_approved`. A revoked but enabled coach still signs in, so they keep receiving messages and emails. Their students stay blocked by the existing approval gate.

Read-only admin views are outside the rule: an admin must still be able to find and review a disabled coach and their records (§3.5).

### 3.2 One predicate in SQL

A new function is the only place SQL spells the rule:

```sql
CREATE FUNCTION public.coach_is_disabled(p_profile_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.profiles p
                     WHERE p.id = p_profile_id AND p.disabled_at IS NOT NULL) $$;
```

- It returns one boolean and no profile data. EXECUTE goes to `authenticated`, `coach_app` and `coach_admin`; it is revoked from `PUBLIC` and `anon`.
- It is definer because the conversation RPCs in §4.1 run for any signed-in coach, who cannot read another coach's profile row under RLS.
- A signed-in coach can therefore learn whether a known user ID is disabled. That is the same fact they learn when a DM to that user is refused. No signed-out caller can reach it.

### 3.3 One helper in TypeScript

New module `lib/coaches/disabled.ts` is the only place application code spells the rule:

| Export | Use |
|---|---|
| `excludeDisabledCoaches(query)` | Appends `.is('disabled_at', null)` to a `profiles` query. |
| `getDisabledCoachIds(supabase): Promise<string[]>` | Reads the IDs of disabled coaches (paged, so the 1,000-row cap cannot truncate it). |
| `excludeDisabledCoachOwners(query, ids, column = 'coach_id')` | Appends `.not(column, 'in', …)` when `ids` is non-empty. |
| `isCoachDisabled(supabase, coachId): Promise<boolean>` | For paths given one explicit coach ID. Fails closed: an unreadable row counts as disabled. |

Owner-side filtering uses the ID list, not an embedded join, so it works the same on `competitors`, `teams` and `agreements` and does not depend on relationship names.

### 3.4 Explicit single-coach requests

Several bulk paths accept an optional coach ID (job payloads, the mailer's coach filter, certificate send `ids`). When the named coach is disabled, the path does nothing and reports `skipped: coach_disabled` with a count. It does not fail the job. An admin who wants the action re-enables the coach first.

### 3.5 What is deliberately not filtered

- Admin read views: the coach switcher (`list_coaches_minimal`), Assist Coach, Operations Analytics, releases and activity logs. Disabled coaches and their records stay visible.
- Existing conversations. A disabled coach stays a member of conversations they were already in, so history, read status and replies by others are unchanged. They receive no email about them (§4.1 row 3).
- Single-record actions an admin takes while acting as a specific coach (for example sending one release). See question Q2.
- The season archive (`run_season_archive`). Retention applies to every student regardless of coach state.

### 3.6 A gate so the next bulk path cannot forget

`scripts/lint-patterns.ts` already fails CI on findings (`pnpm lint:patterns --check`, B7). Add one rule: a query on `profiles` filtered to `role = 'coach'` without a single-row terminator must sit in a file that imports from `lib/coaches/disabled`, or carry a `// disabled-coaches: included — <reason>` comment. The read-only paths in §3.5 get that comment. SQL has no equivalent lint, so the migration assertion file (§6) checks each function in §4 by behavior.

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

### 4.2 Email to a disabled coach's students and parents

| # | Path | Today | Change |
|---|---|---|---|
| 6 | `resolveRecipients` (`lib/messaging/competitor-announcement.ts`) → mailer send and job `competitor_announcement_dispatch` | Every active competitor, or one coach's | `excludeDisabledCoachOwners`; a disabled coach filter resolves to zero recipients |
| 7 | Job `release_parent_email_verification` (hourly) | Parents of every minor with a stale sent agreement | Skip agreements whose competitor's coach is disabled, reason `coach_disabled` |
| 8 | `POST /api/admin/certificates/send`, audience `competitor` | The given competitors | Skip competitors of a disabled coach |

### 4.3 External calls on a disabled coach's roster

| # | Path | Today | Change |
|---|---|---|---|
| 9 | Job `game_platform_onboard_coaches` backfill | Every coach | `excludeDisabledCoaches`; explicit IDs per §3.4 |
| 10 | `onboardCoachToGamePlatform` (`service.ts:271`) | Any coach | Refuse a disabled coach (covers every caller) |
| 11 | `syncAllCompetitorGameStats` and `fetchCompetitorBatch` (job `game_platform_sync`, every 15 min) | Every competitor with a platform ID | `excludeDisabledCoachOwners` |
| 12 | `sweepPendingTotalsRefresh` (job `game_platform_totals_sweep`, every 15 min) | Same | Same |
| 13 | `refreshGamePlatformProfiles` (job `game_platform_profile_refresh`) | Every competitor | Same |
| 14 | `syncAllTeamsWithGamePlatform` | Every team with a platform ID; a disabled coach's team is already refused one by one | `excludeDisabledCoachOwners`, so the refusals stop being logged as sync errors |
| 15 | Job `game_platform_onboard_competitors` backfill | Every eligible competitor | Same |
| 16 | Job `game_platform_flash_ctf_sync` (daily) | To be read in the plan's first task | Same rule; exact query named in the plan |
| 17 | Job `team_image_bulk_generate` (paid image generation) | Every team without an image | `excludeDisabledCoachOwners` on `teams` |

Scott, 2026-12-04: "We have to completely rebuild the Game API this year." Rows 10–16 change only the selection query through the shared helper, so the rebuild inherits the rule by calling the same helper.

### 4.4 Counts

| # | Path | Today | Change |
|---|---|---|---|
| 18 | Coach totals in `/api/admin/analytics` and the donor share report (`lib/analytics/shared-report.ts:229,233`) | Count every coach | See question Q1 |

## 5. States and failure paths

| Event | Result |
|---|---|
| Coach disabled, then a broadcast is sent | Not added as a member; sees nothing if later re-enabled (the announcement predates their re-enable) |
| Coach disabled while a competitor announcement is queued | Recipients were resolved at send time and the dispatch job runs within minutes; the queued emails still go. Accepted: the window is one job cycle |
| Coach disabled with unread messages | No digest email. On re-enable the next weekly digest includes them |
| Coach re-enabled | Every path includes them again at its next run; nothing to replay. Missed broadcasts stay missed |
| Job named one disabled coach | Succeeds with `skipped: coach_disabled`; no retry loop |
| `getDisabledCoachIds` read fails | The job or route fails closed (error, no send). A scheduled job retries on its next run |
| DM or group names a disabled user | RPC raises; route returns the existing generic 400; no conversation is created |
| Disable succeeds in Auth but the profile write fails (existing partial failure) | `disabled_at` is unset, so the coach is not filtered until the admin repeats the action. Unchanged from PR #216 |

Legal state transitions are unchanged from the 2026-12-06 spec §4. This spec adds no state.

## 6. Testing

- **Migration assertions** (`supabase/migrations/__tests__/…assert.sql`, run on a local replay per the runbook): with one enabled coach, one disabled coach and one admin, a broadcast adds exactly the enabled coach and the admin; `list_users_minimal` omits the disabled coach; `fetch_unread_alert_candidates` omits them with unread present; each DM and group RPC raises for a disabled member and succeeds for an enabled one; `coach_is_disabled` is not executable by `anon`.
- **Unit tests** for `lib/coaches/disabled.ts`: each export, the empty-list case, paging, and fail-closed.
- **Per-path tests**: one test per row 5–17 showing a disabled coach or their roster is skipped and an enabled one is not. Row 6 reuses `competitor-announcement.test.ts`, whose seven existing failures (mock lacks `.eq()`) must be fixed first; that fix is in scope because the new test depends on it.
- **Lint rule** test: a fixture file with an unfiltered coach query fails; the same file with the helper import or the comment passes.
- **Production check after merge**, with the synthetic coach used on 2026-12-07 (`scott+p2p4`): disable, send a broadcast, confirm no membership row and no digest candidate, re-enable, restore approval.

## 7. Questions for Scott

1. **Coach counts (row 18).** Should Operations Analytics and the donor share report count disabled coaches? My recommendation: exclude them from the coach total and the coach list on the donor report, and leave student and team totals alone, because those are history.
2. **Admin acting as a disabled coach.** Should single actions (send one release, mint one link, launch the game) be refused when the acting-coach context is a disabled coach? Link minting is already refused through `is_approved`. My recommendation: leave the rest allowed; an admin doing it by hand is a deliberate act.
3. **Existing announcement memberships.** Disabled coaches stay members of past announcements. Should the migration remove those rows? My recommendation: no. They cause no email after row 3, and removing them changes read-status history.
4. **Label in the coach switcher.** The admin coach switcher lists disabled coaches without marking them. Marking them needs `list_coaches_minimal` to return one more column. My recommendation: leave it out of this change; Assist Coach already shows the state.

## Prior Art and Sanctioned Primitives

Capabilities audited: a single definition of "disabled coach" in SQL, the same in application code, recipient filtering in definer RPCs, owner filtering on PostgREST queries, a CI gate against regressions, and skip reporting in jobs.
Leveraged components: Supabase Postgres (functions, grants), PostgREST through `@supabase/supabase-js`, the repository's job runner and pattern lint.

- **Postgres function privileges.** Official docs: https://www.postgresql.org/docs/current/sql-createfunction.html and https://supabase.com/docs/guides/database/functions. Sanctioned primitive: a `STABLE SECURITY DEFINER` function with an empty `search_path` and explicit `REVOKE … FROM PUBLIC` then `GRANT EXECUTE`. Repository precedent: `caller_may_act_as`, `is_admin`, and the B3x rule that no routine is executable by `PUBLIC`. Deviation: none.
- **Replacing the RPCs.** Sanctioned primitive: `CREATE OR REPLACE FUNCTION` with unchanged signatures, which keeps existing grants. Repository precedent: `20261207000000_coach_approval_gate.sql`. Deviation: none.
- **PostgREST filters.** Official docs: https://supabase.com/docs/reference/javascript/is and https://supabase.com/docs/reference/javascript/not. Sanctioned primitive: `.is('disabled_at', null)` and `.not('coach_id', 'in', '(…)')`. Repository precedent: `app/api/monday/webhook/route.ts:84`. Deviation: none.
- **Central data access.** Repository precedent: the workload client from `getServiceRoleSupabaseClient()` and the `central_*` grants; `coach_app` and `coach_admin` already read `profiles.disabled_at`. No new grant on a table and no per-route definer RPC.
- **Regression gate.** Repository precedent: `scripts/lint-patterns.ts`, enforced in CI since PR #182. Reused with one added rule.
- **Job skip reporting.** Repository precedent: the `skipped` counters and reasons in `releaseParentEmailVerification.ts` and `gamePlatformOnboardCompetitors.ts`. Reused.

Custom mechanisms approved:
- `public.coach_is_disabled(uuid)`: a one-line predicate. RLS cannot supply it, because the conversation RPCs run for coaches who may not read other coaches' rows. Lifecycle cost: one function to keep in the catalog pin.
- `lib/coaches/disabled.ts`: four small exports over existing filters. Chosen over inline filters so the rule has one spelling and the lint has something to look for.

## Source-of-Truth Impact

- Canonical documents consulted:
  - `docs/source-of-truth/architecture/authentication-standards.md` ("Coach approval and disable");
  - `docs/source-of-truth/architecture/messaging-architecture.md` (announcements, sender binding);
  - `docs/source-of-truth/operations/db-migration-runbook.md`;
  - `docs/superpowers/specs/2026-12-06-coach-approval-gate-and-student-links-design.md`;
  - `docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md`.
- Binding invariants:
  - `disabled_at` stays server-owned; a disabled coach is never approved.
  - Anon never gets internal data; no routine is executable by `PUBLIC`.
  - Central data access uses grants and policies, not per-route definer routines.
  - Login errors stay generic; nothing here changes a sign-in response.
  - No PII in logs; skip reports carry counts and IDs only.
  - `list_conversations_enriched` and `list_conversations_summary` stay in sync (neither is changed).
  - Merging the migration applies it to production; it is replayed locally first.
- Conflicts discovered: none.
- Required documentation updates:
  - `authentication-standards.md`, "Coach approval and disable": the rule in §3.1, the two primitives, and what is not filtered.
  - `messaging-architecture.md`: broadcast membership, the recipient picker, the digest and DM or group refusal.
  - `docs/source-of-truth/integrations/` game platform document: the sync selection rule.
  - `api-route-inventory.md` if a route's response gains a skip count.
  - The affected bucket README rows and Last verified footers.
