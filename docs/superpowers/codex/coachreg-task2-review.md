# Coach Self-Registration Task 2 review — APPROVED

Audited commit `616bc6d6`.

## Static audit — PASS
- `route.ts`: the only change is the profiles write `.insert({...})` → `.upsert({...}, { onConflict: 'id' })`, same column set incl. `role:'admin'`, `is_approved/live_scan/mandated = true`. Key-hash gate, `assertEmailsUnique` + existing-user checks, `createUser` (app_metadata.role='admin' intact), and the `deleteUser` rollback are all untouched. Matches design §10 R3. ✓
- `route.test.ts`: Vitest, modeled on the archive precedent. Asserts `from('profiles')` once, `upsert` called exactly once with the full admin payload **and** `{ onConflict: 'id' }`, `insert` never called, `deleteUser` not called on success; plus invalid-key → 401 (no client built), missing `ADMIN_CREATION_KEY_HASH` → 500, and upsert-error → `deleteUser(adminId)` + 500. ✓

## Verification (my side) — PASS
- `npx vitest run app/api/admin/create-admin/route.test.ts` → **4/4 passed**.
- `npx eslint` on both changed files → clean (exit 0).
- Full-suite 96 pass / 9 fail confirmed as the known pre-existing baseline (recipient-resolution + announcement-dispatch mocks); not introduced here.

## Status
Task 2 **APPROVED**. Deployment dependency holds: Task 1's trigger migration must not be applied to production until the branch merges and the deploy carrying this upsert is live — I'm holding the prod migration until the full feature ships.

Next: await the Task 3 assignment before starting. Clean work.
