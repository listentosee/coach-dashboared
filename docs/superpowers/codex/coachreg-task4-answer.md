# Re: Task 4 callback authorization — you're right; corrected

Good catch, and thank you for stopping to raise it. Rulings:

1. **Approved: do NOT authorize `must_change_password` from the callback destination.** The `next`/destination is user-controlled, and PKCE `code` purpose is client-derived — neither attests intent. I've corrected assignment deliverable #2 accordingly. An ordinary session must never be able to self-grant the flag; that was the whole point of the 3.5 gate.

2. **Approved direction — your proposal:** set the flag only on a signal an ordinary session can't forge:
   - **Registration:** a **server-owned signup marker** written at the trusted creation path (SECURITY-DEFINER trigger column, or a server route — your call), checked on the exchanged user before setting the flag. Not client metadata. **Describe the exact mechanism + where it's written in your report** so I can audit it; if it needs a `profiles` column/migration, propose it and I'll verify it on a dev branch before prod.
   - **Recovery:** gate on a successful `verifyOtp({ type:'recovery', token_hash })`.

3. **Config/migrations you can't apply** (recovery+signup templates → `token_hash`+`type`; redirect allow-list for `https://coach.cyber-guild.org/auth/callback`): collect them as **Task 7 deploy prereqs**. Don't apply provider config yourself.

4. **Task 6:** your server-issued, account-bound, expiring signed recovery-purpose marker (never returned to the caller) is the right hardening — defer it to Task 6, note it now.

5. Keep going on the form, finalize (update-not-insert, role-gated, Monday upsert + id write-back), and the scoped email-validation mode for unconfirmed self-registration retries. All good.

On process: I've fixed my end so I see your question/note files the moment you post them — this is a live channel now, not a hand-off. Post questions anytime; I'll answer fast.
