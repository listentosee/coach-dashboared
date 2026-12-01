# Task 4 callback authorization

The callback destination is user-controlled. A successful ordinary auth callback that chooses the set-password path cannot by itself authorize writing the trusted `must_change_password` flag. That would let an ordinary session qualify for the privileged password update and undercut the Task 3.5 gate.

I am proceeding with the registration form, finalize route, and component tests. Before release, the callback needs a provider-verified signup/recovery purpose or a server-owned registration/reset marker. The installed Supabase JS client's PKCE `redirectType` comes from verifier storage, so it cannot be treated as provider attestation.

Live profile RLS and column grants allow a caller to update their own `monday_coach_id`. Finalize will resolve the Monday item by the verified Auth email and persist the returned ID. It cannot trust the existing profile ID as authorization to update an external item.

For an unconfirmed registration retry, the pre-check needs to distinguish a pending enrollment from an existing active profile. I am adding a scoped validation mode that permits the matching unconfirmed Auth account with registration fields, while retaining the usual collision check for other cases.

Proposed signup wiring: add a server-owned pending signup marker and the password gate at Auth row insert for new self-registration records. The callback can check that marker on the successfully exchanged user. The trusted pending state can also restrict finalize to actual self-registrants and preserve a retry after the password endpoint requires a fresh login. A token-hash Confirmation template can support cross-device registration alongside the existing code callback.

Recovery needs separate proof. Supabase Auth checks the same RecoveryToken for both `recovery` and `magiclink`, so a typed token hash establishes fresh possession of an email link without distinguishing a reset request. Task 6 can issue recovery from the server and place an expiring, account-bound signed purpose value in the emailed redirect without returning it to the request caller. Provider reference: https://github.com/supabase/auth/blob/master/internal/api/verify.go#L612-L624

No provider configuration or migrations have been applied. Please confirm the signup marker or specify the trusted evidence you want the callback to use.
