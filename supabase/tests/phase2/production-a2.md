# Phase 2 A2 production issuer rotation rehearsal

The release owner runs this rehearsal only after the main freeze is lifted, the production environment is ready, and the positive A1 controls pass on project `ejoplrkrqvddiklwsfoj` with P2.1 applied. Use the protected production deployment of git `main`. Workload tokens are used only for read-only synthetic fixture checks. The operator verifies no business route depends on either issuer before rotation and has a reviewed recovery window. The deleted staging environment provides historical receipts.

| Role | Production KMS issuer ID | Workload subject |
| --- | --- | --- |
| `coach_app` | `cee292e6-a611-4282-8b6d-04ae1c3f71f3` | `e5b33835-4f37-46e6-96f2-397fe15c92b9` |
| `coach_admin` | `4f54d39d-a664-4401-9440-cb3ccfb7e5c3` | `5dbdf99b-90f8-457e-bbc6-a02bee8700de` |

Check the active production deployment, both Production-only grants and both registered production issuers first. The production trust list contains neither former staging issuer. Confirm the A1 scoped fixture is the only probe read and both workload subjects remain absent from Auth users and profiles. Do not create or update actual coach accounts. Keep the observer in its approved nonenforcing mode throughout.

## Probe contract

Send a protected POST to `/api/internal/phase2/scoped-role-probe`. Use the same operator gate as A1 and add both expected public key ID headers.

| Header | Value |
| --- | --- |
| `x-phase2-app-expected-kid` | The public key ID expected to sign for `coach_app` at this checkpoint. |
| `x-phase2-admin-expected-kid` | The public key ID expected to sign for `coach_admin` at this checkpoint. |

A passing checkpoint gives HTTP 200 with `ok: true`, both `expectedSigningKeyMatches: true`, both fixture `rpcStatus: 200`, and all A1 evidence Booleans true. A valid token with an unexpected key produces a false match and stops that role before its fixture read. The other role still completes. Both comparison headers are required when either is present. Their values do not select a signer or change token claims. The probe returns no key IDs, token, signature or upstream error text. The response without comparison headers retains the A1 shape.

## Checkpoints and operator recovery

1. Record the verified configuration and active public key IDs, running the baseline probe for both roles. Keep the known-good production deployment and configuration receipt. Your approved window covers one issuer.
2. Stage an ES256 key with manual activation and a grace interval of at least one hour. Keep the other issuer unchanged. Record when public JWKS contains both the original active and pending key IDs. Repeat the original-active positive probe for both roles. [Vercel key stages and grace](https://vercel.com/docs/kms/concepts/key-rotation#rotation-stages)
3. Confirm the selected issuer’s production Supabase provider entry resolves the pending public key, using the approved management view. Supabase documents an allowance of up to 30 minutes for propagation. If resolved trust is incomplete or unobservable, stop before activation. Any delete/re-add trust recovery requires separate operator approval because it interrupts that issuer while the registration is absent. Preserve the other trusted provider and repeat the old active proof before proceeding. [Supabase signing-key propagation](https://supabase.com/docs/guides/auth/third-party/overview#limitations) · [Provider integrations](https://supabase.com/docs/reference/api/v1-list-project-tpa-integrations)
4. Activate only the pending key whose trust was verified. Switch only that role’s expectation in the probe. Record the first signed new-key read and the unaffected sibling role’s passed check. Monitor normal session and worker health through independent existing checks. Keep probe tokens and Authorization headers out of all logs and receipts.
5. Verify public-key overlap through JWKS and retirement after the grace interval. The previous key stops signing at activation. It can still verify unexpired earlier tokens while published. The route neither exports nor stores prior tokens. Record actual hosted acceptance of an unexpired old token only if the release owner observed it inside a separately approved isolated in-memory probe. Report public overlap and token expiry separately.
6. If anything fails, stop further key activation. Before activation the existing key remains the signer. After activation, re-establish trust for the actual active signer through the owner-reviewed Supabase entry refresh, then recheck both roles and normal traffic. Vercel documents activation of a pending key. An application redeploy or rollback does not reactivate a previous signer. Preserve the old key’s verification window and the sibling issuer. Repeat for the other issuer only once the first receipt and recovery posture are accepted. [Vercel activation behavior](https://vercel.com/docs/kms/concepts/key-rotation#rotate-with-the-api)

For each phase of the run, retain only date/time, deployment commit, verified environment, public issuer and key identifiers, presence flags, role check Booleans, duration, status and recovery outcome. Complete authorized fixture cleanup after the associated positive checks. No hosted run occurs as part of local branch preparation.
