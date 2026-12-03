# Security & Compliance

FERPA audit, data encryption posture, DPA tracking, third-party API compliance.

## Public student profile verification

Cloudflare Turnstile runs on the public student profile page when a visitor submits a profile update or requests a participation agreement. Cloudflare receives the visitor’s network address and browser signals when it runs the challenge. The form submits its student record fields to Coach Dashboard. The app’s validation request to Cloudflare sends the challenge token and the widget secret. [Cloudflare Turnstile](https://www.cloudflare.com/application-services/products/turnstile/)

## Files

| File | Purpose | Last verified |
|---|---|---|
| [ferpa-compliance-audit-2025.md](./ferpa-compliance-audit-2025.md) | FERPA controls inventory and audit findings | ✏️ Updated 2026-05-03 (`c075303a`) — auth-helpers→ssr migration, 7-day token, status-updates section appended; SME review of remediation status still needed 2026-12-01: verified the current competitor write boundary and existing agreement restriction in local replay. 2026-12-01: linked the current application environment names. B3p verified the twelve-field profile GET and its no-store response. B3q verified the scoped profile save and worker disclosure attribution. B3r verified the private participation reservation and bounded provider projection. B3u verified Zoho callback admission and the claimed worker’s atomic signed-agreement audit. |
| [codebase-db-review.md](./codebase-db-review.md) | Static review of the codebase + DB schema | ✏️ Updated 2026-05-03 (`c075303a`) — all 5 findings still hold; line numbers + schema-file path refreshed |
| [metactf-api-compliance-certification.md](./metactf-api-compliance-certification.md) | MetaCTF API compliance attestation | ✏️ Updated 2026-05-03 (`c075303a`) — 9 functional endpoints re-verified; corrected `GET /` row (no client method) |
| [legal/dpa-tracking.md](./legal/dpa-tracking.md) | Data Processing Agreements with sub-processors | ⚠️ Updated 2026-05-03 (`c075303a`) — Monday.com / MetaCTF confirmed active; flagged missing entries for SendGrid + Sentry; legal sign-off + DPA execution remain SME items |
| [legal/database-encryption.md](./legal/database-encryption.md) | Database encryption-at-rest documentation | ⚠️ Updated 2026-05-03 (`c075303a`) — code-level claims (pgcrypto installed, no column-level encryption) confirmed; AWS RDS / KMS platform claims need compliance-officer re-verification |
| [legal/storage-encryption.md](./legal/storage-encryption.md) | Supabase Storage bucket encryption and access | ✏️ 2026-12-01 — Verified the coach-library session download and the five `team-images` admin routes on a verified session, in local tests and replay. Verified the message attachment expansion, legacy binding shape and contract enforcement. The team-image stages add verified-owner uploads, eight-hour app links, and restrictive Storage and pointer checks; local assertions and route checks passed, and hosted Storage API verification after expansion precedes contraction. The 2026-05-03 review documented `team-images` and `coach-library`, found no `temp` bucket in code, and flagged the platform encryption claims for compliance-officer re-verification. B3u verified fresh creation of the private signatures bucket and the insert-only policy for a live claimed Zoho reservation. |

**Last verified** on 2026-12-02 against the local Turnstile profile form and server verification paths.
