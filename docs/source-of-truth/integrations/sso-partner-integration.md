## Partner Integration Notes

The CyberNuggets flow uses a partner HMAC. Student Identity Phase 1 adds outbound SAML for SkillBit. The legacy MetaCTF HS256 route remains available until the hosted SkillBit checks pass. [CyberNuggets route](../../../app/api/cybernuggets/sso/route.ts) · [SkillBit launch route](../../../app/api/game-platform/saml/launch/route.ts) · [Legacy MetaCTF route](../../../app/api/metactf/sso/route.ts)

## CyberNuggets partner SSO

Partner app IDs and shared secrets are issued out of band for each partner. Keep live credentials in the partner secret store.

**Overview**

- SSO entry point: `https://nuggets.cyber-guild.org/auth/partner-sso`
- Required query params: `email`, `name`, `partnerAppId`, `ts` (seconds), `sig`
- Optional query params: `redirect` (relative path or pre-approved origin)
- Signature algorithm: HMAC-SHA256 on canonical string `email|name|partnerAppId|ts|redirect` (empty string if redirect omitted), output encoded with Base64URL (no padding)

### **Implementing the Request**

1. Obtain partner app ID and shared secret from CyberNuggets admin (rotate via SSO Management UI). Credentials are issued per partner and must not be checked into source control or shared in docs — the live values for each partner live in the CyberNuggets SSO Management UI and the partner's own secret store.
2. Generate payload, normalising email to lowercase, trimming inputs, ensuring `ts` is current unix timestamp (within ±5 minutes).
3. Construct canonical string in the exact order, using `''` when redirect omitted.
4. Compute `sig = base64urlencode(hmac_sha256(canonicalString, secret))`.
5. Redirect user’s browser to `/auth/partner-sso?...` with all values URL-encoded.

### **Application Configuration (Coaches Dashboard)**

- Set `CYBERNUGGETS_PARTNER_APP_ID` and `CYBERNUGGETS_PARTNER_SECRET` in the runtime environment; these are required for `/api/cybernuggets/sso` to mint signed URLs. The live values are issued to this app via CyberNuggets SSO Management — do not commit them.
- Optional overrides:
	- `CYBERNUGGETS_SSO_BASE_URL` (defaults to `https://nuggets.cyber-guild.org`).
	- `CYBERNUGGETS_ALLOWED_REDIRECT_ORIGINS` (comma-delimited list; required before allowing absolute `redirect` values).
- The Coaches Tools sidebar button now calls `/api/cybernuggets/sso` to open CyberNuggets in a new tab via SSO once the env vars are present.

### **TypeScript Example**
```ts

import { createHmac } from 'crypto';

function toBase64Url(buffer: Buffer) {
  return buffer.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function buildPartnerSsoUrl({
  supabaseHost,
  email,
  name,
  partnerAppId,
  redirect,
  secret,
}: {
  supabaseHost: string;
  email: string;
  name: string;
  partnerAppId: string;
  redirect?: string;
  secret: string;
}) {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedName = name.trim();
  const redirectValue = redirect ? redirect.trim() : '';
  const ts = Math.floor(Date.now() / 1000);
  const canonical = [normalizedEmail, normalizedName, partnerAppId, ts, redirectValue].join('|');
  const sig = toBase64Url(createHmac('sha256', secret).update(canonical, 'utf8').digest());
  const params = new URLSearchParams({
    email: normalizedEmail,
    name: normalizedName,
    partnerAppId,
    ts: ts.toString(),
    sig,
  });
  if (redirectValue) params.set('redirect', redirectValue);
  return `${supabaseHost}/auth/partner-sso?${params.toString()}`;
}

```

### **Python Example**
```python
import base64
import hashlib
import hmac
import time
from urllib.parse import urlencode

def base64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip('=')

def build_partner_sso_url(host, email, name, partner_app_id, secret, redirect=None):
    normalized_email = email.strip().lower()
    normalized_name = name.strip()
    redirect_value = redirect.strip() if redirect else ''
    ts = int(time.time())
    canonical = '|'.join([normalized_email, normalized_name, partner_app_id, str(ts), redirect_value])
    sig = base64url(hmac.new(secret.encode(), canonical.encode(), hashlib.sha256).digest())
    params = {
        'email': normalized_email,
        'name': normalized_name,
        'partnerAppId': partner_app_id,
        'ts': str(ts),
        'sig': sig,
    }
    if redirect_value:
        params['redirect'] = redirect_value
    return f"{host}/auth/partner-sso?{urlencode(params)}"
```

### **Rotation & Revocation**
- Admins rotate secrets in the CyberNuggets SSO Management UI; partners must update their stored secret immediately to avoid authentication failures.
- Deleting a partner revokes access instantly; attempted SSO hand-offs respond with `401`.
- Legacy environment variables (`PARTNER_SSO_SHARED_SECRET`, `PARTNER_SSO_ALLOWED_APPS`) remain as fallback while partners transition, but will be phased out once all partners move to per-app keys.

### **Error Handling Tips**
- `400` errors indicate malformed payloads (missing params, invalid signature encoding, invalid redirect).
- `401` errors mean the partner app ID is not recognised or the signature doesn’t match (possibly skewed timestamp or rotated secret).
- Include server-side logs on the partner app to capture the exact URL sent; compare against CyberNuggets `system_log` entries (`partner_sso.*` events) to troubleshoot.

## SkillBit SAML launch

**Enter the game** links to `GET /api/game-platform/saml/launch` on the student and coach dashboards and opens it in a new tab, so the dashboard keeps its place. The route verifies the caller. A student is resolved through their Auth UUID and needs an approved coach, a completed profile, an active competitor record (`is_active` is not false) and a game handle. Because the control is a page link, every refusal renders a short no-store HTML page with the same status code (401 signed out, linking to sign-in; 401 unapproved coach; 403 role mismatch, pending profile or deactivated competitor; 409 no handle; 503 unavailable signing key; 500) and a link back to the dashboard. Each refusal other than a signed-out visit or an unapproved coach (which the approval gate audits) sends a `SkillBit launch refused` Sentry event tagged with the reason and workload role, with no personal data (2026-12-11). The central session client allocates missing handles as `coach_app` for coaches and `coach_admin` for administrators, following Scott's 2026-12-05 ruling. The latter role reserves handles through the forward migration's registry grants. [Student dashboard](../features/student-dashboard.md) · [Game launch control](../../../components/student/enter-game-button.tsx) · [Launch route](../../../app/api/game-platform/saml/launch/route.ts) · [Administrator registry migration](../../../supabase/migrations/20261205120700_admin_game_handles.sql)

| Value | Checked-in configuration |
|---|---|
| IdP entity ID | `https://coach.cyber-guild.org/saml/idp` |
| IdP launch URL | `https://coach.cyber-guild.org/api/game-platform/saml/launch` |
| SkillBit SP entity ID | `https://app.metactf.com/` |
| Assertion consumer service | `https://app.metactf.com/saml/module.php/saml/sp/saml2-acs.php/iesyned-g7wq1k` |
| RelayState | `https://app.metactf.com/authroute.php?p=iesyned-g7wq1k` |

The service provider values above come from the single checked-in configuration. Confirm the ACS, audience and RelayState for the SkillBit Labs test organization before the hosted check. The launch sends a signed, IdP-initiated response even when SkillBit directs the browser there for an SP-initiated sign-in. The test organization must accept that response in both flows before retirement of the legacy entry point. [SAML constants](../../../lib/integrations/game-platform/saml/constants.ts) · [Launch route](../../../app/api/game-platform/saml/launch/route.ts) · [Phase 1 release checks](../../superpowers/plans/2026-12-05-student-identity-phase1.md#release-check-after-all-tasks-merge-production)

The server signs the SAML Response with RSA-SHA256. The assertion sends the real first name, or the handle when the first name is blank, the handle as last name, the synthetic handle email as email and NameID, and the existing competitor or profile UUID as `syned_user_id`. The assertion expires after five minutes. The no-store HTML response posts the base64 assertion and RelayState to the fixed ACS. Its nonce restricts the submission script and CSP constrains the form to the ACS origin. Each launch writes a `game_platform_saml_launch` audit row with the workload role in `metadata`: a coach or administrator row carries `user_id` and the `coach_profile` entity; a student row carries the `competitor` entity, because `activity_logs.user_id` references `profiles` and students have no profile row (2026-12-11). A student launch also writes a `data_disclosed_game_platform` row so it appears in the FERPA disclosure log (2026-12-11); since 2026-12-18 its purpose also covers membership in the program's SkillBit organization. If the launch row cannot be written, the game still opens and Sentry receives "SkillBit launch record not written" with the role only: without the row, the score sync will not add the student to the organization. [Response builder and signer](../../../lib/integrations/game-platform/saml/response.ts) · [Launch route](../../../app/api/game-platform/saml/launch/route.ts)

### Key custody and rotation

The deployment owner generates the signing pair locally and stores it in Supabase Vault as `GAME_PLATFORM_SAML_PRIVATE_KEY` and `GAME_PLATFORM_SAML_CERTIFICATE`. The named readers admit `coach_app`, `coach_admin` and `coach_student`. Keep signing material out of source control, chat and logs. `GET /api/game-platform/saml/metadata` is administrator-only and serves the public X.509 certificate, the IdP entity ID and the canonical launch URL for the HTTP-Redirect binding only. The launch route answers GET alone, and the `SameSite=Lax` session cookie does not travel on a cross-site POST, so the metadata advertises no HTTP-POST binding (2026-12-09). [Vault reader manifest](../../../deploy/db-roles/vault-readers.json) · [Reader migration](../../../supabase/migrations/20261205120400_saml_vault_readers.sql) · [Metadata route](../../../app/api/game-platform/saml/metadata/route.ts)

For rotation, generate the replacement pair and give SkillBit the public certificate. Replace both Vault values after SkillBit confirms the new certificate, then verify the metadata and the test-organization sign-in. A missing or inaccessible Vault value causes a generic 503 from the launch route. Keep the old MetaCTF HS256 route, its reader and Vault entry in service until the hosted SkillBit checks pass. Retire that route and `GAME_PLATFORM_SSO_KEY` in the separate release change. [Key custody and retirement plan](../../superpowers/specs/2026-12-04-student-identity-saml-dashboard-design.md#54-key-custody) · [Launch route](../../../app/api/game-platform/saml/launch/route.ts) · [Legacy route](../../../app/api/metactf/sso/route.ts)

---

**CyberNuggets verification, 2026-05-03 (`5b49f3ef`):** Verified that `/api/cybernuggets/sso` reads `CYBERNUGGETS_PARTNER_APP_ID`, `CYBERNUGGETS_PARTNER_SECRET`, optional `CYBERNUGGETS_SSO_BASE_URL`, and optional `CYBERNUGGETS_ALLOWED_REDIRECT_ORIGINS`, then signs the canonical string with HMAC-SHA256 and Base64URL-encodes (no padding). Auth is via `createServerClient().auth.getUser()` — matches Authentication Standards. **Security cleanup:** redacted the previously checked-in CyberNuggets shared secret from the doc; rotate that secret and notify any partner that received the prior value.


**Last verified:** 2026-12-18 for the launch-record alert and the wider disclosure purpose, in the route test. 2026-12-11 for the student launch disclosure row, in the route test. 2026-12-11 for the new-tab launch, in the Enter the game button test. 2026-12-11 in production: after SkillBit loaded the IdP configuration, a coach and the synthetic test student each launched from their dashboards and landed signed in on the SkillBit dashboard (the student's account was created just in time). Launch refusal pages, audit attribution, the blank first-name fallback and the deactivated-competitor block were verified in route tests and the `is_active` grant on a local migration replay. 2026-12-09 for the Redirect-only IdP metadata, in the metadata route test. 2026-12-05 against Phase 1 baseline `a9c4562c` and the subsequent administrator-role migration. SAML route tests generated a signing pair at runtime and verified the emitted signature. The Vault ACL was verified on disposable PostgreSQL. HS256 retirement remains release work.
