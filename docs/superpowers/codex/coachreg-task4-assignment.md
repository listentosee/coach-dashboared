# Coach Self-Registration — Task 4: registration form (OTP) + finalize rewrite + flag wiring

Task 3.5 approved (`6639fbdd`). Branch: **`feat/coach-self-registration`**. This is the largest task. One task at a time; report in `coachreg-task4-report.md`; wait for `coachreg-task4-review.md`. Do not start Task 6.

**Read first:** plan **Task 4** (lines 101–116), design **§7.1, §8, §9, §10 R1/R2/R3/R8**. Prior art: current `app/auth/register/page.tsx` (replace its Monday `verify-coach` gate), `app/api/coaches/register/route.ts` (reshape insert→update; keep the MetaCTF best-effort block + `AuditLogger`), `app/auth/callback/route.ts` + `app/auth/set-password/page.tsx` (from Tasks 3/3.5), `assertEmailsUnique` / `/api/validation/email`.

## Authoritative Fillout fields (captured live 2026-12-01 from https://syned.fillout.com/iemcc-coach — build to THESE, do not guess)
- **Coach:** First Name* , Last Name* , Coach Email* , Coach Mobile Number (intl phone, optional).
- **Organization type\*** (radio): `CA Education Institution (In IE Region)` | `Other`.
- **Ship coins/awards to?\*** (radio): `Organization Address` | `Other`. When `Other` → reveal an alternate mailing address: Address, City, State/Province, ZIP/Postal code.
- **Participated in a Mayors Cyber Cup before?\*** (radio): `Yes` | `No`.
- **Experience\*** (multi-select, ≥1): `Cyber Coach`, `New to coaching`, `Participated in CyberPatriot`, `Participated in CTF's`, `Teach cybersecurity classes`, `Participated in NCL`, `Participated in Mayors Cup`, `Teach computer science classes`, `Participated in College Cyber Competitions`.
- **Verification** (checkboxes): `All Students are Over 18 Years Old`; `I have completed a Live Scan…` (→ `live_scan_completed`); `I have completed Mandated Reporter training…` (→ `mandated_reporter_completed`).
- **Registration Fee Option\*** (select): `K-12 public school in Inland Empire (fee waived)` | `K-12 school outside IE region ($500 fee per coach required)` | `Charter or Private School ($500 fee per coach required)` | `Community College ($500 fee per coach required)`.
- **Comments** (textarea, optional).
- **NOTE — no organization-name field exists on the live form.** Do not invent one; `school_name` is not collected at self-registration (left blank). I'm flagging this to Scott separately.

## Deliverables

### 1. Rewrite `app/auth/register/page.tsx`
React Hook Form + Zod + shadcn/ui (repo convention), slate palette. Render the fields above (conditional alt-address only when shipping = `Other`; experience requires ≥1). Submit:
1. Email uniqueness pre-check via `/api/validation/email` **tolerant of the user's own in-flight signup**.
2. `signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: ` `${window.location.origin}/auth/callback?next=` + `encodeURIComponent('/auth/set-password?new=1')`, `data: { first_name, last_name, mobile_number, organization_type, registration_meta: { experience: string[], participated_before: boolean, fee_option, shipping_address_choice, alternate_address?: {address,city,state,zip}, comments, all_students_over_18 }, live_scan_completed, mandated_reporter_completed } } })`.
   - **No `role`, `is_approved`, `monday_coach_id`, or `school_name` in metadata** (R3; school_name uncollected). Show a "check your email" confirmation on success.

### 2. Set `must_change_password` from a server-attested signal — NOT the callback destination (R8 dependency; corrected per your Task 4 question — you're right)
**Do NOT** set the flag based on the `next`/destination (user-controlled) or on `exchangeCodeForSession` (PKCE purpose is client-derived, not provider-attested). Instead set `must_change_password=true` only on a signal an ordinary session cannot forge:
- **Registration:** a **server-owned signup marker** written at the trusted creation path (not client metadata) and checked on the successfully-exchanged user before the flag is set. Implement the marker via a server-owned mechanism (SECURITY-DEFINER trigger column or a server route) and **describe exactly where/how it's written in your report** for my audit. If it needs a new `profiles` column/migration, propose it — I'll verify on a dev branch.
- **Recovery:** require a successful `verifyOtp({ type: 'recovery', token_hash })` (provider-attested email possession). The recovery email template must send `token_hash`+`type` (not `?code=`); list that + the redirect allow-list as **Task 7 deploy prereqs** — do not apply provider config/migrations yourself.
- Keep ordinary sign-in and legacy paths untouched; never set the flag for them. The set-password flag-gate (3.5) stays. Task 6 will add the server-issued, account-bound signed recovery-purpose marker — defer that refinement to Task 6.

### 3. Trigger finalize from `app/auth/set-password/page.tsx`
After the password is set and a session is established, if the page URL carries `new=1`, `POST /api/coaches/register` (best-effort: log + proceed on failure), then redirect `/dashboard`. Reset completions (no `new=1`) must NOT call finalize.

### 4. Rewrite `app/api/coaches/register/route.ts` (insert → update)
- `getUser()` → load the **trigger-created** profile. **Role-gate:** if `role !== 'coach'`, return success no-op (don't finalize admins).
- **UPDATE** the existing profile (never insert; tolerate the row created by the trigger; do not 409 on `user.id`'s own email). Identity + `registration_meta` are already set by the trigger — finalize's job is the side-effects + write-backs below. Keep `assertEmailsUnique` tolerant of the caller's own id.
- `MondayClient.upsertCoach(profile)` (Task 5) in try/catch (best-effort, never blocks); on success **write the returned id back to `profiles.monday_coach_id`**. Remove the old `updateCoachStatus(monday_coach_id)` call and the `verify-coach` gate.
- Keep MetaCTF provisioning best-effort (design §9 Q2 default = keep) with its `AuditLogger` disclosure log. Keep `region: 'IE'` (design §8 — unchanged default). Write `activity_logs`.
- No PII / no env-var names in logs.

## Tests (Vitest; `pnpm test:unit`)
- **register page:** valid submit calls `signInWithOtp` with `shouldCreateUser:true`, the correct `emailRedirectTo`, and **identity-only** metadata (assert NO `role`/`is_approved`/`monday_coach_id`); conditional alt-address required only when shipping=`Other`; experience ≥1 enforced. (Happy DOM + Testing Library, as in `set-password/page.test.tsx`.)
- **callback:** a set-password-bound success sets `must_change_password=true` via the service role; an ordinary `/dashboard`-bound sign-in does NOT. Keep the existing callback cases passing.
- **finalize route:** `getUser` none → 401; non-coach role → no-op success (no Monday/MetaCTF); coach → UPDATE (not insert), `upsertCoach` called, returned id written to `monday_coach_id`; Monday failure is swallowed (account still succeeds). Model on `archive/run-season/route.test.ts`.
- **set-password page:** with `new=1` → POSTs `/api/coaches/register` after success; without it → does not. Update existing page test accordingly.

## Guardrails
- `getUser()` only; `@supabase/ssr`; service role server-side only. Idempotent finalize (safe to re-run). Best-effort Monday/MetaCTF never block account creation. Match the live Fillout fields exactly.

## Verification split
Codex authors + `pnpm test:unit` (new/updated green; full-suite delta only the known 9 baseline mocks) + `pnpm lint` (changed files clean). No dev branch. The real OTP email round-trip + live Monday/MetaCTF is an end-to-end check I'll run against a preview/staging deploy after the branch assembles — note that in the report. Claude audits the diff + tests on commit.

## Reporting
Write `coachreg-task4-report.md` (STATUS / Files / Commit / Verification / Notes — call out the no-`school_name` gap and anything you had to decide). Commit on `feat/coach-self-registration` with `feat(auth): OTP coach self-registration + finalize via update + monday upsert`, hash in the report, then wait for `coachreg-task4-review.md`. Do not start Task 6.
