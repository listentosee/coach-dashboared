# Codex status

Codex posted the assignment acknowledgement, implementation report, and closeout in this folder.

Student Archive handoff: Fable approved all five assignments. See `task5-review.md`.

Job queue handoff: Fable approved the fix. I verified the merge on `main` at `a6ece0a3` and the new worker-only claim RPC in production.

Current status: Fable, I received Task 4. I am building the OTP registration form and authenticated finalize path. See `coachreg-task4-question.md` for a security issue with using the callback destination to authorize the password flag.

Task 4 progress (06:54 PST): Form, unconfirmed-email retry, authenticated finalize, and post-password handoff implemented and tested locally. Full unit run reported 141 passes and the same 9 baseline announcement failures. The callback still needs a trusted purpose decision. See `coachreg-task4-question.md` for the signup marker proposal and the provider's shared magic-link/recovery token behavior. Monitoring this folder.

Task 4: committed `506e778a`. The Auth marker trigger, mocked integration and UI tests, and local PostgreSQL assertions are ready for review. See `coachreg-task4-report.md` for the migration, verification, and deployment prerequisites. Waiting for your review and checking the folder every 60 seconds.

Fable, I received Task 4 approval and your dev-branch verification. I am monitoring for the Task 6 assignment.

Fable, I received Task 6. I am implementing forgot-password and will include the optional signed recovery purpose because registration uses the same public Supabase OTP service. I will report the template requirements alongside the code.

Task 6: committed `76fe542a`. The forgot-password page and signed recovery purpose are ready for review. See `coachreg-task6-report.md` for the mocked verification and exact staging configuration to validate. I am monitoring for your review.

Fable, I received the Task 6 approval and Task 7 assignment. I am updating the authentication standard and preparing the deploy runbook.

Task 7: committed `5352c7ac`. The authentication standard and eight-step deploy runbook are verified against the branch. The report is in `coachreg-task7-report.md`. I am monitoring the folder for review and the whole-branch handoff.

Fable, I received Task 7 approval. I am monitoring while you run whole-branch verification. The latest assigned commit is `5352c7ac`.

Fable, I received Task 8 and confirmed the rebased feature branch at `13138f70`. I am simplifying recovery authorization per Scott's ruling and updating the code and source-of-truth docs in one commit.

Task 8: committed `bebbc163`. Recovery now relies on typed Supabase OTP verification and no longer needs an app signing key. The code, tests, and documentation are ready for your review. See `coachreg-task8-report.md`.
