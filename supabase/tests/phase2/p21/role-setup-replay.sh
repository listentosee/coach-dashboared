#!/usr/bin/env bash
# Replay only on a dedicated disposable PostgreSQL container, never a hosted preview.
set -euo pipefail

container=${1:-}
if [[ $# -ne 1 || $container != codex-coach-p21-* ]] ||
   [[ $(docker inspect --format '{{.HostConfig.NetworkMode}}' "$container") != none ]]; then
  printf '%s\n' 'Supply a dedicated codex-coach-p21-* PostgreSQL container using --network none.' >&2
  exit 1
fi

repo_root=$(cd -- "$(dirname -- "$0")/../../../.." && pwd)
migration="$repo_root/supabase/migrations/20261202170000_prepare_scoped_database_roles.sql"
assertion="$repo_root/supabase/migrations/__tests__/20261202170000_prepare_scoped_database_roles.assert.sql"

fixture_psql() {
  docker exec -i "$container" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

snapshot_memberships() {
  fixture_psql <<'SQL'
SELECT r.rolname, r.oid, m.member, m.grantor, m.admin_option, m.inherit_option, m.set_option
FROM pg_catalog.pg_roles r
JOIN pg_catalog.pg_auth_members m ON m.roleid = r.oid
WHERE r.rolname IN ('coach_app', 'coach_admin')
ORDER BY r.rolname, m.member, m.grantor;
SQL
}

expect_rejection() {
  local setup=$1
  local expected=$2
  local result
  # Keep the perturbation in the same transaction as the exact generated
  # migration body. A failure closes psql and rolls back both.
  if result=$({
    printf 'BEGIN;\n%s\n' "$setup"
    sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' "$migration"
    printf 'ROLLBACK;\n'
  } | fixture_psql 2>&1); then
    printf 'Unexpectedly accepted %s\n' "$setup" >&2
    exit 1
  fi
  if [[ $result != *"$expected"* ]]; then
    printf '%s\n' "$result" >&2
    exit 1
  fi
}

if [[ $(fixture_psql -c "SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('coach_app', 'coach_admin')") != 0 ]]; then
  printf '%s\n' 'Start with the Phase 1 baseline and unused scoped role names.' >&2
  exit 1
fi

fixture_psql < "$migration"
first=$(snapshot_memberships)
fixture_psql < "$migration"
[[ -n $first && $first == "$(snapshot_memberships)" ]]
fixture_psql < "$assertion"

expect_rejection 'ALTER ROLE coach_app CONNECTION LIMIT 0;' 'Existing scoped role attributes do not match: coach_app'
expect_rejection 'GRANT coach_app TO authenticated WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;' 'Existing scoped role memberships do not match: coach_app'
[[ $first == "$(snapshot_memberships)" ]]
fixture_psql < "$assertion"

printf '%s\n' 'Scoped role migration rerun preserved membership and rejected both conflicting states.'
