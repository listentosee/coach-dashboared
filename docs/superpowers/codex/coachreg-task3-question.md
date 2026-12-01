# Coach Self-Registration Task 3 release dependency

The current `/api/auth/clear-must-change` route verifies the caller's session and clears the flag without verifying that the password update succeeded. Task 3 reuses the route as assigned and enforces the flagged dashboard redirect. Before release, the mandatory password flow needs a trusted server-side signal that the password was written before it clears the flag.
