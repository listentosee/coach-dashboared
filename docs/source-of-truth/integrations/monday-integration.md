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
| `dropdown_mkwhth7p` | Form State `Submitted` for assistant and fee-waived registrations, `Payment`, or `Scholarship` | `{ labels: [...] }` |
| `status5` | Status `Form Submision` for a standard fee waiver, `Payment Confirmation Needed`, `Scholarship Approval`, `Ast. Coach` for an assistant, or `Completed` after promotion | `{ label }` |

Creates omit unset values and unchecked boxes. Updates send `null` for each unset mapped column except Email, which always carries the verified email. This clears prior school fields when the coach switches to Other and prior scholarship fields when the fee path changes. Form State and Status always carry values. The board must already contain those labels. The payload contains coach and organization details and the aggregate Over 18 response. The school relation drives the District mirror when the coach selects a directory result. The entered district is also stored in the profile answers. Manual entry omits the relation on create and clears an existing relation on update. [Monday Connect Boards](https://developer.monday.com/api-reference/reference/connect#clear) [Column mapping code](../../../lib/integrations/monday/coach-columns.ts) · [Registration design](../../superpowers/specs/2026-12-05-coach-registration-rebuild-design.md#4-the-finish-step-post-apicoachesregister)

## Assistant designation and registration

The registration route matches an open invitation to the registrant’s confirmed Supabase Auth email after trimming and lowercasing. It writes Status `Ast. Coach` and Form State `Submitted`. The assistant registration payload omits fee and scholarship values on create and clears those columns on update. A registration from the short assistant form also omits the address, school board link, prior participation and experience, and writes the inviting head coach's school or organization name to the matching name column. The route sends the fee-waived confirmation and activates the link before clearing the pending flag. If the flag write fails, a retry by the same profile with the same confirmed email uses the assistant registration path and its existing email receipt. [Finalization route](../../../app/api/coaches/register/route.ts) · [Column mapping](../../../lib/integrations/monday/coach-columns.ts) · [Email receipts](../features/coach-email-notification-spec.md#registration-emails)

An existing coach who has finished registration can be designated directly once the route confirms the coach’s Auth email and the database accepts the designation. After the link commits, the client updates only Status to `Ast. Coach`. It looks up the item by the stored Monday ID, or by the confirmed Auth email when there is no stored ID. The link stays active if the update fails. The head coach can remove the assistant and designate them again to repeat the update. [Designation route](../../../app/api/coaches/assistant/route.ts) · [Monday client](../../../lib/integrations/monday.ts) · [Assistant coach card](../../../components/dashboard/assistant-coach-card.tsx)

## Promotion after a roster transfer

When an admin transfers the roster to its active assistant, the roster transfer transaction ends that link and approves the new head coach. After the transaction commits, the app sets the promoted coach’s Monday Status to `Completed`. A failed update leaves the transfer in place and shows a retry in Assist Coach. The retry checks the recorded promotion for the same two coaches and the recipient’s current eligibility. It runs the Status update alone. The Monday lookup uses the stored item ID or falls back to the coach’s confirmed Auth email. [Transfer function](../../../supabase/migrations/20261208100100_roster_actions.sql) · [Transfer and retry route](../../../app/api/admin/roster-transfer/route.ts) · [Assist Coach](../../../components/dashboard/coach-assist-tool.tsx)

## Public school lookup

Signed-out registration searches California school records through `GET /api/public/schools?q=`. The route applies the existing limit of 10 requests per minute per IP and accepts a trimmed query of 3–60 characters. It obtains the `mondayApi` credential through the existing `coach_app` Vault reader and uses the same Monday API version as finalization.

The server always queries board `9769607880` with a limit of ten. It passes the user query as a GraphQL variable for the `name contains_text` rule and combines it with `text_mktk3n0d any_of ["CA"]` using AND. The response contains six fields: item ID, name, street (`text_mktktyqh`), city (`text_mktkzxa3`), ZIP (`text_mktky2z3`), and district (`text_mktk9w1y`). The route uses a no-store response and reports a fixed error code and message on provider failure. [Public route](../../../app/api/public/schools/route.ts) · [Monday items page](https://developer.monday.com/api-reference/reference/items-page)

The CA Education form waits 300 ms after typing a qualifying name. Choosing a match fills editable school fields and sets the state to CA. Editing the name removes the selected ID. Version 2 metadata accepts registrations with or without this field, and manual entries follow the same registration flow.

The public lookup and relation behavior were verified with mocked Monday responses on 2026-12-05. Hosted verification is pending.

## Welcome webhook

When a board operator or a roster promotion sets Status to `Completed`, board automation `484471888` can POST to `/api/monday/webhook?key=<MONDAY_WEBHOOK_SECRET>`. The endpoint applies the public IP rate limit at the shared-egress budget (120 requests per minute), so a bulk Status change is not throttled, and checks the URL key against the `coach_ingress` Vault reader using a constant-time comparison before reading JSON. An authorized verification request echoes the Monday challenge.

The endpoint uses the event's board and item IDs to re-read the item with the `coach_app` Monday credential. It reads the board ID and `status5` text. The board must be Registered Coaches (`9846525471`) and the current Status must be exactly `Completed`. With the central signed-out client, the webhook finds a matching finalized v2 coach profile and sets `is_approved = true` before checking its welcome receipt. It ignores a disabled coach, including one disabled between lookup and update. Approval unlocks coach-issued student links and student game access. A repeat `Completed` can restore approval for an enabled coach whose approval was revoked. [Webhook route](../../../app/api/monday/webhook/route.ts) · [Monday webhooks](https://developer.monday.com/api-reference/reference/webhooks)

A recorded welcome receipt suppresses later sends. The route returns 502 on a failed approval write and sends no welcome. Monday also retries item lookup and delivery failures. After SendGrid accepts the email, the route acknowledges the event even if writing the receipt fails. Two simultaneous Completed events can both send before either writes a receipt. A later event can also send another welcome following a receipt write failure. Fable accepted both cases on 2026-12-06.

After merge, the owner adds the matching Vault secret and points and activates the existing automation or recreates it. The three create-time Status rules and the default-value rule can be disabled because finalization writes those values.

**Last verified:** 2026-12-07 for the short assistant form values in a column-mapping test. 2026-12-07 with mocked assistant registration, designation, and promotion requests covering both Status transitions, the assistant Form State, and the promotion retry. [Monday payload tests](../../../lib/integrations/monday.test.ts) · [Column tests](../../../lib/integrations/monday/coach-columns.test.ts) · [Registration tests](../../../app/api/coaches/register/route.test.ts) · [Designation tests](../../../app/api/coaches/assistant/route.test.ts) · [Transfer tests](../../../app/api/admin/roster-transfer/route.test.ts)

On 2026-12-06, mocked Status writes, Monday lookup, approval ordering, disabled-coach behavior, and welcome delivery were verified. The hosted webhook remains a release check. Previously verified on 2026-12-05 against `57f31118` for fixed-column sync and `5b8c3cd2` for update clearing. Verification used local tests and Fable's read-only board metadata report. Hosted registration sync remains a [release check](../operations/coach-self-registration-deploy-runbook.md#10-release-the-v2-registration-form).
