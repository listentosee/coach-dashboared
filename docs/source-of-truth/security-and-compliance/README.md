# Security & Compliance

FERPA audit, data encryption posture, DPA tracking, third-party API compliance.

## Public student profile verification

Cloudflare Turnstile runs on the public student profile page when a visitor submits a profile update or requests a participation agreement. Cloudflare receives the visitor’s network address and browser signals when it runs the challenge. The form submits its student record fields to Coach Dashboard. The app’s validation request to Cloudflare sends the challenge token and the widget secret. [Cloudflare Turnstile](https://www.cloudflare.com/application-services/products/turnstile/)

## Files

| File | Purpose | Last verified |
|---|---|---|
| [ferpa-compliance-audit-2025.md](./ferpa-compliance-audit-2025.md) | FERPA controls inventory and audit findings | ✏️ 2026-12-18 — SkillBit disclosure purpose covers organization membership. 2026-12-14 — create-user payload marked retired. Updated 2026-05-03 (`c075303a`) — auth-helpers→ssr migration, 7-day token, status-updates section appended; SME review of remediation status still needed 2026-12-01: verified the current competitor write boundary and existing agreement restriction in local replay. 2026-12-01: linked the current application environment names. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-07 verified roster delegation and the reserved audit actions in disposable PostgreSQL and clarified the disclosure recording rule under §99.32(d). 2026-12-08: reserved server-written audit action names for the workload roles; survey rows keep answers only. |
| [codebase-db-review.md](./codebase-db-review.md) | Static review of the codebase + DB schema | ✏️ Updated 2026-05-03 (`c075303a`) — all 5 findings still hold; line numbers + schema-file path refreshed |
| [legal/dpa-tracking.md](./legal/dpa-tracking.md) | Data Processing Agreements with sub-processors | ⚠️ 2026-12-18 — organization add listed. 2026-12-14 — game platform data list updated for the SkillBit rewrite. Updated 2026-05-03 (`c075303a`) — Monday.com / MetaCTF confirmed active; flagged missing entries for SendGrid + Sentry; legal sign-off + DPA execution remain SME items. 2026-12-08: Sentry SDK wired with data collection off; production DSN set 2026-12-08 on Scott's ruling; source maps upload at build; DPA still to execute |
| [legal/database-encryption.md](./legal/database-encryption.md) | Database encryption-at-rest documentation | ⚠️ Updated 2026-05-03 (`c075303a`) — code-level claims (pgcrypto installed, no column-level encryption) confirmed; AWS RDS / KMS platform claims need compliance-officer re-verification |
| [legal/storage-encryption.md](./legal/storage-encryption.md) | Supabase Storage bucket encryption and access | ✏️ 2026-12-01 — Verified the coach-library session download and the five `team-images` admin routes on a verified session, in local tests and replay. Verified the message attachment expansion, legacy binding shape and contract enforcement. The team-image stages add verified-owner uploads, eight-hour app links, and restrictive Storage and pointer checks; local assertions and route checks passed, and hosted Storage API verification after expansion precedes contraction. The 2026-05-03 review documented `team-images` and `coach-library`, found no `temp` bucket in code, and flagged the platform encryption claims for compliance-officer re-verification. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). |

History: the MetaCTF API compliance certification, retired 2026-12-14 — docs/history/sot/metactf-api-compliance-certification.md#metactf-api-compliance-certification

**Last verified** on 2026-12-14 for the data sent to and received from SkillBit and MetaCTF; 2026-12-11 for the SkillBit launch and profile-link agreement disclosure rows; 2026-12-08 for reserved audit action names and the survey row clean-up; 2026-12-07 for the roster audit update. The local Turnstile profile form and server verification paths were checked on 2026-12-02.
