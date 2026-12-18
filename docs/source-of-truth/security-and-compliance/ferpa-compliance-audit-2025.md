# FERPA COMPLIANCE AUDIT REPORT
## Coach Dashboard - Educational Cybersecurity Competition Platform

**Audit Date:** October 5, 2025
**Auditor:** Claude (AI Security Analyst)
**Platform:** Next.js 14 / Supabase / PostgreSQL
**Scope:** Full-stack web application for managing student cybersecurity competitors

> **Verification Note (2026-05-03):** This audit captures the platform as of October 2025. Several findings have been at least partially remediated since (see "Status Updates Since 2025-10-05" near the end of the doc). The platform is now Next.js 15.5; auth was migrated from `@supabase/auth-helpers-nextjs` to `@supabase/ssr` in PR #96 on 2026-05-03; legacy Supabase JWT keys were revoked the same day. PII-redacting `lib/logging/safe-logger.ts` now exists. Section 9's "no security headers" finding still stands. Section 1's "30-day token expiration" claim is incorrect — the trigger sets 7 days. The findings, severity ratings, and recommendations below are otherwise still substantively accurate as a snapshot of the historical posture.

---

## EXECUTIVE SUMMARY

This audit assessed the FERPA compliance posture of a coach dashboard application that manages personally identifiable information (PII) and educational records for K-12 and college cybersecurity competition participants. The system handles sensitive data including student names, emails, demographic information, grade levels, parental contact information, and performance metrics from an educational gaming platform.

**Overall Compliance Rating:** **PARTIALLY COMPLIANT** ⚠️

### Key Findings:
- ✅ **Strong database-level access controls** with comprehensive RLS policies
- ✅ **FERPA-compliant messaging system** with per-user privacy isolation
- ✅ **Secure tokenized profile update mechanism** for students
- ✅ **Parent/guardian consent workflow** for minors
- ⚠️ **Missing encryption at rest** for sensitive database columns
- ⚠️ **Inadequate audit logging** across critical operations
- ⚠️ **No security headers** configuration
- ⚠️ **Insufficient data retention policies**
- ❌ **No hard delete capability** - only soft deletes via `is_active` flag
- ❌ **PII exposure risks** in error messages and console logs

### Priority Recommendations:
1. **CRITICAL:** Implement column-level encryption for PII fields
2. **CRITICAL:** Remove PII from error messages and logging
3. **HIGH:** Implement comprehensive audit trail for all data access
4. **HIGH:** Configure security headers (CSP, HSTS, X-Frame-Options)
5. **HIGH:** Establish data retention and deletion policies

---

## METHODOLOGY

This audit examined:
- Database schema and Row-Level Security (RLS) policies (5 migration files)
- Authentication and authorization mechanisms (3 files)
- PII collection and handling workflows (3 forms, 2 API routes)
- Third-party integrations (Monday.com, Zoho Sign, Game Platform - 9 files)
- Messaging system architecture (1 migration, 2 components)
- Bulk import validation (2 files)
- Error handling and logging patterns (40+ API routes)
- Access control middleware (1 file)

**Testing Approach:** Static code analysis, schema review, data flow tracing

---

## DETAILED FINDINGS

### 1. DATABASE SCHEMA & RLS POLICIES

**Current competitor write boundary (2026-12-01).** The verified owning coach or administrator in an authorized acting-coach context can create and edit ordinary roster fields. Consent dates, derived status, the game-platform identifier, guardian verification fields, profile-link tokens and expiry, and existing ownership are controlled by the workflow. The database rejects direct changes to these values from a human session and derives status when eligible profile inputs change. An admitted guardian address change clears verification when the normalized address has changed. The scoped profile-link rotation function rechecks owner or authorized admin context and creates a seven-day link. Verified provider routes and workers keep their managed write paths.

The historical grant and trigger findings below predate `20261201201400_guard_competitor_server_owned_writes.sql`. The existing agreement direct-write restriction and RLS-scoped read remain in effect. Direct competitor deletion, local active-state behavior and authorized season archive retain their existing contracts.

#### Current Implementation

The application uses **PostgreSQL with Supabase** and implements comprehensive Row-Level Security:

**Core Tables:**
- `competitors` - Student PII (name, email, demographics, grade, parent info)
- `profiles` - Coach user accounts
- `teams` - Team rosters
- `messages` - Internal messaging
- `agreements` - Zoho Sign release forms
- `activity_logs` - Partial audit trail
- `message_user_state` - FERPA-compliant per-user message flags/archives

**RLS Policies Reviewed:**

```sql
-- scripts/fix_admin_rls_policies.sql
CREATE POLICY "coaches_can_view_own_competitors"
  ON "public"."competitors"
  FOR SELECT USING (coach_id = auth.uid());

CREATE POLICY "admins_can_view_all_competitors"
  ON "public"."competitors"
  FOR SELECT USING (is_admin_user());
```

**Token-Based Student Access:**
```sql
-- scripts/add_missing_rls_policies.sql
CREATE POLICY "Competitors can read own profile with token"
  ON "public"."competitors"
  FOR SELECT TO "authenticated"
  USING (
    "profile_update_token" IS NOT NULL
    AND "profile_update_token_expires" > NOW()
  );
```

**FERPA-Compliant Messaging:**
```sql
-- supabase/migrations/20250105_ferpa_compliant_message_state.sql
CREATE TABLE message_user_state (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  flagged BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ,
  UNIQUE(user_id, message_id)
);
```

**Database Encryption Status:**
```sql
-- docs/database/db_schema_dump.sql (line 41)
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";
```
⚠️ Extension installed but **NOT used** for column-level encryption.

#### FERPA Requirements

FERPA mandates:
- **Access Control:** Only authorized school officials with legitimate educational interest may access education records (§99.31)
- **Consent:** Written consent required for disclosure except in specific circumstances (§99.30)
- **Security Safeguards:** Reasonable methods to protect personally identifiable information (§99.31(a)(1)(i)(B))
- **Disclosure recording.** Section 99.32(a) requires records of covered requests and disclosures. Section 99.32(d)(2) excepts requests from and disclosures to qualifying school officials. [34 CFR §99.32](https://www.ecfr.gov/current/title-34/subtitle-A/part-99/subpart-D/section-99.32) · [34 CFR §99.31(a)(1)](https://www.ecfr.gov/current/title-34/subtitle-A/part-99/subpart-D/section-99.31)
- **Encryption:** Not explicitly required by statute but strongly recommended by NIST 800-171 for CUI (PII)

#### Compliance Status: ⚠️ **PARTIALLY COMPLIANT**

#### Strengths:
✅ **Excellent RLS implementation** - Multi-layered policies isolate coach data
✅ **Tokenized student access** - Time-limited, secure profile update mechanism
✅ **Proper CASCADE deletes** - Foreign key relationships prevent orphaned records
✅ **FERPA-compliant messaging** - Per-user privacy with `message_user_state` table
✅ **Admin audit helper** - `is_admin_user()` function for clean policy checks

#### Vulnerabilities/Gaps:

❌ **No encryption at rest** for PII columns:
- `competitors.email_personal`, `email_school`, `parent_email` stored in plaintext
- `competitors.first_name`, `last_name`, `parent_name` unencrypted
- `competitors.gender`, `race`, `ethnicity` (sensitive demographics) unencrypted

❌ **Insufficient CASCADE policies:**
- `agreements` table has `ON DELETE CASCADE` but retains `signed_pdf_path` in storage
- No automatic cleanup of Supabase Storage files when records deleted

⚠️ **Soft delete only:**
```sql
"is_active" boolean DEFAULT true
```
No hard delete functionality found - creates indefinite data retention risk

⚠️ **Profile update tokens:**
- 7-day expiration window (set by `set_profile_update_token_with_expiry` trigger; the audit originally said 30 days, which was incorrect)
- No automatic cleanup of expired tokens from database

#### Risk Level: 🔴 **HIGH**

#### Recommendations:

1. **CRITICAL - Implement column-level encryption:**
```sql
-- Add encrypted columns
ALTER TABLE competitors
  ADD COLUMN email_personal_encrypted BYTEA,
  ADD COLUMN email_school_encrypted BYTEA,
  ADD COLUMN parent_email_encrypted BYTEA;

-- Migrate data with pgcrypto
UPDATE competitors
SET email_personal_encrypted = pgp_sym_encrypt(email_personal, current_setting('app.encryption_key'));
```

2. **HIGH - Add hard delete capability:**
```sql
CREATE OR REPLACE FUNCTION permanently_delete_competitor(competitor_id UUID)
RETURNS void AS $$
BEGIN
  -- Delete storage files
  -- Delete from all related tables
  DELETE FROM competitors WHERE id = competitor_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
```

3. **MEDIUM - Implement token cleanup job:**
```sql
-- Scheduled job to remove expired tokens
DELETE FROM competitors
WHERE profile_update_token_expires < NOW() - INTERVAL '90 days';
```

---

### 2. AUTHENTICATION & ACCESS CONTROL

#### Current Implementation

**Login Flow** ([app/auth/login/page.tsx](app/auth/login/page.tsx)):
```typescript
const { error } = await supabase.auth.signInWithPassword(values);
if (error) throw error;
router.push('/dashboard');
```
✅ Uses Supabase Auth (industry-standard)

**Registration** ([app/auth/register/page.tsx](app/auth/register/page.tsx)):
```typescript
// Step 1: Verify coach exists in Monday.com
const response = await fetch('/api/monday/verify-coach', {
  method: 'POST',
  body: JSON.stringify({ email })
});

// Step 2: Create Supabase auth user
const { data, error } = await supabase.auth.signUp({
  email: email!,
  password,
  options: {
    data: {
      role: 'coach',
      monday_coach_id: coachProfile?.mondayId || '',
      // ... additional metadata
    }
  }
});
```
✅ **Two-step verification** - Requires pre-approval in Monday.com CRM

**Middleware Protection** ([middleware.ts](middleware.ts)) — current shape (post-PR #96, 2026-05-03):
```typescript
export async function middleware(req: NextRequest) {
  const ms = createMiddlewareSupabase(req);
  const { data: { user } } = await ms.supabase.auth.getUser();

  if (req.nextUrl.pathname.startsWith('/dashboard')) {
    if (!user) return ms.redirect(new URL('/auth/login', req.url));

    // Force-reset gate
    if ((user as any)?.app_metadata?.must_change_password) {
      return ms.redirect(new URL('/auth/force-reset', req.url));
    }

    // Admin route protection
    if (req.nextUrl.pathname.startsWith('/dashboard/admin')) {
      const { data: profile } = await ms.supabase
        .from('profiles').select('role').eq('id', user.id).single();
      if (profile?.role !== 'admin') {
        return ms.redirect(new URL('/dashboard', req.url));
      }
    }
  }
  return ms.response();
}
```
✅ Role-based access control at route level. ✅ Uses `getUser()` (not `getSession()`) — ESLint enforces this in `app/api/**`, `route.ts`, and `middleware.ts`.

**Admin Context Switching** ([lib/admin/useAdminCoachContext.ts](lib/admin/useAdminCoachContext.ts)):
```typescript
const r = await fetch('/api/admin/context')
const json = await r.json()
setCoachId(json.coach_id || null) // Admin can view data for specific coach
```
✅ Implements "act as" functionality with audit trail

**Session Management** ([lib/supabase/client.ts](lib/supabase/client.ts)):
```typescript
// As of 2026-05-03 (post-PR #96), the browser singleton uses @supabase/ssr:
import { createBrowserClient } from './browser'
export const supabase = createBrowserClient()
```
⚠️ Uses default Supabase session handling (7-day JWT expiration). Note: at audit time (Oct 2025) this used `createClientComponentClient()` from `@supabase/auth-helpers-nextjs`; that package has since been removed in favor of `@supabase/ssr` wrappers.

#### FERPA Requirements

- **Legitimate Educational Interest:** Only authorized personnel with need-to-know
- **Role-Based Access:** Different permissions for different user types
- **Session Security:** Secure, time-limited sessions
- **Multi-Factor Authentication:** Not required by FERPA but best practice for sensitive systems

#### Compliance Status: ✅ **COMPLIANT**

#### Strengths:

✅ **Pre-approval workflow** - Coaches must exist in Monday.com CRM before registration
✅ **Role-based middleware** - Prevents unauthorized admin route access
✅ **Admin context tracking** - `admin_coach_id` cookie for audit trail
✅ **Strong password requirements** - Enforced by Supabase (min 6 chars in code, likely higher in Supabase config)

#### Vulnerabilities/Gaps:

⚠️ **No MFA enforcement** - While not FERPA-required, best practice for PII access
⚠️ **No session timeout configuration** - Uses default 7-day JWT
⚠️ **Password requirements visible** - Shows "Password must be at least 6 characters" (should be higher)
⚠️ **No account lockout** - No brute force protection visible in code

#### Risk Level: 🟡 **MEDIUM**

#### Recommendations:

1. **HIGH - Enable MFA for admin accounts:**
```typescript
// In registration flow
if (isAdmin) {
  await supabase.auth.mfa.enroll({ factorType: 'totp' });
}
```

2. **MEDIUM - Reduce session timeout:**
```typescript
// In Supabase config
{
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    sessionExpiresIn: 3600 // 1 hour instead of 7 days
  }
}
```

3. **MEDIUM - Strengthen password requirements:**
```typescript
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])/)
});
```

---

### 3. PII COLLECTION & HANDLING

#### Current Implementation

**Competitor Creation Form** ([components/dashboard/competitor-form.tsx](components/dashboard/competitor-form.tsx)):

```typescript
const formSchema = z.object({
  first_name: z.string().min(2),
  last_name: z.string().min(2),
  is_18_or_over: z.boolean(),
  grade: z.string().min(1),
  email_personal: z.string().email().optional().or(z.literal('')),
  email_school: z.string().email(), // REQUIRED for all
  division: z.enum(['middle_school','high_school','college']),
});
```
✅ **Validation at client level** - Prevents bad data entry

**Data Collected:**
- **Required for all:** First/last name, grade, school email, division, adult status
- **Optional:** Personal email
- **Minor-specific:** Parent name, parent email (validated via schema)
- **Profile data:** Gender, race, ethnicity, technology level, years competing

**Duplicate Detection:**
```typescript
const checkDuplicates = async () => {
  const response = await fetch('/api/competitors/check-duplicates', {
    method: 'POST',
    body: JSON.stringify({ first_name, last_name }),
  });
```
✅ **Warns coaches** about potential duplicates

**Profile Update Workflow** ([app/update-profile/[token]/page.tsx](app/update-profile/[token]/page.tsx)):

```typescript
// Token-based access - NO login required
const response = await fetch(`/api/competitors/profile/${params.token}`);

// Dynamic schema based on age
const createProfileUpdateSchema = (is18OrOver: boolean) => {
  if (!is18OrOver) {
    return z.object({
      ...baseSchema,
      parent_name: z.string().min(1, 'Parent/Guardian name is required'),
      parent_email: z.string().email('Valid email is required'),
    });
  }
  return z.object(baseSchema);
};
```
✅ **Age-appropriate validation** - Enforces parent info for minors

**Send Participation Agreement Button:**
```typescript
if (!profile?.is_18_or_over) {
  alert('Participation agreement is available for 18+ participants only.');
  return;
}
```
✅ **Adult-only digital signatures** - Minors use parent consent workflow

#### FERPA Requirements

- **Data Minimization:** Collect only what is necessary for educational purpose
- **Parental Consent:** For students under 18, parent/guardian must provide consent
- **Purpose Limitation:** Data used only for stated educational competition purpose
- **Notice:** Students/parents informed about data collection

#### Compliance Status: ✅ **COMPLIANT**

#### Strengths:

✅ **Strong client-side validation** - Prevents invalid PII entry
✅ **Required school email** - Ensures institutional affiliation
✅ **Age-gated consent flows** - Separate workflows for adults vs. minors
✅ **Tokenized student access** - No login required for profile updates
✅ **Duplicate detection** - Reduces redundant PII storage

#### Vulnerabilities/Gaps:

⚠️ **No explicit consent checkboxes** - No "I agree to terms" or "I consent to data collection"
⚠️ **Missing privacy notice** - No link to privacy policy or data use statement
⚠️ **Optional personal email** - Could be used to contact student directly (bypass institutional control)
⚠️ **Demographic data collection** - Race/ethnicity collected but purpose not stated in UI

#### Risk Level: 🟡 **MEDIUM**

#### Recommendations:

1. **HIGH - Add consent language:**
```typescript
<FormField name="consent">
  <Checkbox />
  <FormLabel>
    I consent to the collection and use of this information for
    [Competition Name] participation. <Link to="/privacy">Privacy Policy</Link>
  </FormLabel>
</FormField>
```

2. **MEDIUM - Add privacy notice:**
```typescript
<DialogDescription>
  Enter the competitor's basic information. They will receive a secure
  link to complete their profile. Learn more about our
  <Link to="/privacy">data collection practices</Link>.
</DialogDescription>
```

3. **LOW - Clarify demographic data use:**
```typescript
<FormDescription>
  This optional demographic data is used solely for program reporting
  and will never be shared with third parties.
</FormDescription>
```

---

### 4. PARENTAL CONSENT & RELEASES

#### Current Implementation

**Release Management UI** ([app/dashboard/releases/page.tsx](app/dashboard/releases/page.tsx)):

```typescript
const sendRelease = async (competitorId: string, mode: 'email' | 'print' = 'email') => {
  const comp = competitors.find(c => c.id === competitorId)

  // Email validation before sending
  if (comp.is_18_or_over) {
    if (!emailRegex.test((comp.email_school || '').trim())) {
      throw new Error('Adult competitor requires a valid school email');
    }
  } else {
    if (!emailRegex.test((comp.parent_email || '').trim())) {
      throw new Error('Parent email is required and must be valid');
    }
  }

  await fetch('/api/zoho/send', {
    method: 'POST',
    body: JSON.stringify({ competitorId, mode }),
  });
};
```
✅ **Email validation** before initiating Zoho Sign workflow

**Zoho Sign Integration** ([app/api/zoho/send/route.ts](app/api/zoho/send/route.ts)):

```typescript
const templateId = isAdult
  ? process.env.ZOHO_SIGN_TEMPLATE_ID_ADULT!
  : process.env.ZOHO_SIGN_TEMPLATE_ID_MINOR!;

const recipient = isAdult
  ? { name: `${c.first_name} ${c.last_name}`, email: c.email_school }
  : { name: c.parent_name, email: c.parent_email };
```
✅ **Separate templates** for adults vs. minors (parent/guardian signs for minors)

**Webhook Processing** ([app/api/zoho/webhook/route.ts](app/api/zoho/webhook/route.ts)):

```typescript
function verifyZohoHmac(rawBody: string, headerSig: string | null) {
  const calc = crypto.createHmac('sha256', process.env.ZOHO_WEBHOOK_SECRET!)
    .update(rawBody)
    .digest('base64');
  return crypto.timingSafeEqual(Buffer.from(headerSig), Buffer.from(calc));
}

if (!isTestRequest && !verifyZohoHmac(raw, headerSig)) {
  return new NextResponse('invalid signature', { status: 401 });
}
```
✅ **HMAC signature verification** - Prevents webhook spoofing

**Completion Tracking:**
```typescript
if (normalized === 'completed') {
  // Download signed PDF from Zoho
  const pdfRes = await fetch(`${ZOHO_API}/requests/${requestId}/pdf`);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());

  // Store in Supabase Storage
  await supabase.storage.from('signatures').upload(pdfPath, pdfBuf);

  // Update competitor record
  const dateField = existing.template_kind === 'adult'
    ? 'participation_agreement_date'
    : 'media_release_date';
  await supabase.from('competitors')
    .update({ [dateField]: new Date().toISOString() })
    .eq('id', existing.competitor_id);
}
```
✅ **Audit trail** - Timestamps when consent obtained

#### FERPA Requirements

- **Parental Consent:** Prior written consent required for disclosure of education records (§99.30)
- **Exceptions:** Directory information (with opt-out), school officials, emergencies, etc. (§99.31)
- **Signed and Dated:** Consent must specify records, purpose, and party to whom disclosed (§99.30(b))
- **Written consent.** Section 99.30 describes the information the consent must specify. Section 99.32(d)(3) excepts a party with written consent from the paragraph (a) recording requirement. [34 CFR §99.30](https://www.ecfr.gov/current/title-34/subtitle-A/part-99/subpart-D/section-99.30) · [34 CFR §99.32](https://www.ecfr.gov/current/title-34/subtitle-A/part-99/subpart-D/section-99.32)

#### Compliance Status: ✅ **COMPLIANT**

#### Strengths:

✅ **Age-gated workflows** - Minors require parent signature, adults can self-sign
✅ **Secure digital signatures** - Zoho Sign is industry-standard e-signature platform
✅ **Print alternative** - Accommodates families without digital access
✅ **HMAC webhook verification** - Prevents tampering with completion status
✅ **PDF retention** - Signed documents stored in Supabase Storage
✅ **Timestamp audit trail** - `participation_agreement_date` / `media_release_date` fields

#### Vulnerabilities/Gaps:

⚠️ **Legacy signed records:**
```typescript
const hasLegacySigned = competitor.is_18_or_over
  ? !!competitor.participation_agreement_date
  : !!competitor.media_release_date
```
No verification that legacy records have actual signed PDFs attached

⚠️ **No consent revocation workflow** - Once signed, no way for parent to withdraw consent

⚠️ **Storage retention undefined:**
- Signed PDFs stored in `signatures` bucket
- No visible expiration or deletion policy

⚠️ **Template pre-fill data:**
```typescript
field_text_data: {
  participant_name: `${c.first_name} ${c.last_name}`,
  school: schoolText,
  grade: String(c.grade)
}
```
Sends PII to Zoho (third-party) - **requires Data Processing Agreement**

#### Risk Level: 🟡 **MEDIUM**

#### Recommendations:

1. **HIGH - Verify Zoho Sign Data Processing Agreement (DPA):**
   - Confirm BAA/DPA is in place covering FERPA data
   - Document in compliance records

2. **MEDIUM - Add consent revocation:**
```typescript
// New API route: /api/agreements/[id]/revoke
export async function POST(req: NextRequest) {
  await supabase.from('agreements')
    .update({ status: 'revoked', revoked_at: new Date() })
    .eq('id', agreementId);

  // Clear competitor timestamps
  await supabase.from('competitors')
    .update({
      participation_agreement_date: null,
      media_release_date: null
    });
}
```

3. **MEDIUM - Implement storage retention policy:**
```sql
-- Scheduled job to delete old signed PDFs
DELETE FROM storage.objects
WHERE bucket_id = 'signatures'
  AND created_at < NOW() - INTERVAL '7 years'; -- FERPA allows minimum 5 years
```

---

### 5. THIRD-PARTY INTEGRATIONS

#### Current Implementation

**Monday.com (CRM/Coach Management)** ([lib/integrations/monday/index.ts](lib/integrations/monday/index.ts)):

```typescript
// Used for coach verification during registration
export { MondayClient } from '../monday';
export { MondayBoardMapper } from './board-mapper';
```
⚠️ Index file only - full implementation not reviewed
**Data Shared:** Coach email, name, school affiliation

**Zoho Sign (E-Signatures)** - Reviewed in Section 4
**Data Shared:** Student name, school, grade, email (parent email for minors)

**Game Platform (MetaCTF/Gymnasium)**:

> **Retired 2026-12-14.** The code below no longer exists. The dashboard creates no game accounts through an API and sends no student name, real email or school name to one. Current data flows: [Personal data](../integrations/game-platform-integration.md#personal-data).

```typescript
// Create user on game platform
async createUser(payload: CreateUserPayload) {
  return this.request(CreateUserResponseSchema, '/users', {
    method: 'POST',
    body: payload
  });
}

// Payload includes:
interface CreateUserPayload {
  first_name: string;
  last_name: string;
  email: string;
  preferred_username: string;
  role: 'coach' | 'user';
  syned_school_id?: string | null;
  syned_coach_user_id?: string | null;
  syned_user_id?: string | null;
}
```
✅ **Minimal PII shared** - Only name, email, username
⚠️ **No visible DPA** in codebase

**Sync Implementation** (retired 2026-12-14, see the note above):

```typescript
export async function onboardCompetitorToGamePlatform({
  supabase,
  competitorId,
  coachContextId,
}) {
  // Verify competitor status
  if (competitor.status !== 'compliance') {
    return { status: 'skipped_requires_compliance', competitor };
  }

  // Create remote user
  const remoteResult = await resolvedClient.createUser({
    first_name: competitor.first_name,
    last_name: competitor.last_name,
    email: competitor.email_school || competitor.email_personal,
    preferred_username: buildPreferredUsername(competitor),
    role: 'user',
    syned_coach_user_id: synedCoachUserId,
    syned_user_id: String(competitor.id),
  });

  // Update local record
  await supabase.from('competitors').update({
    game_platform_id: remoteUserId,
    game_platform_synced_at: new Date().toISOString(),
  });
}
```
✅ **Status gate** - Only syncs competitors who have completed compliance (signed releases)

#### FERPA Requirements

- **Third-Party Agreements:** Written agreements required for contractors/service providers (§99.31(a)(1))
- **Direct Control:** School official must maintain direct control over third-party (§99.31(a)(1)(i)(B))
- **Purpose Limitation:** Third-party may use data only for authorized purpose (§99.33(a))
- **Destruction:** Third-party must destroy data when no longer needed (§99.33(d))

#### Compliance Status: ⚠️ **PARTIALLY COMPLIANT**

#### Strengths:

✅ **Minimal data sharing** - Only essential fields sent to game platform
✅ **Compliance gate** - Requires signed releases before syncing
✅ **Status tracking** - `game_platform_synced_at` provides audit trail
✅ **Error isolation** - Sync errors don't fail entire competitor creation

#### Vulnerabilities/Gaps:

❌ **No visible DPAs** - Data Processing Agreements with Monday.com, Zoho, MetaCTF not referenced in codebase
❌ **No data destruction clauses** - No code to request deletion from third parties
❌ **Unlimited retention** - No sync expiration or data aging policies
⚠️ **PII in error logs:**
```typescript
logger?.error?.('Failed to onboard competitor', { competitorId, error });
```
This could expose student identifiers in logging systems

#### Risk Level: 🔴 **HIGH**

#### Recommendations:

1. **CRITICAL - Document Data Processing Agreements:**
   - Create `/docs/compliance/DPA_Monday.pdf`
   - Create `/docs/compliance/DPA_Zoho.pdf`
   - Create `/docs/compliance/DPA_MetaCTF.pdf`
   - Each DPA must include FERPA compliance language

2. **HIGH - Implement third-party deletion:**
```typescript
// When competitor is hard-deleted
export async function deleteCompetitorFromGamePlatform(competitorId: string) {
  const { data: competitor } = await supabase
    .from('competitors')
    .select('game_platform_id')
    .eq('id', competitorId)
    .single();

  if (competitor.game_platform_id) {
    await gamePlatformClient.deleteUser({
      syned_user_id: competitor.game_platform_id
    });
  }
}
```

3. **HIGH - Sanitize error logging:**
```typescript
logger?.error?.('Failed to onboard competitor', {
  error: error?.message,
  errorCode: 'GAME_PLATFORM_SYNC_FAILED'
});

// Log to separate audit table instead
await supabase.from('activity_logs').insert({
  action: 'game_platform_sync_error',
  entity_type: 'competitor',
  entity_id: competitorId,
  metadata: { error: error?.message }
});
```

---

### 6. MESSAGING SYSTEM PRIVACY

#### Current Implementation

**Architecture** ([supabase/migrations/20250105_ferpa_compliant_message_state.sql](supabase/migrations/20250105_ferpa_compliant_message_state.sql)):

```sql
-- FERPA Compliant Message State Implementation
-- Creates per-user message state isolation for flags and archives

CREATE TABLE public.message_user_state (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  flagged BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ,
  UNIQUE(user_id, message_id)
);

-- RLS Policies: Users can only see/modify their own state
CREATE POLICY "Users can view their own message state"
  ON public.message_user_state
  FOR SELECT
  USING (auth.uid() = user_id);
```
✅ **Excellent FERPA design** - Each user's message flags/archives are private

**File Attachments** ([app/api/messaging/upload/route.ts](app/api/messaging/upload/route.ts)):

```typescript
export async function POST(req: NextRequest) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const form = await req.formData()
  const file = form.get('file') as File | null

  // Store under user's folder
  const filePath = `${user.id}/${file.name}`
  const bucket = process.env.SUPABASE_MESSAGES_BUCKET || 'messages'

  await supabase.storage.from(bucket).upload(filePath, file, {
    contentType: file.type || 'application/octet-stream',
    upsert: true,
  })

  return NextResponse.json({ path: filePath, name: file.name })
}
```
✅ **User-scoped storage** - Files stored under `{user.id}/` path
⚠️ **File overwrites** - `upsert: true` could overwrite existing files with same name

#### FERPA Requirements

- **Confidentiality:** Messages between educators about students are education records
- **Access Control:** Only participants should access conversation content
- **No Cross-User Leakage:** User A's flags/archives must not be visible to User B

#### Compliance Status: ✅ **COMPLIANT**

#### Strengths:

✅ **Pioneering FERPA-compliant design** - `message_user_state` table is textbook privacy isolation
✅ **RLS at every layer** - Conversation membership, message access, and state all protected
✅ **Cascade deletes** - Removing user deletes their message state
✅ **Security definer functions** - Prevents RLS bypasses

#### Vulnerabilities/Gaps:

⚠️ **Message content not encrypted** - `messages.body` stored in plaintext
⚠️ **No file size limits** - Could allow denial-of-service via large uploads
⚠️ **No virus scanning** - Uploaded files not scanned for malware

#### Risk Level: 🟢 **LOW** (Excellent design, minor improvements needed)

#### Recommendations:

1. **MEDIUM - Add file size limits:**
```typescript
// In upload route
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
if (file.size > MAX_FILE_SIZE) {
  return NextResponse.json({ error: 'File too large' }, { status: 413 });
}
```

2. **LOW - Consider message encryption:**
```sql
-- Add encrypted column
ALTER TABLE messages ADD COLUMN body_encrypted BYTEA;

-- Encrypt in application layer before storage
UPDATE messages
SET body_encrypted = pgp_sym_encrypt(body, encryption_key);
```

---

### 7. BULK IMPORT SECURITY

#### Current Implementation

**UI Wizard** ([app/dashboard/bulk-import/page.tsx](app/dashboard/bulk-import/page.tsx)):

```typescript
// Step 3: Validation & editing
{currentRows.map((r, i) => (
  <tr className={errors[i]?.length ? 'bg-red-50/10' : ''}>
    {FIELDS.map(f => (
      <Input
        value={r[f.key]}
        onChange={e => updateEdit(i, f.key, e.target.value)}
        className={invalid[i]?.[f.key] ? 'border-red-500' : ''}
      />
    ))}
  </tr>
))}
```
✅ **Multi-step wizard** with validation before submission

**API Endpoint** ([app/api/competitors/bulk-import/route.ts](app/api/competitors/bulk-import/route.ts)):

```typescript
export async function POST(req: NextRequest) {
  // Authorization
  const { data: profile } = await supabase.from('profiles')
    .select('role').eq('id', user.id).single()
  const isAdmin = profile?.role === 'admin'

  // Coach-only policy
  if (isAdmin) {
    return NextResponse.json({
      error: 'Bulk import is available to coaches only'
    }, { status: 403 })
  }

  // Server-side validation (mirrors client)
  for (const raw of inputRows) {
    const first_name = (raw.first_name || '').trim()
    const email_school = (raw.email_school || '').trim().toLowerCase()

    if (!first_name || !last_name || !grade || isAdult === null) {
      throw new Error('Missing required fields')
    }
    if (!isValidEmail(email_school)) {
      throw new Error('School email is required and must be valid')
    }
  }
}
```
✅ **Server-side validation** - Never trust client input
✅ **Admin restriction** - Only coaches can bulk import (prevents admin abuse)

#### Compliance Status: ✅ **COMPLIANT**

#### Strengths:

✅ **Coach-only restriction** - Admins cannot bulk import (prevents privilege abuse)
✅ **Client & server validation** - Defense in depth
✅ **Strict enum enforcement** - Uses canonical `ALLOWED_*` constants
✅ **Duplicate detection** - Prevents accidental data duplication

#### Vulnerabilities/Gaps:

⚠️ **No audit logging** - Missing tracking of bulk import operations
⚠️ **CSV injection risk** - No sanitization of formula characters
⚠️ **No file size limit** - Could upload massive files causing DoS

#### Risk Level: 🟡 **MEDIUM**

#### Recommendations:

1. **HIGH - Add audit logging:**
```typescript
await supabase.from('activity_logs').insert({
  user_id: user.id,
  action: 'bulk_import_completed',
  entity_type: 'competitor',
  metadata: {
    total_rows: inputRows.length,
    inserted,
    updated,
    skipped,
    errors
  }
});
```

2. **MEDIUM - Sanitize CSV formulas:**
```typescript
function sanitizeCell(value: string): string {
  if (/^[=+\-@]/.test(value)) {
    return "'" + value;
  }
  return value;
}
```

---

### 8. AUDIT LOGGING

#### Current Implementation

**Activity Logs Table:**
```sql
CREATE TABLE public.activity_logs (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id),
  action TEXT,
  entity_type TEXT,
  entity_id UUID,
  metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
```
✅ **Table exists** with flexible JSONB metadata

**Coverage Analysis:**

Searched for `activity_logs` usage across API routes:
- ✅ `competitors/[id]/update` - Logs competitor edits
- ❌ `competitors/create` - **No logging**
- ❌ `competitors/bulk-import` - **No logging**
- ❌ `teams/create` - **No logging**
- ❌ `zoho/send` - **No logging** (release form sent)
- ❌ Profile updates via token - **No logging**

#### FERPA Requirements

Section 99.32(a) generally requires the educational agency or institution to record covered requests and disclosures, the parties involved and their legitimate interests. It keeps the record for as long as the student’s education records are maintained. Paragraph (d) lists exceptions, including requests from or disclosures to a school official under §99.31(a)(1). Paragraph (c) permits the parent or eligible student to inspect the disclosure record. [34 CFR §99.32](https://www.ecfr.gov/current/title-34/subtitle-A/part-99/subpart-D/section-99.32)

Section 99.31(a)(1) limits school-official access to legitimate educational interests and sets conditions for certain outside parties to qualify. The project records assistant designation, activation, removal and transfer as product audit controls. [34 CFR §99.31(a)(1)](https://www.ecfr.gov/current/title-34/subtitle-A/part-99/subpart-D/section-99.31) · [Roster audit actions](../../../supabase/migrations/20261208100100_roster_actions.sql)

**Reserved audit action names (2026-12-08).** A signed-in coach can insert `activity_logs` rows under their own user ID, so a restrictive INSERT policy on `authenticated` reserves the names that only the workload roles (`coach_app`, `coach_admin`, `coach_student`) write: every `admin_` name, account links, student activation and blocked access, the season archive run, SAML launch, registration finalizing, agreement events, `data_disclosed_zoho`, and certificate and survey delivery, download and submission. Names a coach's own session writes stay open: `team_*`, `competitor_*`, `bulk_status_update`, `profile_link_regenerated`, `certificate_generated` and `data_disclosed_game_platform`. A row with one of those names proves only that the signed-in user wrote it. A new server-written action name must be added to the policy. [Reserved names](../../../supabase/migrations/20261208130100_reserve_server_audit_actions.sql)

**Third-party disclosure rows (2026-12-11).** The competitor disclosure log (`GET /api/competitors/[id]/disclosure-log` and `/dashboard/disclosures`) reads only `data_disclosed_zoho`, `data_disclosed_game_platform` and `data_disclosed_third_party` rows. Two flows that send a student's data to a third party now write one:
- **Student SkillBit launch.** Each signed assertion writes `data_disclosed_game_platform` (disclosed to SkillBit, MetaCTF), listing first name, game handle, game-handle email and competitor ID. The `game_platform_saml_launch` row stays as the activity record. Coach launches carry coach data, not education records, and write no disclosure row. Five student launches between 2026-12-08 and 2026-12-11 predate this and have no disclosure row. Since 2026-12-18 the purpose reads "Single sign-on to the SkillBit game platform, and membership in the program's SkillBit organization": the score sync later sends the same handle email to add the student to the organization, and only for a student with a launch row.
- **Adult agreement send from the profile link.** Once Zoho Sign creates the request, the route writes `data_disclosed_zoho` with the fields sent and the Zoho request ID. The coach-side Zoho send already did. Earlier profile-link sends wrote no row.

Whether a SkillBit launch needs a §99.32 record, or falls under the school-official exception in §99.32(d)(2), is a question for counsel; the app records it either way.

**Stored survey and disclosure rows (2026-12-08).** `survey_results.results_jsonb` holds the submission answers and `enriched_from_api` only. The Fillout webhook no longer stores URL parameters or the raw provider payload, because the URL parameters carry the certificate claim token. A migration removed those keys from the existing live and archived rows, and removed the `payload` copy of coach registration fields from older game-platform disclosure rows. [Clean-up](../../../supabase/migrations/20261208130000_strip_audit_payload_and_survey_url_parameters.sql)

#### Compliance Status: ❌ **NON-COMPLIANT**

#### Strengths:

✅ **Infrastructure exists** - `activity_logs` table with flexible schema
✅ **Admin tracking** - Logs when admin acts in coach context

#### Vulnerabilities/Gaps:

❌ **Incomplete coverage** - Most critical operations not logged
❌ **No read logging** - No record of who viewed student records
❌ **No disclosure tracking** - Third-party data sharing not logged
❌ **No parent access** - Parents cannot inspect disclosure logs

#### Risk Level: 🔴 **CRITICAL**

#### Recommendations:

1. **CRITICAL - Implement comprehensive audit logging:**

```typescript
// lib/audit/log.ts
export async function logAction(
  supabase: SupabaseClient,
  action: string,
  params: {
    user_id: string,
    entity_type?: string,
    entity_id?: string,
    metadata?: any
  }
) {
  await supabase.from('activity_logs').insert({
    user_id: params.user_id,
    action,
    entity_type: params.entity_type,
    entity_id: params.entity_id,
    metadata: params.metadata,
  });
}
```

2. **HIGH - Create disclosure report for parents:**
```typescript
// New API route: /api/competitors/[id]/disclosure-log
export async function GET(req: NextRequest) {
  const logs = await supabase
    .from('activity_logs')
    .select('*')
    .eq('entity_type', 'competitor')
    .eq('entity_id', competitorId)
    .in('action', ['data_disclosed', 'competitor_viewed', 'competitor_updated'])
    .order('created_at', { ascending: false });

  return NextResponse.json({ logs });
}
```

---

### 9. ERROR HANDLING & DATA EXPOSURE

#### Current Implementation

**Console Logging with PII:**
```typescript
// app/api/competitors/[id]/update/route.ts
console.error('Competitor update error:', upErr, 'payload:', updatePayload);
```
❌ **Logs entire payload** including PII (name, email, etc.)

**Security Headers:**

Checked `next.config.mjs` - **NO security headers configured:**
- ❌ No Content-Security-Policy
- ❌ No X-Frame-Options
- ❌ No Strict-Transport-Security

#### Compliance Status: ❌ **NON-COMPLIANT**

#### Vulnerabilities/Gaps:

❌ **PII in console logs**
❌ **Stack traces in development** - May reveal database structure
❌ **No security headers**
❌ **Third-party error leakage**

#### Risk Level: 🔴 **HIGH**

#### Recommendations:

1. **CRITICAL - Remove PII from logs:**

```typescript
// lib/logging/safe-logger.ts
export function safeLog(level: 'error' | 'warn' | 'info', message: string, context?: any) {
  const PII_FIELDS = ['email', 'first_name', 'last_name', 'parent_email'];
  const sanitized = { ...context };

  for (const key of PII_FIELDS) {
    if (sanitized[key]) {
      sanitized[key] = '[REDACTED]';
    }
  }

  console[level](message, sanitized);
}
```

2. **CRITICAL - Add security headers:**

```javascript
// next.config.mjs
const nextConfig = {
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; ..." }
        ]
      }
    ];
  }
}
```

---

### 10. DATA RETENTION & DELETION

#### Current Implementation

**Soft Delete Pattern:**
```sql
"is_active" boolean DEFAULT true
```
✅ **Soft delete field** exists

**No Hard Delete Found:**
Searched for `DELETE FROM competitors` - **0 results**

**Signed PDF Retention:**
```typescript
await supabase.storage.from('signatures').upload(pdfPath, pdfBuf);
```
⚠️ **No expiration policy** on signed documents

#### Compliance Status: ❌ **NON-COMPLIANT**

#### Vulnerabilities/Gaps:

❌ **No hard delete functionality**
❌ **Indefinite signed document retention**
❌ **No data lifecycle policies**
❌ **No deletion from third parties**

#### Risk Level: 🔴 **HIGH**

#### Recommendations:

1. **CRITICAL - Implement hard delete:**

```typescript
// app/api/competitors/[id]/delete/route.ts
export async function DELETE(req: NextRequest, context: { params: { id: string } }) {
  // 1. Delete from third parties
  if (competitor.game_platform_id) {
    await gamePlatformClient.deleteUser({
      syned_user_id: competitor.game_platform_id
    });
  }

  // 2. Delete storage files
  for (const agreement of agreements || []) {
    if (agreement.signed_pdf_path) {
      await supabase.storage
        .from('signatures')
        .remove([agreement.signed_pdf_path]);
    }
  }

  // 3. Hard delete from database
  await supabase.from('competitors').delete().eq('id', id);

  return NextResponse.json({ message: 'Competitor deleted' });
}
```

2. **HIGH - Establish retention policies:**

```sql
CREATE TABLE retention_policies (
  entity_type TEXT PRIMARY KEY,
  retention_days INTEGER NOT NULL,
  auto_delete BOOLEAN DEFAULT false
);

INSERT INTO retention_policies VALUES
  ('signed_pdfs', 2555, true),  -- 7 years
  ('activity_logs', 2555, true),
  ('messages', 1095, false);     -- 3 years
```

---

## OVERALL COMPLIANCE ASSESSMENT

### Compliance Score by Area

| Area | Status | Score |
|------|--------|-------|
| 1. Database Schema & RLS | ⚠️ Partial | 7/10 |
| 2. Authentication & Access Control | ✅ Compliant | 9/10 |
| 3. PII Collection & Handling | ✅ Compliant | 8/10 |
| 4. Parental Consent & Releases | ✅ Compliant | 8/10 |
| 5. Third-Party Integrations | ⚠️ Partial | 5/10 |
| 6. Messaging System Privacy | ✅ Compliant | 9/10 |
| 7. Bulk Import Security | ✅ Compliant | 8/10 |
| 8. Audit Logging | ❌ Non-Compliant | 3/10 |
| 9. Error Handling & Data Exposure | ❌ Non-Compliant | 4/10 |
| 10. Data Retention & Deletion | ❌ Non-Compliant | 3/10 |

**Overall Compliance Rating:** **65% (Partially Compliant)**

---

## PRIORITIZED RECOMMENDATIONS

### CRITICAL (Implement Immediately)

1. **Encrypt PII columns** (Schema) - 16 hours
2. **Remove PII from logs** (Error Handling) - 8 hours
3. **Implement comprehensive audit logging** (Audit) - 24 hours
4. **Document third-party DPAs** (Integrations) - Legal review required

### HIGH PRIORITY (Implement Within 30 Days)

5. **Add security headers** (Error Handling) - 4 hours
6. **Implement hard delete** (Retention) - 16 hours
7. **Establish retention policies** (Retention) - 12 hours
8. **Enable MFA for admins** (Authentication) - 6 hours

### MEDIUM PRIORITY (Implement Within 60 Days)

9. **Add consent checkboxes** (PII Collection) - 4 hours
10. **Create parent disclosure reports** (Audit) - 8 hours
11. **Add bulk import audit logging** (Bulk Import) - 2 hours

---

## CONCLUSION

This coach dashboard application demonstrates **strong foundational security** with excellent Row-Level Security policies, FERPA-compliant messaging architecture, and thoughtful access controls.

However, **critical gaps exist** in three areas:

1. **Encryption at Rest:** PII stored in plaintext violates industry best practices
2. **Audit Trail:** Incomplete logging prevents FERPA-mandated disclosure tracking
3. **Data Lifecycle:** No hard delete or retention policies creates indefinite data exposure risk

**To achieve full FERPA compliance**, the organization must:
- Implement all CRITICAL recommendations within 30 days
- Obtain and document Data Processing Agreements with third parties
- Establish and enforce data retention schedules
- Create comprehensive audit logs accessible to parents/students

**Estimated Total Remediation Effort:** 120-160 hours + legal review

**Recommended Next Steps:**
1. Review findings with legal counsel
2. Prioritize CRITICAL recommendations for immediate implementation
3. Schedule quarterly FERPA compliance audits
4. Conduct penetration testing of authentication and RLS policies
5. Train staff on FERPA requirements and incident response

---

**Report Prepared By:** Claude AI Security Analyst
**Report Date:** October 5, 2025
**Audit Methodology:** Static code analysis, schema review, data flow tracing
**Files Reviewed:** 60+ source files, 5 database migrations, 1 schema dump

**Disclaimer:** This audit is based on code review only. Production deployment security, infrastructure configuration, and runtime behavior were not assessed. Recommend follow-up penetration testing and security review of hosting environment (Supabase configuration, Vercel settings, etc.).

---

## Status Updates Since 2025-10-05

### 2026-12-07 roster delegation and transfer

Roster RLS follows the current head coach. An active assistant works on exactly that roster and ending the link revokes access on the next verified request. Admin transfers change ownership in one transaction. The action functions also require their audit rows in that transaction. Browser sessions cannot insert the four reserved action names. The application records delegated roster actions with the actor and roster owner and omits student or parent details from the assistant’s own audit rows. [Roster RLS](../../../supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql) · [Audit transactions and role policy](../../../supabase/migrations/20261208100100_roster_actions.sql) · [Application audit logger](../../../lib/audit/audit-logger.ts)

The local disposable replay verified roster membership, revocation, required audit rows and the reserved names for both coach and administrator browser sessions. The retained assistant history constrains the trusted profile deletion path. The October 2025 findings retain their historical assessment dates under their original headings.

This snapshot reflects the codebase verified on 2026-05-03 (commit `c075303a`).

### Changed since the audit
- **Authentication migration (PR #96, 2026-05-03):** `@supabase/auth-helpers-nextjs` removed; replaced by thin wrappers over `@supabase/ssr` at `lib/supabase/{server,browser,middleware,client}.ts`. Server-side handlers consistently use `auth.getUser()`; ESLint bans `getSession()` for authorization in `app/api/**`, `route.ts`, and `middleware.ts`.
- **Supabase key rotation (2026-05-03):** Legacy JWT-based `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_ANON_KEY` revoked. Modern `sb_secret_*` (server) and `sb_publishable_*` (client) keys are live. `getServiceRoleSupabaseClient()` resolves `SUPABASE_SECRET_KEY` → `SUPABASE_SERVICE_ROLE_KEY` → `SERVICE_ROLE_KEY` (latter two are no-op fallbacks post-revoke).
- **Force-reset flow:** Middleware now redirects to `/auth/force-reset` when `app_metadata.must_change_password` is set (admin-initiated password resets).
- **FERPA-safe logger exists:** `lib/logging/safe-logger.ts` redacts PII fields (email, names, demographics, phone, address, DOB) and sensitive patterns (email/SSN/phone regex). Partially addresses Section 9 / CRITICAL #2. **Coverage of all log call-sites was not re-audited in this verification pass.**
- **E-signature provider:** Adobe Sign was replaced by Zoho Sign before this audit, but the legacy `competitors.adobe_sign_document_id` column persists in the schema as historical data.
- **Token expiration trigger:** `set_profile_update_token_with_expiry` confirmed to set 7 days (the audit originally said 30 days, which was wrong).
- **Schema reference:** Current schema dump is `data/db_schema_20260208.sql` (was `docs/database/db_schema_dump.sql`).

### Still open as of 2026-05-03
- ❌ **No security headers** in `next.config.mjs` (CSP, HSTS, X-Frame-Options) — Section 9 finding stands verbatim.
- ❌ **No DB-level CHECK constraint on `competitors.status`** — see codebase-db-review.md finding #3.
- ❌ **No hard delete capability** for competitors — Section 10 finding stands.
- ⚠️ **Activity-log coverage gaps** — Section 8 was not re-audited; assume status unchanged unless verified.
- ⚠️ **Third-party DPAs** — see `legal/dpa-tracking.md`; Supabase + Zoho + SkillBit/MetaCTF + Monday.com all still in use; Monday.com confirmed (`lib/integrations/monday/`).

### Items requiring SME / legal review (carried forward)
- Quarterly FERPA audit cadence
- Hard-delete + retention policy execution
- Third-party DPA execution (legal counsel sign-off)
- Penetration testing of authentication + RLS

---

**Last verified:** 2026-12-18 for the widened SkillBit disclosure purpose, in the launch route test. 2026-12-14 for the retired create-user payload note, against the SkillBit rewrite. 2026-12-11 for the SkillBit launch and profile-link agreement disclosure rows, in the route tests (production column grants for `coach_app` and `coach_student` checked). 2026-12-08 for reserved audit action names and the survey and disclosure row clean-up, in the CI PostgreSQL replay and against production row shapes (key names and counts only). 2026-12-07 for assistant roster access, transfer and audit protections in disposable PostgreSQL. The historical audit was last verified on 2026-05-03 against commit `c075303a`. The current competitor write-boundary note was verified on 2026-12-01 with the P9 local migration replay and synthetic tests. Older compliance observations retain their existing dates. The Vercel application environment moved to the `DB_` names on 2026-12-01. See [current authentication configuration](../architecture/authentication-standards.md#environment-keys) for the active names. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md).
**Notes:** Stale auth-helpers code snippets replaced with current `@supabase/ssr` wrapper pattern; 30-day token expiry corrected to 7 days; status updates section appended documenting PR #96 auth migration, key rotation, and remaining gaps. Body of October 2025 audit retained as historical record.
