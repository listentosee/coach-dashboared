# Coach Self-Registration — Task 5: `MondayClient.upsertCoach` + id write-back

Task 3 approved (`beb0e141`). Branch: **`feat/coach-self-registration`**. We are running the plan's execution order (1,2,3,**5**,4,6,7): Task 5 before Task 4, because Task 4's finalize route consumes `upsertCoach`. One task at a time; report in `coachreg-task5-report.md`; wait for `coachreg-task5-review.md`. Do not start the next task.

**Read first:** plan **Task 5** (lines 117–131) and design §10 **R7**. Prior art: `lib/integrations/monday.ts` (`getCoachByEmail`, `parseCoachData`, `updateCoachStatus`/`change_simple_column_value`, the `boardMapper.getColumnIds` map, the `fetch(this.baseUrl, { headers: Authorization/API-Version 2024-01 })` pattern) and `lib/integrations/monday/board-mapper.ts`.

## Why (R7)
`getCoachByEmail` returns null unless status = "Completed", there is no create mutation, and nothing writes the new item id back → a naive "upsert" would create a duplicate on every finalize. Fix: match by a reliable key regardless of status, create when absent, and **return the Monday item id** so the finalize caller (Task 4) writes it to `profiles.monday_coach_id`.

## Deliverable — modify `lib/integrations/monday.ts`
Add `async upsertCoach(profile): Promise<string>` on `MondayClient` returning the Monday **item id**:

1. **Resolve target item, duplicate-safe:**
   - If `profile.mondayCoachId` is provided (re-run) → update that item id directly (no lookup).
   - Else look it up by **email, NOT status-filtered** — a plain `items_page` rules query on the Email column parsing the first item's `id` (do **not** reuse `getCoachByEmail`; it drops non-"Completed" rows). A small private helper (e.g. `findItemIdByEmail(email, columnIds)`) returning the raw id or null is the clean shape.
   - Else (no match) → `create_item` with `item_name` (coach full name) + `column_values`, capture the returned `id`.
2. **Write identity columns** on create and on update: Email, First Name, Last Name, School Name (fall back to Organization as `parseCoachData` does), Phone, Division, Region — resolve ids via `boardMapper.getColumnIds`. Use `create_item`'s `column_values` on create and `change_multiple_column_values` on update.
3. **Return the item id (string).** Throw on hard failure — the Task 4 finalize caller wraps the call in try/catch so Monday never blocks account creation (best-effort). Do not swallow-and-return-null like `getCoachByEmail`.

**Verify the GraphQL against current Monday docs — do not guess the shapes.** `column_values` is a JSON **string** (map of columnId→value); `email`/`phone` are structured column types (e.g. email = `{"email":"x@y","text":"x@y"}`), not plain text. Confirm `create_item` and `change_multiple_column_values` arg names and the email/phone value format for API-Version `2024-01` before finalizing.

## Guardrails
- **No PII in logs** for the new method — do not copy the existing `console.log(email/name/...)` debug spam into `upsertCoach`. (The pre-existing PII logging in this file is out of scope; just don't extend it.)
- No new env vars; reuse `MONDAY_API_TOKEN` / `MONDAY_BOARD_ID`. Keep the existing `fetch` + headers pattern. TypeScript strict.

## Test — create `lib/integrations/monday.test.ts` (mocked GraphQL)
Vitest (`pnpm test:unit`); mock `global.fetch` and `MondayBoardMapper.getInstance().getColumnIds`. Stub `MONDAY_API_TOKEN`/`MONDAY_BOARD_ID`. Cases:
- **No existing record** (lookup returns empty) → a `create_item` mutation is issued and `upsertCoach` returns the new id.
- **Existing match** (lookup returns an item) → an update mutation is issued, **no `create_item`**, returns the existing id (duplicate-safe).
- **`profile.mondayCoachId` provided** → updates that id directly, no email lookup, no create.
- **Hard API error** (fetch non-ok or GraphQL `errors`) → throws (so the caller's catch fires).
(The `profiles.monday_coach_id` write-back itself is asserted in Task 4's finalize test, not here.)

## Verification split
Codex authors + runs `pnpm test:unit` (new test green; full-suite delta only the known 9 baseline mocks) **and** `pnpm lint` (changed files clean). No dev branch, no live Monday calls. Claude audits the diff + test on commit.

## Reporting
Write `coachreg-task5-report.md` (STATUS / Files / Commit / Verification / Notes — note which Monday API shapes you verified and the source), commit on `feat/coach-self-registration` with `feat(monday): upsertCoach create-or-update with id write-back`, put the hash in the report, then wait for `coachreg-task5-review.md`. Do not start the next task.
