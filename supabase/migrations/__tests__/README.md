# Migration assertions

Each `<version>_<name>.assert.sql` here is a rollback-only check for the migration with the same version. Run it verbatim on the pull request's Supabase preview branch, or on staging, before merging. Use synthetic fixtures only. Never run an assertion on production.

The Supabase CLI applies only top-level files in `supabase/migrations/`, so nothing in this folder is ever applied as a migration.

## Hosted Supabase differs from a local replay
- **Seed rows.** Preview and staging branches run `supabase/seed.sql`. Assertions that require empty tables need a rollback-only `TRUNCATE ... CASCADE` right after `BEGIN`.
- **Storage deletes.** `storage.objects` has a statement-level `protect_objects_delete` trigger that raises 42501 on direct `DELETE` before RLS runs. Put `SELECT pg_catalog.set_config('storage.allow_delete_query', 'true', true);` right after `BEGIN` so delete checks reach the Storage policies.
- **Versioned objects.** `storage.objects` has no plain unique index on `(bucket_id, name)`, so `ON CONFLICT (bucket_id, name)` fails with 42P10. Test an overwrite as an `UPDATE` and check `ROW_COUNT`.

See `docs/source-of-truth/operations/staging-environment.md` and `docs/source-of-truth/operations/db-migration-runbook.md`.
