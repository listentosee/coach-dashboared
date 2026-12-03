# Storage Bucket Encryption Documentation

**Date:** 2025-10-09
**Status:** FERPA Compliant
**Related:** FERPA Issue #1 - Phase 1.4

---

## Executive Summary

All files stored in Supabase Storage buckets are encrypted at rest using **AES-256 encryption** provided by Supabase infrastructure. This meets FERPA requirements for protecting student PII in stored documents.

---

## Encryption Status by Bucket

### `signatures` Bucket

**Purpose:** Stores signed consent forms (participation agreements and media releases)

**Encryption Details:**
- **Algorithm:** AES-256 (infrastructure-level)
- **Provider:** Supabase Storage
- **Key Management:** Managed by Supabase
- **Contains PII:** ✅ Yes
  - Student names
  - Parent names
  - Email addresses
  - Physical signatures
  - School information

**Subfolders:**
- `signed/` - Digitally signed PDFs from Zoho
- `print-ready/` - PDFs for manual signing
- `manual/` - Manually uploaded signed documents

**Retention:** 7 years per FERPA requirements (See: Issue #5 - Storage Retention)

**Access Control:**
- The claimed `coach_app` worker can insert only the exact `signed/<request_id>.pdf` object for its live Zoho completion reservation. The policy requires the private `signatures` bucket and the current running attempt. The worker has no Storage read, overwrite or delete access. The callback’s ingress role has no Storage grant. The B3u migration creates the private bucket when absent and preserves an existing private bucket’s settings.
- The agreement download route verifies the owner or assigned admin context before serving private documents.

---

### `messages` Bucket

**Purpose:** Stores message attachments between coaches and administrators

**Encryption Details:**
- **Algorithm:** AES-256 (infrastructure-level)
- **Provider:** Supabase Storage
- **Key Management:** Managed by Supabase
- **Contains PII:** ⚠️ Potentially
  - May contain student references
  - Coach communications

**Retention:** 3 years (operational retention)

**Access Control:**
- The bucket is private. Message uploads reserve a fresh immutable key under the verified uploader's /attachments/ namespace. The file endpoint passes the exact stored key and the same verified session to Storage.
- For new keys, Storage permits the verified uploader to read a pending file. A published attachment is readable by current members of each conversation where its verified uploader shared it, including an admin only when a member. Each new binding requires the uploader to belong to the receiving conversation. Scoped restrictive policies protect new keys during expansion and deny human replacement and deletion of those objects.
- Migration 20261201202000 materializes historical flat-key ownership and approved conversation bindings. A legacy binding requires an exact matching source link, independently recorded Storage ownership, the same recorded sender, and current membership for that sender. A forward by anyone other than the uploader grants no attachment access.
- Migration 20261201202050 removes the four bucket-wide policies, applies scoped reads to all recorded keys and permits inserts only to fresh reserved keys. Restrictive guards deny signed-in users any replacement or deletion within the bucket. Well-owned late flat keys enter as uploader-only and the migration reports their count. Prior late links confer no implicit access. Ownership drift on an already registered object aborts the transaction.

---

### `team-images` Bucket

**Purpose:** AI-generated and admin-curated team avatars / promotional images

**Encryption Details:**
- **Algorithm:** AES-256 (infrastructure-level)
- **Provider:** Supabase Storage
- **Key Management:** Managed by Supabase
- **Contains PII:** ⚠️ Limited — team identity images may indirectly identify students

**Retention:** Lifetime of the team

**Access Control:**
- The inline admin candidate list, accept, reject, regenerate, and generate-for-team routes verify the caller with `getUser()` and their own admin profile. They reuse that session for database and Storage operations. Accept and reject attribute the review to the verified admin.
- Generated images are staged at `_candidates/<candidate_id>.<ext>`. Acceptance downloads the staged image, upserts `_team_published/<coach_id>/<team_id>.<ext>`, and links the published path to its team. A coach-uploaded image at a different path blocks acceptance. Accept and reject save the decision before attempting staged cleanup, so a failed review write leaves the staged image available for retry. Regeneration removes the prior staged object when the candidate is superseded. The candidate list signs staged and published paths in one batch for eight hours.
- Coaches upload through the own-team route. It checks the team owner and an admin's selected coach context, validates the image header, and generates an immutable `_team_uploads/<coach_id>/<team_id>/<uuid>.<ext>` object key. The route links an upload or unlinks a removal only when the owner and previous reference still match. Cleanup follows the successful pointer change and skips historical flat filenames. The general team update route rejects supplied image references. The team dashboard signs images for eight hours.
- The private bucket limits ordinary sessions to current image objects for their own teams. The policies verify the encoded team against its database owner and use managed Storage ownership to verify the uploader. Coach uploads are immutable. A linked image cannot be physically deleted through the session until its team reference has been cleared or replaced. The database pointer guard accepts only an existing object bound to that same team and verified writer.
- Verified admins can read, sign and upsert the current staged and published keys and remove staged objects during review. Historical flat keys stay in storage outside the session policies for the separate retention decision. The image worker continues to supply its existing client to the shared generator.
- The contract migration removes the bucket-wide policies and activates the pointer guard in one transaction. Apply it after the expanded runtime is active and verified against the actual Storage API. Confirm there are no historical objects in the two reserved namespaces and no remaining pointers written by the older app. After activation, use forward correction without restoring anonymous or bucket-wide access. The eight-hour limit applies to links the app mints after expansion. Earlier links expire on their original schedule.
- Before tightening the bucket policies, use synthetic fixtures on the Storage API preview to verify that an admin can read and sign staged and published objects, insert and update staged and final objects through upsert, and delete staged objects during review. Include coach own-team image access and denial of foreign or staged paths for ordinary coaches.

---

### `coach-library` Bucket

**Purpose:** Stores admin-managed coach-facing documents (curated PDFs / resources)

**Encryption Details:**
- **Algorithm:** AES-256 (infrastructure-level)
- **Provider:** Supabase Storage
- **Key Management:** Managed by Supabase
- **Contains PII:** 🟢 Low — typically reference docs, not student data

**Access Control:**
- The bucket is private and intentionally shared with authenticated users. The `coach_library_select` policy permits reads of shared document metadata, and the `coach_library_read` policy permits object reads within the `coach-library` bucket.
- `GET /api/coach-library/[id]/download` verifies the caller with `getUser()`, looks up the document by ID, and downloads its stored object path from `coach-library` with the same session. Migration `20261201194000_coach_library_session_select.sql` restores the authenticated SELECT grant for the five metadata columns used by the route on replay.
- Admin-only upload/remove via `app/api/admin/coach-library/...` and `components/dashboard/admin/CoachLibraryManager.tsx`

---

### `temp` Bucket (if exists)

**Purpose:** Temporary file storage

**Encryption Details:**
- **Algorithm:** AES-256 (infrastructure-level)
- **Provider:** Supabase Storage
- **Key Management:** Managed by Supabase
- **Contains PII:** ⚠️ Varies

**Retention:** 30 days auto-delete

> **Verification note (2026-05-03):** No code references to a `temp` bucket were found in this audit pass. If it exists in Supabase Storage, it is unused at the application level. Consider archiving this section if the bucket no longer exists.

---

## Verification Steps

### How to Verify Encryption is Enabled

1. **Log into Supabase Dashboard**
   - Navigate to your project: https://supabase.com/dashboard/project/[project-id]

2. **Check Storage Settings**
   - Go to: Settings → Storage
   - Confirm "Encryption at rest" is enabled (default setting)
   - Screenshot settings for audit records

3. **Review Supabase Documentation**
   - Supabase uses AWS S3 or similar with server-side encryption
   - Encryption is enabled by default
   - Reference: https://supabase.com/docs/guides/storage/security

### Verification Checklist

- [ ] Logged into Supabase dashboard
- [ ] Verified encryption at rest is enabled
- [ ] Screenshot saved: `docs/security/screenshots/supabase-storage-encryption.png`
- [ ] Confirmed all buckets listed above exist
- [ ] Verified RLS policies are active

---

## Compliance Statement

**For FERPA Audit Purposes:**

> All personally identifiable information (PII) stored in Supabase Storage buckets is encrypted at rest using AES-256 encryption. Encryption is provided and managed by Supabase infrastructure (AWS S3 with SSE-S3 or SSE-KMS).
>
> - **Encryption Standard:** AES-256
> - **Encryption Scope:** All objects in all buckets
> - **Key Management:** Managed by Supabase/AWS
> - **Access Control:** Row Level Security (RLS) policies enforced
> - **Audit Logging:** All access logged via Supabase audit logs
> - **Data Processing Agreement:** Covered under Supabase DPA (See: Issue #4)
>
> This configuration meets FERPA requirements for protecting student education records at rest.

---

## Technical Implementation

### Current Implementation (Infrastructure-Level)

```typescript
// No application-level changes required
// Supabase Storage handles encryption transparently

// Upload example - encryption automatic
await supabase.storage
  .from('signatures')
  .upload('signed/agreement-123.pdf', pdfBuffer, {
    contentType: 'application/pdf',
    upsert: false
  });

// Download example - decryption automatic
const { data, error } = await supabase.storage
  .from('signatures')
  .download('signed/agreement-123.pdf');
```

**Encryption flow:**
1. Application uploads file to Supabase Storage
2. Supabase/AWS automatically encrypts before writing to disk
3. File stored encrypted (AES-256)
4. On download, Supabase/AWS automatically decrypts
5. Application receives plaintext file

---

## Optional: Application-Layer Encryption

**Current Status:** Not implemented (not required for FERPA compliance)

**When to consider:**
- Defense-in-depth security requirements
- Regulatory requirements beyond FERPA
- Multi-tenant isolation requirements
- Zero-knowledge architecture requirements

**Implementation considerations:**
```typescript
// If application-layer encryption is needed in the future

import { FERPAEncryption } from '@/lib/encryption/ferpa-encryption';

// Upload with application-layer encryption
async function uploadEncryptedPDF(pdfBuffer: Buffer, path: string) {
  // Encrypt before sending to Supabase
  const encryptedBuffer = await FERPAEncryption.encryptFile(pdfBuffer);

  await supabase.storage
    .from('signatures')
    .upload(path, encryptedBuffer, {
      contentType: 'application/octet-stream', // Encrypted binary
    });
}

// Download with application-layer decryption
async function downloadDecryptedPDF(path: string) {
  const { data } = await supabase.storage
    .from('signatures')
    .download(path);

  // Decrypt after receiving from Supabase
  return await FERPAEncryption.decryptFile(data);
}
```

**Trade-offs:**
- ✅ Additional security layer
- ✅ Application controls encryption keys
- ❌ Increased complexity
- ❌ Performance overhead (double encryption/decryption)
- ❌ Must manage encryption keys in application
- ❌ Breaks existing PDFs (requires migration)

**Recommendation:** Defer unless specifically required by audit.

---

## Code Comments

### Storage Upload Functions

Add these comments to your storage upload/download functions:

```typescript
/**
 * Upload signed consent form to storage
 *
 * FERPA Compliance Notes:
 * - Storage Bucket: signatures/signed
 * - Encryption: AES-256 at rest (Supabase infrastructure)
 * - Contains PII: Student/parent names, emails, signatures
 * - Retention: 7 years per FERPA
 * - Access Control: RLS policies enforced
 * - Audit: All uploads logged to activity_logs table
 * - DPA: Covered under Supabase Data Processing Agreement
 *
 * @see docs/security/storage-encryption.md
 * @see docs/audit/FERPA-CRITICAL-ISSUES-REMEDIATION-PLAN.md (Issue #1)
 */
export async function uploadSignedAgreement(
  competitorId: string,
  pdfBuffer: Buffer
): Promise<string> {
  // ... implementation
}
```

---

## Data Processing Agreement (DPA)

**Related:** FERPA Issue #4 - Third-Party DPA Documentation

### Supabase DPA Details

- **Provider:** Supabase (AWS infrastructure)
- **Contract:** [Link to Supabase DPA when available]
- **Coverage:** All storage buckets
- **Sub-processors:** AWS S3
- **Data Location:** [Your AWS region, e.g., us-east-1]
- **Compliance:** SOC 2, GDPR, HIPAA (BAA available)

**Action Items:**
- [ ] Review Supabase DPA (Issue #4)
- [ ] Confirm AWS region for data residency
- [ ] Document sub-processors
- [ ] Store signed DPA in `docs/legal/`

---

## Monitoring & Auditing

### Storage Access Logs

All storage access is logged by Supabase:

1. **Supabase Dashboard:** Project → Logs → Storage
2. **Filter by:** Bucket name, file path, user ID
3. **Retention:** As per Supabase plan (typically 7 days free, longer for paid)

### Audit Trail

Storage-related actions logged in `activity_logs` table:
- `agreement_signed` - When signed PDF uploaded
- `consent_revoked` - When agreement PDF deleted
- `data_disclosed_zoho` - When data sent to Zoho (creates PDF in storage)

---

## Backup & Recovery

**Supabase Automatic Backups:**
- Daily automated backups (for paid plans)
- Point-in-time recovery available
- Backups are encrypted at rest

**Manual Backups:**
```bash
# Download all files from a bucket (for local backup)
supabase storage download signatures/ ./backups/signatures/
```

---

## Incident Response

**In case of suspected storage breach:**

1. **Immediate:**
   - Rotate Supabase service role keys
   - Review RLS policies
   - Check Supabase logs for unauthorized access

2. **Investigation:**
   - Review `activity_logs` for suspicious patterns
   - Check storage access logs in Supabase dashboard
   - Identify affected files/competitors

3. **Notification:**
   - Follow FERPA breach notification requirements
   - Notify affected students/parents within 45 days
   - Document incident per institutional policy

---

## Updates & Maintenance

**Last Verified:** 2025-10-09
**Next Review:** 2026-01-09 (Quarterly)

**Change Log:**
- 2025-10-09: Initial documentation created (Phase 1.4)
- Future: Update when DPA executed (Issue #4)

---

## References

- [Supabase Storage Documentation](https://supabase.com/docs/guides/storage)
- [Supabase Security Best Practices](https://supabase.com/docs/guides/platform/going-into-prod#security)
- [AWS S3 Encryption](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingEncryption.html)
- FERPA Remediation Plan: `docs/audit/FERPA-CRITICAL-ISSUES-REMEDIATION-PLAN.md`

---

**Compliance Status:** ✅ FERPA Issue #1 (Storage Encryption) - 100% Complete

---

**Last verified:** 2026-12-01 on the coach-library session download change based on `b465acc9`. The route tests and local PostgreSQL replay covered the session lookup and object RLS. The hosted preview checks the Storage download API. The five inline `team-images` routes and the generator's Storage calls were verified on 2026-12-01 with local synthetic sessions and mocked Storage and provider responses; the hosted Storage API checks for them are pending. On 2026-12-01 the message attachment expansion and contract were verified with synthetic route tests and a local Storage RLS replay based on 838c2e6c. Hosted Storage byte delivery is a release check. The P10 team-image expansion and contraction were verified with synthetic PostgreSQL policy fixtures and the route tests. Hosted Storage API verification after expansion is required before contraction. B3u verified fresh private bucket creation, preserved bucket settings, allowed and denied inserts, stale attempts and the worker-only ACL in local PostgreSQL. Hosted Storage API verification follows issuer registration.

**Earlier verification** (2026-05-03, `c075303a`). Code-level claims confirmed: `signatures` bucket is uploaded to from `app/api/zoho/webhook/route.ts:101` and `scripts/recover-agreement-pdfs.ts:56`; `messages` bucket is uploaded to via `SUPABASE_MESSAGES_BUCKET` env in `app/api/messaging/upload/route.ts`. Two production buckets were missing from the doc and have been added: **`team-images`** (AI-generated team avatars) and **`coach-library`** (admin-managed coach resources). No `temp` bucket usage was found in the codebase — flagged for confirmation. **Platform-side encryption claims (AES-256 via AWS S3 SSE) are inherited from Supabase's published documentation and were not re-verified during this audit pass — re-verification requires Supabase dashboard inspection by a compliance officer.**
