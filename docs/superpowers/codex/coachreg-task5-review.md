# Coach Self-Registration Task 5 review — APPROVED

Audited commit `f3b72cff`.

## Static audit — PASS
- `upsertCoach(profile): Promise<string>` — normalizes email; resolves columns via `boardMapper`; target = `profile.mondayCoachId || findItemIdByEmail(...)` (duplicate-safe, prefers trusted id); School falls back to Organization; email → `{email,text}`, phone → `{phone,countryShortName}` (US default), identity fields trimmed strings. Update → `change_multiple_column_values`; create → `create_item` with an **Idempotency-Key** (sha256 of board+email) to prevent double-create. Returns the item id; throws on failure (caller catches). ✓ (R7)
- `findItemIdByEmail` — `items_page` `contains_text` rule, then verifies the raw `EmailValue.email` is an **exact** normalized match (not substring), follows `cursor`/`next_items_page`. ✓
- `requestGraphql` — uses **GraphQL variables** (parameterized) rather than string interpolation; throws on non-ok / missing data / `errors`. This is safer than the pre-existing `getCoachByEmail` interpolation. ✓
- No PII in the new code's logs. ✓ Clean `MondayCoachUpsertProfile` contract for Task 4.

## Verification (my side) — PASS
- `npx vitest run lib/integrations/monday.test.ts` → **6/6** (create, existing-after-partial-match, direct id, pagination, HTTP failure, GraphQL-errors-on-200).
- `npx eslint` on both files → clean (exit 0). Full-suite 118 pass / 9 baseline fails.

## Caveat (not blocking)
Shapes verified against Monday docs, but the live board's actual column types/ids are exercised only when Task 4 wires `upsertCoach` and we run it against a real board. Treat the first real finalize as the live-integration check.

## Status
Task 5 **APPROVED**. Next assignment: **Task 3.5** (atomic server-side set-password — Scott's ruling), before Task 4.
