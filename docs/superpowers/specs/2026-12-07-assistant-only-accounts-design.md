# An assistant account is only ever an assistant

**Date:** 2026-12-07 · **Status:** Approved by Scott 2026-12-08 (answers in §7) · **Path:** architectural · **Follows:** PR #219 (`2026-12-07-coach-replacement-and-assistant-coach-design.md`), #223, #224

## 1. Intent

Scott, 2026-12-07:

- "What happens when the head coach disconnects the assistant coach? It should disable them so they cannot access the system."
- "An assistant should only always be an assistant. If that assistant wants to take over for a retiring coach they need to disable their associate account and register as a full coach [who] can transition to hold the head coach account."
- "The coach record uniqueness is the UUID. We should allow a new coach account with the same email if the existing assistant record is disabled."

Today an account can move between the two roles: a head coach can turn an existing registered coach into an assistant, a removed assistant keeps a working sign-in, and an admin can promote an assistant to head coach during a transfer. Success means an account created as an assistant never becomes anything else. When its link ends it is disabled, its email address is free again, and the person starts over with a new account if they come back in either role.

## 2. Decisions

| # | Decision | Source |
|---|---|---|
| E1 | An assistant is added only by invitation. The invited address must not belong to an account that has finished registration. Direct designation of an existing coach is removed. | Scott: "An assistant should only always be an assistant." |
| E2 | Ending an active assistant link, by any path, disables the assistant's account in the same operation. | Scott: "It should disable them so they cannot access the system." Scott confirmed "any path" on 2026-12-08 (§7 Q1). |
| E3 | A roster transfer no longer promotes the assistant. The recipient is always an approved full coach. This replaces D6 and the second sentence of D13 in the #219 spec. | Scott: "register as a full coach [who] can transition to hold the head coach account." |
| E4 | A disabled assistant account gives up its email address. The old record keeps its UUID, history and audit rows. The same address can then register a new account, as a full coach or by a new invitation. | Scott: "uniqueness is the UUID." |
| E5 | A retired assistant account cannot be enabled again. The person registers again. | Mine, follows from E4: the address may already belong to a new account. |

## 3. What changes for each person

**Head coach.** Settings still takes an email address and sends an invitation. If the address belongs to a registered account the answer is the existing "That person cannot be added as an assistant coach." Removing an assistant now also ends that person's access to the system. The confirmation text says so: "Remove {name}? Their account will be disabled and they will lose access."

**Assistant.** After removal, sign-in fails with the same generic error as any disabled account (login errors stay generic). To return they need a new invitation, or they register at `/auth/register` as a full coach and wait for approval.

**Assistant taking over a roster.** The head coach or an admin removes them. They register as a full coach with the same email. An admin approves them, then transfers the roster to them in Assist Coach. No promotion step.

**Admin.** Assist Coach loses the "promote assistant" choice. A transfer ends the outgoing coach's assistant link and disables that assistant. Disabling a head coach also disables their assistant. A retired assistant appears in the disabled list under their original email with the label "Retired assistant" and has no Enable button.

Assist Coach tells the admin before either action (Scott, 2026-12-08: "create the copy for it and include it"):

- Transfer, when the outgoing coach has an active assistant, before "Type TRANSFER to confirm.": "Their assistant coach, {assistant name}, will be disabled and lose access."
- Disable a head coach who has an active assistant, after the existing description: "Their assistant coach, {assistant name}, will also be disabled and lose access."
- Disable an active assistant, after the existing description: "This is an assistant coach account. It cannot be enabled again. To return, the person must be invited or register again."

## 4. Design

### 4.1 Retiring an assistant account

One operation, used by every path in §4.3. It has an Auth half and a database half.

**Auth half** (route, through the existing `lib/supabase/auth-admin.ts`): one `updateUserById(assistantId, { email: retiredAddress, ban_duration: '876000h' })`. The retired address is `retired-<profile id>@cyber-guild.org`. It cannot collide with a student address, which is `cg-` plus six characters.

**Database half** (inside the same SQL function and transaction that ends the link):

- `profiles.released_email` ← the current `profiles.email`
- `profiles.email` ← the retired address
- `profiles.disabled_at` ← `now()`, `profiles.is_approved` ← `false`
- `profiles.monday_coach_id` ← `NULL`, so a new registration with the same email can take the same Monday item (the upsert finds the item by email, and `profiles_monday_coach_id_key` is unique)
- the `coach_assistant_ended` audit row gains `assistant_disabled: true` and the released Monday item ID in its metadata. No new audit action name.

Because both the Auth row and the profile row move to the retired address, `auth.users_email_partial_key`, `profiles_email_key`, `findEmailConflicts` and `hasRegistrationConflict` need no change. The address simply has no account.

### 4.2 New names (for Scott's approval before any code)

| Name | What it is |
|---|---|
| `profiles.released_email` | Nullable text. The address a retired assistant account used. Non-null marks the account as retired. |
| `retired-<profile id>@cyber-guild.org` | The retired sign-in address. |
| `lib/coaches/retire-assistant.ts` | Shared helper for the Auth half and its rollback. |
| `public.retire_assistant_profile(uuid)` | Added with the plan; approved by Scott 2026-12-08 ("Approve the plan"). One invoker SQL function for the database half, called by the three link-ending functions so the five column changes are written once. |

### 4.3 Paths that end a link

| Path | Today | After |
|---|---|---|
| Head coach removes (`DELETE /api/coaches/assistant`, `end_assistant`) | Link ended | Link ended, assistant retired |
| Admin ends the link (Assist Coach, `end_assistant`) | Link ended | Link ended, assistant retired |
| Admin disables the assistant (`admin_set_coach_access`) | Disabled, link ended, email kept | Same, plus email released |
| Admin disables the head coach (`admin_set_coach_access`) | Head disabled, link ended `head_disabled` | Same, plus assistant retired |
| Admin transfers the roster (`admin_transfer_roster`) | Link ended `transfer`, or assistant promoted | Link ended `transfer`, assistant retired. No promotion |

An `invited` link has no account, so ending it stays as it is today.

### 4.4 Invitation only

`designate_assistant(p_actor, p_email)` replaces the three-argument function, which is dropped. It always creates an `invited` link. It raises the existing `23514` "That person cannot be added" when a profile with that email has `coach_registration_pending = false`. A pending registration on the address is still allowed, so an invitee whose invitation was closed mid-registration can be invited again (current behavior, kept).

The route drops `findVerifiedRegisteredCandidate` and the direct `Ast. Coach` Monday update. The registration finalizer already sets that status.

### 4.5 Transfer without promotion

`admin_transfer_roster` drops the `promoted` branch: the recipient must be an enabled, approved coach who finished registration, has no roster and no open assistant link. The route drops the `promoted` field, the assistant-as-recipient option and the Monday-only promotion retry. The Assist Coach tool drops the matching UI. `'promoted'` stays in the `end_reason` check for the one historical row.

### 4.6 Enable is refused for a retired account

`POST /api/admin/coach-access` with `enable` returns 409 "This assistant account was retired. Send a new invitation or have them register again." when `released_email` is set. `admin_set_coach_access` refuses the same case in SQL.

## 5. States and failure paths

Account states: **active assistant** → **retired** (terminal). Link states are unchanged: `invited` → `active` → `ended`.

The Auth half runs first, as the existing Disable does, so a failure never leaves a removed assistant able to sign in.

| Step that fails | Result | Recovery |
|---|---|---|
| Read the Auth user | 500, nothing changed | Retry |
| Auth update | 500, nothing changed | Retry |
| Database function (known failure) | Helper restores the Auth email and the previous ban; 500 or the mapped 409 | Retry |
| Database function (no response) | Re-read the link and profile. If retired, report success. If not, restore Auth | Retry |
| Auth restore | Fixed-code warning logged; the assistant cannot sign in although the link is open (fails closed) | Retry the removal: the helper sees the Auth email is already the retired address and goes straight to the database half |
| Transfer or head-coach disable with an assistant | Assistant's Auth half first, then the existing steps; any later failure restores it | Retry |

Invalid transitions, each refused in SQL: enabling a retired account; designating an address that has a finished account; activating a link for a disabled profile (already refused); a transfer to an open assistant (already refused).

Concurrency: the functions keep the existing profile-row lock order. Two removals of the same link: the second gets the existing "There is no open assistant link."

## Prior Art and Sanctioned Primitives

Capabilities audited: block sign-in; free an Auth email address; keep the old record and its history; refuse a change of role; refuse enabling a retired account; audit each change; remove promotion from the transfer.
Leveraged components: Supabase Auth Admin (through `@supabase/auth-js` 2.69.1), Supabase Postgres (functions, grants, row-level security), PostgREST through `@supabase/supabase-js`, repository primitives.

- **Block sign-in.** Official docs: https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid (example "Ban a user for 100 years"). Sanctioned primitive: `auth.admin.updateUserById(id, { ban_duration: '876000h' })`; `'none'` lifts it. Repository precedent: the Disable and Enable actions in `app/api/admin/coach-access/route.ts`, through `lib/supabase/auth-admin.ts`. Deviation: none.
- **Free the email address.** Official docs: the same page ("Changes are applied directly without confirmation flows"; example "Updates a user's email"). Sanctioned primitive: `auth.admin.updateUserById(id, { email })`, in the same call as the ban. Repository precedent: synthetic `@cyber-guild.org` sign-in addresses in `lib/identity/game-handle-format.ts`. Deviation: none.
- **Considered and rejected: soft delete.** Official source: `GoTrueAdminApi.deleteUser(id, shouldSoftDelete)` in the installed `@supabase/auth-js` 2.69.1, documented there as "not reversible". No official page I found states that it frees the address, and a failed database half could not be rolled back. A hard delete would cascade to the profile (`profiles_id_fkey ON DELETE CASCADE`) and is blocked by the `coach_assistants` foreign keys.
- **Considered and rejected: a partial unique index on `profiles.email`.** Official docs: https://www.postgresql.org/docs/current/indexes-partial.html. It would leave two profiles with one address and require auditing every lookup by email. Moving the address keeps `profiles_email_key`, `auth.users_email_partial_key`, `findEmailConflicts` and `hasRegistrationConflict` unchanged.
- **Database writes.** Official docs: https://www.postgresql.org/docs/current/sql-createfunction.html. Sanctioned primitive: `CREATE OR REPLACE FUNCTION ... SECURITY INVOKER` with an empty `search_path`, run as `coach_app` or `coach_admin`. Repository precedent: `supabase/migrations/20261208100100_roster_actions.sql`. Production grants both roles `UPDATE` on the profile columns involved through the `central_*` policies (checked 2026-12-07). Deviation: none; no new definer function and no per-route RPC.
- **Audit.** Repository precedent: the `coach_assistant_ended` action and the reserved-action policy in the same migration. Reused with two added metadata keys.
- **Shared helper.** Repository precedent: the ban, uncertain-outcome re-read and restore sequence in `app/api/admin/coach-access/route.ts`. `lib/coaches/retire-assistant.ts` extracts that sequence for the routes that need it; it wraps `updateUserById` and adds no capability of its own.

Custom mechanisms approved:
- none

**Proven in production 2026-12-08** (see "Proof" below), except restoring the ban and address, which only mocked tests cover. Original note: not yet proven, and the first task of the plan (local stack, before any other code): that an Admin email update to the retired address is accepted; that the original address can then start a new registration by OTP; that no "email changed" notice is sent to the original address; that the ban and address can be restored. If any fails, stop and return to this design.


### Proof, 2026-12-08

The local Auth observations below are background. Auth proof comes from the production check in Step 1 of [After merge](../plans/2026-12-08-assistant-only-accounts.md#after-merge-controller-and-scott-not-an-implementer-task).

**Production check, 2026-12-08, after PR #227 (steps 1 and 2 of After merge).** Proven in production on 2026-12-08 with synthetic accounts after PR #227: a head coach removed an active assistant; Auth then held the retired address with the confirmation time unchanged, a ban, no pending email change and the identity row on the retired address; the profile held `released_email`, was disabled and unapproved, and had no Monday item ID; the link was ended with one `coach_assistant_ended` audit row marked `assistant_disabled`; sign-in with the original address failed with the generic error; no email-change notice reached the original inbox. The same address was then invited again and registered through the short form: a new Auth account and profile with a different ID took the address, the link became active, and the new profile reused the released Monday item ID. 

**Remaining production checks, 2026-12-08.** Also proven in production the same day: Assist Coach shows a retired account as "Retired assistant" with its original address and no available access action, and a direct Enable request returns 409 with the retirement refusal; Disable on an active assistant retires it (link ended with reason `admin`, audit rows `admin_coach_disable` and `coach_assistant_ended` marked `assistant_disabled`); a released address registered as a full coach under a new ID, reused the released Monday item ID and received a roster by transfer; a roster transfer from a head coach with an active assistant showed the assistant sentence in the dialog, did not offer the assistant as a recipient, retired the assistant (link ended with reason `transfer`, `assistant_outcome` `transfer`) and removed the outgoing coach's approval. Restoring sign-in after a failed removal is covered by mocked tests only.

The Auth proof passed on a bare local stack with Supabase CLI 2.75.0 and GoTrue `v2.186.0`. The stack used default local ports and contained zero repository migrations or seeds. The profile reuse assertion is in Task 2.

| Plan step | Observed |
|---|---|
| 2 | Admin rename and ban succeeded. The account read back at its retired address, with `email_confirmed_at` of `2026-12-08T15:59:48.237735Z` and `banned_until` of `2126-11-14T15:59:48.267334Z`. The account's one `auth.identities` row had the retired address in both `email` and `identity_data->>'email'`. |
| 3 | Password sign-in at the original address returned HTTP 400 `invalid_credentials`. The retired address returned HTTP 400 `user_banned`. |
| 4 | The local mail catcher showed zero messages for the original address before and after the rename. |
| 5 | OTP sign-in with account creation returned no error. A different Auth user held the original address while the first user remained at its retired address. Exactly one identity held the original address in both fields. |
| 6 | The second user was renamed and banned, then restored with its original address and `ban_duration: 'none'`. Its confirmed timestamp stayed `2026-12-08T15:59:48.554513Z`, its ban read back as null, and password sign-in succeeded. |
| 7 | Restoring the first user's original address after reuse was refused with HTTP 500 `unexpected_failure` by local GoTrue. |

Step 8 is reserved for Fable to verify on the hosted project.

## Source-of-Truth Impact

- Canonical documents consulted: `docs/source-of-truth/architecture/authentication-standards.md` ("Assistant coach and roster transfer", "Bot protection"); `docs/source-of-truth/operations/db-migration-runbook.md` (via CLAUDE.md summary); #219 spec decisions D1–D16.
- Binding invariants: login errors stay generic; anon gets no internal data; `must_change_password` and approval flags stay server-owned; roster data stays with the head coach; audit rows written inside the transaction; no PII in logs (the helper logs fixed codes only); migrations reach production only by merge.
- Conflicts discovered: this design reverses three statements in the SOT section: direct designation of an existing registration, "Promotion approves the active assistant", and the Monday promotion retry. D6 and D13 of the #219 spec are superseded by E3.
- Required documentation updates: `authentication-standards.md` "Assistant coach and roster transfer" (rewrite the three statements, add retirement and re-registration); `docs/source-of-truth/integrations/monday-integration.md` (item reuse on re-registration, no promotion update); `api-route-inventory.md` and `deploy/db-roles/*` regenerated; bucket README status rows; CLAUDE.md pointer line; a superseded note on D6/D13 in the #219 spec.

## 6. Scope, data and testing

**Migration.** One new migration: add `profiles.released_email`; replace `designate_assistant`, `end_assistant`, `admin_set_coach_access` and `admin_transfer_roster`; drop `designate_assistant(uuid, text, uuid)`. **Merging it applies it to production.** It is replayed locally with `supabase db reset` first. The new column needs no grant statement: production (checked 2026-12-08) gives `coach_app` and `coach_admin` table-level `INSERT, SELECT, UPDATE` on `profiles`, and `authenticated` table-level `SELECT` only, with `INSERT` and `UPDATE` on named columns. So the workload roles can write `released_email`, a browser session can read it only on rows its existing row policies allow (the Assist Coach list needs that), and no browser session can write it.

**Existing rows** (production, 2026-12-07): one active link (the `scott+ast2` test); two accounts whose links were ended earlier and are still enabled and approved with no roster; one promoted account that now owns a roster. The migration changes none of them, because the Auth half cannot run in SQL. See §7 Q2.

**Tests.** SQL assertions for each row of §4.3 and each invalid transition in §5. Route tests for each failure row in §5, including the retry after a failed restore. UI tests for the removed promotion choice, the confirmation text and the "Retired assistant" label.

**Production check at the end.** With `scott+p2p4` and `scott+ast2`: remove the assistant; confirm sign-in fails; invite the same address again and register through the short form; remove again; register the same address as a full coach.

**Out of scope.** Game Platform records of a retired account; merging the old and new records; any change to who may be invited beyond E1.

## 7. Questions for Scott

1. **E2 scope.** Should a transfer and a head-coach disable also disable the assistant, as §4.3 has it? **Answer (2026-12-08): Yes.**
2. **The two older enabled accounts with ended links.** Leave them, or have an admin disable them by hand after this ships? **Answer (2026-12-08): disable by hand after.** That is the ordinary Disable in Assist Coach: the account keeps its email and can be enabled again.
3. **Names in §4.2.** **Answer (2026-12-08): approved.**
