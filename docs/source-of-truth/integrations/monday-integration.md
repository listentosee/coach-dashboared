# Monday coach registration integration

The verified coach registration finish route syncs coach contact and registration answers to board `9846525471`. The client requires `MONDAY_BOARD_ID=9846525471` and uses the `mondayApi` Vault credential for `coach_app`. It pins the API version to `2026-10`. [Monday API versioning](https://developer.monday.com/api-reference/docs/api-versioning)

The client trims and lowercases the verified email and searches the fixed Email Text column using `items_page_by_column_values`. On a miss, it searches the same column with `items_page` and `contains_text`, accepting only values that equal the normalized email after trimming and lowercasing. It takes the first match and logs only the count for duplicates. The client can accept a supplied item ID from a trusted caller. The registration route always uses the email lookup. [Monday client](../../../lib/integrations/monday.ts) · [Monday column lookup](https://developer.monday.com/api-reference/reference/items-page-by-column-values)

An existing item is updated with `change_multiple_column_values`. An unmatched coach is created with `create_item` and the full name as the item title. The create request uses an idempotency key derived from the board and normalized email. The route saves the returned ID in `profiles.monday_coach_id`. Validation diagnostics retain the operation, column ID, type and code when available, while keeping submitted values out of logs. [Finalization route](../../../app/api/coaches/register/route.ts)

## Fixed column map

| Column id | Value | Format |
|---|---|---|
| item name | Full name | `create_item(item_name)` |
| `text_mktt5k6q` / `text_mktt59zh` | First / Last Name | string |
| `text_mkttf3pv` | Email | string (text column) |
| `phone` | Mobile, as E.164 `+1…` | `{ phone, countryShortName: "US" }` |
| `text_mkttvm6j` | School Name (CA Education) | string |
| `board_relation_mktt2wjr` | Selected Monday school item | `{ item_ids: [id] }` or `null` |
| `text` | Organization (Other) | string |
| `text_mktt1k86` | School or Organization Street Address | string |
| `text_mkttvb24` | School or Organization City | string |
| `text_mkttdfpj` | School State (CA Education only) | string |
| `text_mkttdvrk` | School or Organization ZIP | string |
| `text_mktvd29t` | Region (CA Education) | string |
| `text_mkttw6qp` | Alternate mailing address | string |
| `text_mktzc1y9` | Participated before (Yes/No) | string |
| `dropdown_mktvb7nm` | Participation years | `{ labels: [...] }` |
| `dropdown_mktzzsav` | Experience | `{ labels: [...] }` |
| `boolean_mkv78cb7` / `boolean_mkv7bk75` / `boolean_mkv7e582` | Over 18 / Live Scan / Mandated Reporter | `{ checked: "true" }` or `null` |
| `text_mktzba06` | Fee option | string |
| `text_mktza4ca` | Payment choice | string |
| `text_mktz10ba` | Scholarship amount | string |
| `text_mktzk7y2` / `text_mktzz749` | Scholarship reason / other funding | string |
| `text4` | Comments | string |
| `dropdown_mkwhth7p` | Status: `Submitted` (fee waived), `Payment`, or `Scholarship` | `{ labels: [...] }` |

Creates omit unset values and unchecked boxes. Updates send `null` for each unset mapped column except Email, which always carries the verified email. This clears prior school fields when the coach switches to Other and prior scholarship fields when the fee path changes. The board must already contain the dropdown labels. The payload contains coach and organization details and the aggregate Over 18 response. The school relation drives the District mirror when the coach selects a directory result. The entered district is also stored in the profile answers. Manual entry omits the relation on create and clears an existing relation on update. [Monday Connect Boards](https://developer.monday.com/api-reference/reference/connect#clear) [Column mapping code](../../../lib/integrations/monday/coach-columns.ts) · [Registration design](../../superpowers/specs/2026-12-05-coach-registration-rebuild-design.md#4-the-finish-step-post-apicoachesregister)

## Public school lookup

Signed-out registration searches California school records through `GET /api/public/schools?q=`. The route applies the existing limit of 10 requests per minute per IP and accepts a trimmed query of 3–60 characters. It obtains the `mondayApi` credential through the existing `coach_app` Vault reader and uses the same Monday API version as finalization.

The server always queries board `9769607880` with a limit of ten. It passes the user query as a GraphQL variable for the `name contains_text` rule and combines it with `text_mktk3n0d any_of ["CA"]` using AND. The response contains six fields: item ID, name, street (`text_mktktyqh`), city (`text_mktkzxa3`), ZIP (`text_mktky2z3`), and district (`text_mktk9w1y`). The route uses a no-store response and reports a fixed error code and message on provider failure. [Public route](../../../app/api/public/schools/route.ts) · [Monday items page](https://developer.monday.com/api-reference/reference/items-page)

The CA Education form waits 300 ms after typing a qualifying name. Choosing a match fills editable school fields and sets the state to CA. Editing the name removes the selected ID. Version 2 metadata accepts registrations with or without this field, and manual entries follow the same registration flow.

The public lookup and relation behavior were verified with mocked Monday responses on 2026-12-05. Hosted verification is pending.

Last verified on 2026-12-05 against `57f31118` for fixed-column sync and `5b8c3cd2` for update clearing. Verification used local tests and Fable's read-only board metadata report. Hosted registration sync remains a [release check](../operations/coach-self-registration-deploy-runbook.md#10-release-the-v2-registration-form).
