# Architecture

System-shape documentation — how the app is structured. Update or add when the system's architecture changes.

## Files

| File | Purpose | Last verified |
|---|---|---|
| [authentication-standards.md](./authentication-standards.md) | Server, client, and middleware authentication, public caller checks, and coach registration and recovery | ✏️ 2026-12-01 — Added caller checks for release downloads, report-card PDFs, email validation, and the cron worker. Documents public route gates, the server-only agreement write boundary, profile removal through the server Auth path, and the verified admin session for team-image metadata. Operator game-platform sync accepts the internal secret. 2026-12-01: updated the application environment names and verified the server session lint patterns. 2026-12-02 checked email confirmation, legacy returns, and sign-in error feedback locally. |
| [coaches-dashboard-architecture.md](./coaches-dashboard-architecture.md) | Whole-system architecture and component map | ✏️ 2026-12-01 — Documents the verified admin session for the activity log, school geography, certificate audits and survey reads. Registration and Monday synchronization were verified on 2026-12-01. The broader component map was verified 2026-05-03 at `1c60208a`. 2026-12-01: updated the current application environment names. |
| [messaging-architecture.md](./messaging-architecture.md) | Messaging system architecture and competitor announcement drafts | ✏️ 2026-12-01 — Verified sender identity enforcement, admin-session draft reads and their database authorization boundaries, plus the message attachment expansion and the enforced membership boundary (contract). Broader messaging architecture verified 2026-05-03 at `1c60208a`. |
| [messaging-interface.md](./messaging-interface.md) | Coach-facing messaging UI specification | ✏️ 2026-12-01 — Messaging database functions now bind the account id to the signed-in caller; directory endpoints require a session. Interface review as verified 2026-05-03 against `1c60208a`. |
| [messaging-archive-use-cases.md](./messaging-archive-use-cases.md) | Archive behavior — current and proposed use cases | ✏️ Updated 2026-05-03 against `1c60208a` — reframed "Current vs Proposed" to "Prior vs Current"; the proposed design is now production. Fixed the flag SQL (uses `message_user_state.flagged`, not a separate table) and Scenario 2 (conversation archive is derived, not written to `conversation_members.archived_at`). Open follow-up: cleanup of legacy `archived_messages` table |
