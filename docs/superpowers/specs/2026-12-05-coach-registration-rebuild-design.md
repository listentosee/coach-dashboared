# Coach Registration Rebuild (Fillout Parity + Monday Fix): Design

Status: draft for Scott's review, 2026-12-05.
Path: architectural (stored answers, emails, Monday columns).

## Authority

- 2026-12-05, Scott: "Now we need to use the same UI styling and turn to fixing the registration form with the original functionality shown in this folder." The folder is `docs/forms`.
- 2026-12-05, Scott: "Yes, include Monday" (PR #142 and the full column mapping are in scope).
- 2026-12-05, Scott: "Code config file" (season-specific text lives in code).
- 2026-12-05, Scott: "It only goes to someone designating that they need a scholarship." (scholarship email rule).
- 2026-12-05, Scott: "After verification" (emails and Monday run in the finish step).
- 2026-12-05, Scott: "Typed fields" (no school lookup).
- 2026-12-05, Scott approved the approach and design sections 1–3 in chat.
- Earlier: 2026-12-02 13:13 PST, Scott: "We will create these in our app instead of depending on them." (`post-lockdown-list.md` item 2).

## Source

`docs/forms/IE California Mayors Cyber Cup Coach Registration.json` is a Fillout export. On disk, it is untracked in git. Its parts:

- one form step with 40 widgets and an ending step;
- two calculations (`Full Name` and `Status`);
- four integrations: Monday `createRecord` on board `9846525471`, and three SendGrid `mail_raw` emails;
- one respondent notification (the summary email).

`workflows` is empty. Fillout widget ids are cited below so each rule can be traced to the export.

## Understanding

- **Goal:** the in-app form at `/auth/register` does what the Fillout form did: the same questions, the same show/hide logic, the same emails and the same Monday record. It stays inside the existing self-registration flow: verify the email, set a password, then finish.
- **Users:** new coaches registering for the season.
- **Success:**
  - A coach on each fee path (waived, payment, scholarship) completes registration.
  - The coach receives the summary email and the matching fee email. A verified delivery receipt suppresses that email on a later finish attempt.
  - Monday board `9846525471` holds one item per coach email with every mapped column filled.
- **Style:** the existing dark slate auth styling, using `components/ui` primitives.

## 1. The form

Order, labels and logic follow the export. "Shown when" restates Fillout's `hide_when` rules as positive conditions.

| # | Field | Fillout id | Required | Shown when |
|---|---|---|---|---|
| H | Header: event date, location, registration deadline, intro line (`i5sj…`) | — | — | always |
| 1 | First Name, Last Name | `qiDA…`, `9txo…` | yes | always |
| 2 | Coach Email | `esnX…` | yes | always |
| 3 | Coach Mobile Number | `eh61…` | no | always |
| 4 | Organization type: "CA Education Institution (In IE Region)" or "Other" | `pp9k…` | yes | always |
| 5a | School Name | `nJ3E` | yes | type = CA Education |
| 5b | School Address: street, city, state, zip (Fillout Address widget) | `vjeS…` | yes | type = CA Education |
| 5c | District | `uLfS…` | yes | type = CA Education |
| 5d | Region | `kckT…` | no | type = CA Education |
| 6a | Organization | `wA8t…` | yes | type = Other |
| 6b | Organization Mailing Street Address | `vVYu…` | yes | type = Other |
| 6c | City, Zip Code | `71oA…`, `73ru…` | yes | type = Other |
| 7 | Shipping for coins and awards: "Organization Address" or "Other" | `j8SD…` | yes | always |
| 7a | Alternate Address for Mailing (one free-text box) | `xdtF…` | yes | shipping = Other |
| 8 | Participated in a Mayors Cyber Cup before? Yes / No | `k7Kt…` | yes | always |
| 8a | Participation Years (multi-select, 2018–2025) | `ikTf` | no | participated = Yes |
| 9 | Coaching experience (nine checkboxes, at least one) | `iU3t…` | yes | always |
| 10 | Waiver paragraph (`83r4`) | — | — | always |
| 10a | All Students are Over 18 Years Old | `pj11` | no | always |
| 10b | "I have completed a Live Scan for the organization I coach for." | `oxve…` | no | 10a unchecked |
| 10c | "I have completed Mandated Reporter training within the past 2 years." | `9U63…` | no | 10a unchecked |
| 11 | Fee paragraph (`gpbh`) and Registration Fee Option (four options) | `5yR9…` | yes | always |
| 11a | Payment Choice: "Scholarship Requested (funds may not be available)" or "Payment of $500 per coach will be made to IECF" | `57a2…` | yes | fee ≠ waived |
| 11b | Scholarship Amount: $500 for 1 coach … $2,000 for 4 coaches | `of3w…` | yes | choice = Scholarship |
| 11c | Reason for needing a scholarship | `2daP…` | yes | choice = Scholarship |
| 11d | Other funding sources sought | `qpbR…` | yes | choice = Scholarship |
| 11e | Payment site paragraph with the IECF link (`1PUR…`) | — | — | choice = Payment |
| 12 | Comments | `rnMu…` | no | always |
| — | Turnstile, then submit | — | — | always |

Rules:

- `profiles.school_name` takes 5a or 6a, depending on the branch. Releases and MetaCTF already read this field.
- An answer in a hidden field is dropped before submit, and the server schema rejects it.
- Long answers (7a, 11c, 11d, 12) are capped at 1,000 characters each. Short text is capped at 200.
- Removed from today's form: the four-box alternate address. 7a replaces it.

## 2. Stored data

Signup transport is unchanged. `/api/auth/register` sends the answers in `signInWithOtp` `options.data`, and `handle_new_user()` copies them into `profiles`. The existing columns are kept:

- `first_name`, `last_name`, `mobile_number`, `school_name`, `organization_type`;
- `live_scan_completed`, `mandated_reporter_completed`;
- `registration_meta` (jsonb).

The existing `registration_meta` JSONB column takes the new keys. A separate forward migration scopes the activity-log access used for delivery receipts.

`registration_meta` contract (v2):

```ts
{
  version: 2,
  school?: { name, street, city, state, zip, district, region },   // CA Education branch
  organization?: { name, street, city, zip },                        // Other branch
  shipping_address_choice: 'Organization Address' | 'Other',
  alternate_address?: string,
  participated_before: boolean,
  participation_years?: string[],
  experience: string[],
  all_students_over_18: boolean,
  fee_option: string,
  payment_choice?: string,
  scholarship?: { amount, reason, other_funding },
  comments: string,
}
```

## 3. Season config

`lib/constants/registration-season.ts` holds the season's values. A small pull request changes it each season.

- **Event:** season year, event date, location, registration deadline.
- **Fee:** the fee amount and the fee and waiver paragraph text.
- **Payment:** the IECF payment URL and the payments contact.
- **Sender:** the address, display name and reply-to.
- **Admin contact:** the signature lines.
- **Emails:** the body text of the four emails.

## 4. The finish step (`POST /api/coaches/register`)

The step runs after the coach verifies their email and sets a password, as it does today. It runs only while `coach_registration_pending` is true. Order:

1. Profile update and game handle (unchanged).
2. **Monday upsert:**
   - Look up the item by email with `items_page_by_column_values` on the email text column `text_mkttf3pv`. On an exact miss, search only that Text column with `contains_text` and accept a match only after trimming and lowercasing the returned text (Fable answer 3). Use the first match and log only the count when a lookup path returns duplicates.
   - Then run `change_multiple_column_values`, or `create_item` with item name = full name.
   - Save the item id to `profiles.monday_coach_id`.
3. **MetaCTF** (unchanged).
4. **Emails**, sent through `sendEmailAlert`, which gains an optional `replyTo`:
   - The summary email goes to every registrant.
   - Exactly one fee email goes out, chosen by the fee path (below).
   - Before each email, the server checks for an `activity_logs` delivery receipt with the verified user's ID, action `coach_registration_email_sent` and metadata `{ kind }`. A successful send appends the receipt. The `coach_app` read policy is scoped to this action, and a restrictive INSERT policy reserves the action from signed-in clients.
   - This append-only design was approved by Scott in Fable answer 5. The SQL rolls out through the tracked migration and preview branch.
5. **Clear the user metadata:** once all steps succeed, `updateUserById` removes the registration keys from Auth `user_metadata`. Supabase puts `user_metadata` in the access token, and the profile now holds the answers. Auth Admin merges metadata updates and removes individual keys sent as `null`. Other metadata keys are preserved.
6. `coach_registration_pending` becomes false only when Monday, MetaCTF (when enabled) and every email have succeeded.

### Monday column map

Monday column map for board `9846525471`, based on the export's `writeQuery.config.mappings` and confirmed by Fable's read-only board metadata report. Scott approved the address correction in `docs/superpowers/codex/coachreg2-columns-approval.md` (C1).

| Column id | Value | Format |
|---|---|---|
| item name | Full name | `create_item(item_name)` |
| `text_mktt5k6q` / `text_mktt59zh` | First / Last Name | string |
| `text_mkttf3pv` | Email | string (text column) |
| `phone` | Mobile, as E.164 `+1…` | `{ phone, countryShortName: "US" }` |
| `text_mkttvm6j` | School Name (CA Education) | string |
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

Mapping decisions:

- `create_labels_if_missing` is not used, so labels must already exist on the board.
- Empty values are omitted on create and cleared on update (Scott, 2026-12-05).
- The column ids are fixed constants. The title-based `MondayBoardMapper` lookup is no longer used for the coach upsert.
- Not written:
  - `board_relation_mktt2wjr`: the source school picker was always hidden, so this column was always empty.
  - District: the original mapping had no column for it. It stays in `registration_meta`.
  - Division: the original form has no Division field.
- The pinned `API-Version` moves from `2024-01` to `2026-10`, the Current version as of the 2026-12-04 versioning page.
- PR #142's failure detail comes in with this work: the operation, column id, column type and validation code, never the value. PR #142 is then closed as superseded.

### Emails

| Kind | Sent when | Subject (from export) |
|---|---|---|
| `summary` | always | Thank you for completing "IE California Mayors Cyber Cup Coach's Registration" |
| `fee_waived` | fee option = K-12 public school in Inland Empire (fee waived) | Registration Confirmation |
| `payment` | payment choice = Payment | Mayors Cup Registration |
| `scholarship` | payment choice = Scholarship | Mayors Cup Scholarship Request Received |

Email content and handling:

- **Bodies** are ported from the export into the season config, with every coach-supplied value HTML-escaped.
- **Summary email:**
  - It lists the coach's answers.
  - The export's lines for Division, Number of Teams, Number of Players and "Team over 18" are dropped. They point at widgets that no longer exist in the form.
- **Payment subject:** in the export it ends with an unresolved reference, so it ends at "Registration".
- **Sender:** "IE Mayors Cyber Cup Administrator" `<cyber@syned.org>`, with reply-to `cyber@syned.org`.

## 5. States and failure paths

| State | Meaning | Next |
|---|---|---|
| `submitted` | The Auth user exists and is unconfirmed. The profile has pending and must-change-password set. | The coach opens the verification link. |
| `verified` | The email is confirmed and the password is not set yet. | Set the password. |
| `finishing` | The password is set and pending is still true. | Run the finish step. |
| `finished` | Pending is false and the user metadata is cleared. | none |

Each finish step is independent and retried on the next finish attempt:

- **Monday:** keyed by email, so a retry finds the item it created.
- **Emails:** the next attempt skips each email with a delivery receipt. A failed send produces no receipt. A receipt lookup failure stops sending, and a receipt write failure keeps the registration pending.
- **Concurrency and interruptions:** concurrent calls can both pass the receipt check. A process interruption after SendGrid accepts a message and before the receipt is inserted can also resend that message. Scott accepted the send-to-receipt gap in Fable answer 5.

Further rules:

- Logs carry reason codes only, never names, emails or answers.
- The existing gap where a reset before finishing never runs the finish step (`post-lockdown-list.md` item 4) is out of scope.

## Prior Art and Sanctioned Primitives

Capabilities audited:

- conditional form and validation;
- signup transport and storage;
- Monday item lookup and upsert;
- Monday column formats and API version;
- email sending;
- token-size hygiene;
- season configuration.

Leveraged components: React Hook Form, Zod, Supabase Auth, Monday GraphQL API, SendGrid v3.

- **React Hook Form + Zod:**
  - Official docs: https://react-hook-form.com/docs/useform/watch and https://zod.dev.
  - Sanctioned primitive: `watch` for visibility, and `superRefine` for conditional requirements.
  - Repository precedent: `app/auth/register/page.tsx`, `lib/validation/coach-registration.ts`.
  - Deviation: none.
- **Supabase Auth:**
  - Official docs: https://supabase.com/docs/guides/auth/managing-user-data and https://supabase.com/docs/guides/auth/jwt-fields (`user_metadata` is an optional JWT claim and is user-editable).
  - Sanctioned primitives: signup `options.data`, then Admin `updateUserById` to clear it.
  - Repository precedent: `app/api/auth/register/route.ts`, `lib/supabase/auth-admin.ts`.
  - Deviation: none. Finish-step authorization reads `profiles`, never `user_metadata`.
- **Monday GraphQL API:**
  - Official docs (read 2026-12-05):
    - https://developer.monday.com/api-reference/reference/items-page-by-column-values (supports text columns, matching the whole value case-insensitively);
    - the column pages for text, phone, checkbox and dropdown, with the formats in the table above;
    - https://developer.monday.com/api-reference/docs/errors (`ColumnValueException` means incorrect column value formatting);
    - https://developer.monday.com/api-reference/docs/api-versioning (2026-10 is Current, 2026-07 is Maintenance).
  - Sanctioned primitives: `items_page_by_column_values`, `create_item`, `change_multiple_column_values`, and column values keyed by column id.
  - Repository precedent: `lib/integrations/monday.ts`.
  - Deviation: the current client looks up columns by title and reads `EmailValue`. Both are replaced, because the board's email column appears to be a text column.
- **SendGrid v3:**
  - Official docs: https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send.
  - Sanctioned primitive: `POST /v3/mail/send` with `reply_to`.
  - Repository precedent: `lib/integrations/sendgrid/send-email-alert.ts`.
  - Deviation: none. An optional `replyTo` input is added.
- **Repository primitives:**
  - `activity_logs` for email claims;
  - `lib/constants/` for configuration;
  - `components/ui` for the form.

Custom mechanisms approved: none.

## Source-of-Truth Impact

- **Canonical documents consulted:**
  - `architecture/authentication-standards.md` ("Coach registration and password reset", "Bot protection");
  - `features/coach-email-notification-spec.md` ("Email sender");
  - `operations/coach-self-registration-deploy-runbook.md`;
  - `security-and-compliance/legal/dpa-tracking.md` (Monday);
  - `integrations/README.md`.
- **Binding invariants:**
  - Turnstile is required on public forms, and a token is single-use.
  - `must_change_password` and `coach_registration_pending` are server-owned.
  - Finalization requires the verified Auth user.
  - `profiles.monday_coach_id` is protected.
  - Monday upserts go by verified email.
  - No PII appears in logs.
  - Student PII never flows to Monday.
- **Conflicts discovered:**
  - The original emails disagree about community colleges. The payment email lists IE community colleges as fee-free, but the scholarship email and the fee options charge them. Fixing that text is Scott's call; the bodies are ported unchanged into the season config.
  - Fillout created a new Monday item on every submission. The SOT says the app upserts by email, and that rule is kept.
- **Required documentation updates (same PR):**
  - `authentication-standards.md` §"Self-service registration": the steps, emails, metadata clearing and pending rule.
  - `coach-email-notification-spec.md`: a registration emails section.
  - `integrations/README.md`: a Monday row, or a new `monday-integration.md` for the board, column map and version.
  - `coach-self-registration-deploy-runbook.md`: the live checks.
  - The bucket README rows and `Last verified` footers.
  - `docs/superpowers/codex/post-lockdown-list.md`: items 2 (registration form) and 3 (Monday) marked done.

## 6. Testing and verification

- **Unit tests:**
  - every show/hide rule in the schema;
  - hidden answers rejected by the server schema;
  - the length caps;
  - one page test per branch.
- **Monday:**
  - exact column JSON for each type;
  - the lookup query;
  - the version header;
  - the failure detail carries no values.
- **Finish step:**
  - each email kind is chosen correctly and recorded after acceptance;
  - a retry after a partial failure sends only the missing email;
  - pending stays true on any failure;
  - the user metadata is cleared only on success.
  - the preview assertion proves server receipt access and the client insert restriction.
- **Before merge:**
  - A read-only Monday `boards { columns { id title type settings } }` query on a preview deploy. It confirms every mapped column's type and the dropdown labels, which settles the email-column hypothesis.
  - Confirm that `cyber@syned.org` is a verified SendGrid sender (owner check).
- **After merge:** Scott runs one real registration on each fee path, matching the rule to verify once at the end.

## Out of scope

- A CDE school lookup.
- An admin settings page.
- The reset-before-finish gap.
- The other three Fillout forms.
- Payment processing: the original links out to IECF.
- Committing the Fillout export. It stays local unless Scott asks.
