# Integrations

External system contracts — game platform (MetaCTF, NICE), Zoho Sign, SSO partners.

## Files

| File | Purpose | Last verified |
|---|---|---|
| [game-platform-integration.md](./game-platform-integration.md) | SkillBit sign-in and Coach Dashboard ↔ MetaCTF integration | 2026-12-05 — Roster sign-in pending moved onto the status pill; Enter the game in the Competitors toolbar. 2026-12-01 — Verified owned-session onboarding, team handoffs, worker disclosure, game activity scoping, and the verified admin roster session on local fixtures. Earlier verification 2026-05-03 (`5b49f3ef`). 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-03 B7c verified owner-scoped team sync and the JSON envelope locally. 2026-12-05 (`1e27069d`) verified the competitor onboarding skip and handle and SAML behavior locally. Hosted JIT acceptance is pending. ✏️ 2026-12-05 — Work Based Learning Hours page: toolbar and estimation-rule tooltips. 2026-12-05: coach registration no longer provisions MetaCTF. |
| [game-platform-report-card-spec.md](./game-platform-report-card-spec.md) | Per-competitor report card feature spec | 2026-12-01 — Game activity binding and report access verified locally. Earlier verification 2026-05-03 (`5b49f3ef`). 2026-12-03 B7c verified the JSON response envelope and PDF contract locally. |
| [nice-framework-integration-lite.md](./nice-framework-integration-lite.md) | NIST NICE Framework reference lookup and admin statistics | 2026-12-01 — Verified the statistics session read locally. Broader lookup and seed behavior was verified 2026-05-03 at `5b49f3ef`. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-03 B7b verified the seed limits and stats and seed envelopes locally. |
| [zoho-sign-integration.md](./zoho-sign-integration.md) | Zoho Sign agreements/release-form integration | 2026-05-03 (`5b49f3ef`) 2026-12-01: verified the consent-field ownership contract in local replay. 2026-12-01: updated the current application environment names. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-03 verified the parent-probe sender contract locally. 2026-12-03 B7c verified the dashboard response contracts and signed webhook schema locally. 2026-12-03 B7d verified the profile error envelope and SendGrid event validation. |
| [zoho-manual-completion-coding-spec.md](./zoho-manual-completion-coding-spec.md) | Print-and-sign manual completion path | 2026-05-03 (`5b49f3ef`) 2026-12-03 B7c verified the multipart schema and dashboard response envelope. |
| [sso-partner-integration.md](./sso-partner-integration.md) | CyberNuggets HMAC, SkillBit SAML, and the MetaCTF HS256 retirement gate | 2026-05-03 (`5b49f3ef`) 2026-12-05 (`1e27069d`) verified generated-certificate SAML signing and Vault ACL with local fixtures. Hosted SkillBit checks remain pending. |
| [monday-integration.md](./monday-integration.md) | Coach registration board, fixed columns, and email-based upsert | 2026-12-05 (`5b8c3cd2`) verified locally. Hosted sync is pending. 2026-12-05 verified the public CA school lookup and Connect Boards payload locally. |

## Phase 2 reconciliation notes

- The full-scope NICE Framework design (extra reference tables for tasks, junction tables, structured `nice_work_roles[]` column on challenge solves, dedicated service/RPCs for analytics) was never built. It has been moved out of SOT to [`docs/game-platform/historical-nice-full-design.md`](../../game-platform/historical-nice-full-design.md) for future reference. The shipped LITE integration above is the canonical source of truth.
- See the [partner SSO guide](./sso-partner-integration.md#skillbit-saml-launch) for SkillBit SAML and the hosted gate before retirement of the legacy MetaCTF HS256 route.
