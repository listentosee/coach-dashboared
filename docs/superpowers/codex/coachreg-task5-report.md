# Coach Self-Registration Task 5 report

STATUS: DONE

Files: `lib/integrations/monday.ts`, `lib/integrations/monday.test.ts`.

Commit: `f3b72cff` — feat(monday): upsertCoach create-or-update with id write-back, on `feat/coach-self-registration`.

Verification:

- `pnpm test:unit lib/integrations/monday.test.ts` — before implementation, all six failed because the method was missing. After implementation, 6/6 passed. Cases cover create, existing exact email after a partial match, direct server-supplied ID, pagination, HTTP failure, and GraphQL errors on HTTP 200.
- `pnpm test:unit` — 118 passed and the same nine baseline announcement-mock failures. Focused ESLint passed. `pnpm lint` showed the same one display-name error and three hook warnings. TypeScript showed 156 baseline diagnostics, none in these files.

Notes/Questions: Task 4 can call `upsertCoach(profile)` with camelCase identity fields and an optional trusted `mondayCoachId`, then persist the returned string ID. The email lookup uses `items_page` with `contains_text`, verifies the raw `EmailValue.email` is an exact normalized match, and follows cursors. This avoids relying on the label or updating a substring match. The create mutation includes a stable board-and-email idempotency key. [Email filtering](https://developer.monday.com/api-reference/reference/email) · [Items page](https://developer.monday.com/api-reference/reference/items-page) · [Idempotency](https://developer.monday.com/api-reference/docs/idempotency)

Both item mutations use the documented `ID` and `JSON` arguments and JSON-string column values. Email uses `{email,text}`; phone uses `{phone,countryShortName}`. Phone defaults to US if the caller supplies no country. Division and Region are sent as strings when provided. The actual board's optional column types were not checked because this assignment uses mocked requests only. The existing `2024-01` header remains as assigned. Monday's documentation says deprecated header versions resolve to the maintenance API. [Items mutations](https://developer.monday.com/api-reference/reference/items) · [Column values](https://developer.monday.com/api-reference/docs/change-column-values) · [Phone values](https://developer.monday.com/api-reference/reference/phone) · [API versioning](https://developer.monday.com/api-reference/docs/api-versioning)
