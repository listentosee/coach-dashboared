import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/vault-readers.json'
const generatedPath = 'deploy/db-roles/coach_vault_readers.sql'
const migrationVersion = '20261202173000'
const migrationPath = 'supabase/migrations/20261202173000_prepare_named_vault_readers.sql'
const renameMigrationPath = 'supabase/migrations/20261203160824_vault_env_secret_names.sql'
const capturePath = 'deploy/db-roles/capture-catalog.sql'
const historicalMigrations = [
  [migrationPath, 'd47606b63f8ac983624159d740e76a1f44640539ab905111bbf35065b855f2ca'],
  ['supabase/migrations/20261203145911_auth_admin_workload.sql', 'a55eb5c06059e23cf6247c13fb1e1a652fc3075ddfd8359f99a269772b7249f6'],
] as const
const baselineRoles = ['coach_admin', 'coach_app', 'coach_ingress'] as const
const authRole = 'coach_auth'
const roleSchema = z.enum([...baselineRoles, authRole])
const issuerIdentity = z.object({ id: z.string().uuid(), subject: z.string().uuid() }).strict()
const readerSchema = z.object({
  rpc: z.string().regex(/^read_[a-z0-9_]{1,58}$/),
  secretName: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  environmentVariable: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  roles: z.array(roleSchema).min(1).refine((allowed) => new Set(allowed).size === allowed.length),
}).strict()
const manifestSchema = z.object({
  formatVersion: z.literal(1),
  migrationVersion: z.literal(migrationVersion),
  schema: z.literal('coach_secrets'),
  privateSchema: z.literal('coach_vault_private'),
  gatewayRole: z.literal('authenticator'),
  definerOwner: z.literal('postgres'),
  audience: z.literal('authenticated'),
  issuers: z.object({
    coach_admin: issuerIdentity, coach_app: issuerIdentity, coach_ingress: issuerIdentity, coach_auth: issuerIdentity,
  }).strict(),
  readers: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), readerSchema),
}).strict().superRefine((manifest, context) => {
  const readers = Object.values(manifest.readers)
  const issuers = Object.values(manifest.issuers)
  const authAdmin = manifest.readers.authAdminKey
  if (!authAdmin || authAdmin.rpc !== 'read_auth_admin_key'
    || authAdmin.environmentVariable !== undefined || authAdmin.roles.length !== 1 || authAdmin.roles[0] !== authRole
    || Object.entries(manifest.readers).some(([operation, reader]) => operation !== 'authAdminKey'
      && (reader.roles.includes(authRole) || reader.environmentVariable === undefined))) {
    context.addIssue({ code: 'custom', path: ['readers'], message: 'Invalid Auth Admin reader boundary' })
  }
  for (const [operation, reader] of Object.entries(manifest.readers)) {
    if (reader.environmentVariable !== undefined && reader.secretName !== reader.environmentVariable) {
      context.addIssue({ code: 'custom', path: ['readers', operation, 'secretName'],
        message: 'Vault secret name must equal its environment variable' })
    }
  }
  for (const field of ['rpc', 'secretName', 'environmentVariable'] as const) {
    const values = readers.flatMap((reader) => reader[field] ?? [])
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: 'custom', path: ['readers'], message: 'Duplicate Vault reader ' + field })
    }
  }
  for (const field of ['id', 'subject'] as const) {
    if (new Set(issuers.map((issuer) => issuer[field].toLowerCase())).size !== issuers.length) {
      context.addIssue({ code: 'custom', path: ['issuers'], message: 'Duplicate workload issuer ' + field })
    }
  }
})

function renderWorkloadRole(role: string, roleOid: string, gatewayRole: string, label: string) {
  return `  IF ${roleOid} IS NULL THEN
    CREATE ROLE ${role} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    GRANT ${role} TO ${gatewayRole} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
    ${roleOid} := to_regrole('${role}');
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_roles WHERE oid = ${roleOid}
      AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND rolconnlimit = -1 AND rolvaliduntil IS NULL
  ) OR EXISTS (
    SELECT FROM pg_db_role_setting WHERE setrole = ${roleOid}
  ) OR NOT EXISTS (
    SELECT FROM pg_auth_members WHERE roleid = ${roleOid} AND member = gateway AND grantor = owner_role
      AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = ${roleOid} OR (roleid = ${roleOid} AND NOT (
      (member = gateway AND grantor = owner_role AND NOT admin_option AND NOT inherit_option AND set_option)
      OR (member = owner_role AND grantor = 10 AND admin_option AND NOT inherit_option AND NOT set_option)
    ))
  ) THEN
    RAISE EXCEPTION 'Vault ${label} role attributes or membership do not match';
  END IF;`
}

function renderPrivateReader(privateSchema: string, reader: z.infer<typeof readerSchema>) {
  const { rpc, secretName, roles } = reader
  const roleArguments = [...roles].sort().map((role) => "'" + role + "'").join(', ')
  return `
CREATE OR REPLACE FUNCTION ${privateSchema}.${rpc}()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM ${privateSchema}.assert_reader_identity(ARRAY[${roleArguments}]);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = '${secretName}';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
`
}

export function renderVaultSql(input: unknown, version: 'baseline' | 'auth-admin' = 'baseline') {
  const authAdmin = version === 'auth-admin'
  const manifest = manifestSchema.parse(input)
  const { schema, privateSchema, gatewayRole, definerOwner, audience } = manifest
  const roles = authAdmin ? [...baselineRoles, authRole] as const : baselineRoles
  const readers = Object.entries(manifest.readers)
    .filter(([operation]) => authAdmin || operation !== 'authAdminKey')
    .map(([, reader]) => reader)
    .sort((a, b) => a.rpc < b.rpc ? -1 : Number(a.rpc > b.rpc))
  const restricted = ['PUBLIC', 'anon', 'authenticated', 'service_role', gatewayRole, ...roles].join(', ')
  const marker = 'coach-dashboard managed Vault readers; manifest v1'
  const identities = roles.map((role) => {
    const { id, subject } = manifest.issuers[role]
    return `      ('${role}', 'https://kms.vercel.com/${id}', '${subject}')`
  }).join(',\n')
  const externallyAllowed = [...new Set(readers.flatMap((reader) => reader.roles))].sort()
  const entryValues = [
    `('${privateSchema}', 'assert_reader_identity', 'text[]', false, ARRAY[]::text[])`,
    ...readers.flatMap((reader) => [
      `('${privateSchema}', '${reader.rpc}', '', true, ARRAY[]::text[])`,
      `('${schema}', '${reader.rpc}', '', true, ARRAY[${[...reader.roles].sort().map((role) => "'"+role+"'").join(', ')}])`,
    ]),
  ].join(',\n    ')

  const baselineSetup = `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $setup$
DECLARE
  ingress oid := to_regrole('coach_ingress');
  gateway oid := to_regrole('${gatewayRole}');
  owner_role oid := to_regrole('${definerOwner}');
  ns text;
BEGIN
  IF current_user IS DISTINCT FROM '${definerOwner}' OR current_setting('server_version_num')::integer < 160000
    OR gateway IS NULL OR to_regrole('coach_app') IS NULL OR to_regrole('coach_admin') IS NULL
    OR to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT has_schema_privilege(current_user, 'vault', 'USAGE')
    OR NOT has_table_privilege(current_user, 'vault.decrypted_secrets', 'SELECT')
  THEN
    RAISE EXCEPTION 'Vault reader migration prerequisites do not match';
  END IF;

${renderWorkloadRole('coach_ingress', 'ingress', gatewayRole, 'ingress')}

  FOREACH ns IN ARRAY ARRAY['${schema}', '${privateSchema}'] LOOP
    IF to_regnamespace(ns) IS NOT NULL AND NOT EXISTS (
      SELECT FROM pg_namespace WHERE nspname = ns AND nspowner = owner_role
        AND obj_description(oid, 'pg_namespace') = '${marker}'
    ) THEN
      RAISE EXCEPTION 'Unexpected pre-existing Vault reader schema';
    END IF;
  END LOOP;
END;
$setup$;

CREATE SCHEMA IF NOT EXISTS ${privateSchema} AUTHORIZATION ${definerOwner};
CREATE SCHEMA IF NOT EXISTS ${schema} AUTHORIZATION ${definerOwner};
COMMENT ON SCHEMA ${privateSchema} IS '${marker}';
COMMENT ON SCHEMA ${schema} IS '${marker}';
REVOKE ALL ON SCHEMA ${privateSchema}, ${schema} FROM ${restricted};
GRANT USAGE ON SCHEMA ${schema} TO ${externallyAllowed.join(', ')};
`

  const identity = `
CREATE OR REPLACE FUNCTION ${privateSchema}.assert_reader_identity(allowed text[])
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $identity$
DECLARE
  effective_role text := pg_catalog.current_setting('role', true);
  claims jsonb;
  trusted_issuer text;
  trusted_subject text;
  starts jsonb;
  ends jsonb;
  not_before jsonb;
  start_time numeric;
  end_time numeric;
  not_before_time numeric;
  now_seconds numeric := EXTRACT(epoch FROM pg_catalog.clock_timestamp());
BEGIN
  IF session_user IS DISTINCT FROM '${gatewayRole}' OR NOT COALESCE(effective_role = ANY(allowed), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  SELECT identity.issuer, identity.subject INTO trusted_issuer, trusted_subject
  FROM (VALUES
${identities}
  ) AS identity(role, issuer, subject)
  WHERE identity.role = effective_role;

  BEGIN
    claims := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END;
  starts := COALESCE(claims -> 'iat', claims -> 'nbf');
  ends := claims -> 'exp';
  not_before := claims -> 'nbf';

  IF trusted_issuer IS NULL OR pg_catalog.jsonb_typeof(claims) IS DISTINCT FROM 'object'
    OR claims ->> 'role' IS DISTINCT FROM effective_role
    OR claims ->> 'iss' IS DISTINCT FROM trusted_issuer
    OR claims ->> 'sub' IS DISTINCT FROM trusted_subject
    OR claims -> 'aud' IS DISTINCT FROM pg_catalog.to_jsonb('${audience}'::text)
    OR pg_catalog.jsonb_typeof(starts) IS DISTINCT FROM 'number'
    OR pg_catalog.jsonb_typeof(ends) IS DISTINCT FROM 'number'
    OR (not_before IS NOT NULL AND pg_catalog.jsonb_typeof(not_before) IS DISTINCT FROM 'number')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  start_time := starts::numeric;
  end_time := ends::numeric;
  not_before_time := not_before::numeric;
  IF start_time <= 0 OR start_time <> pg_catalog.trunc(start_time) OR start_time > now_seconds
    OR end_time <> pg_catalog.trunc(end_time) OR end_time <= now_seconds OR end_time - start_time > 300
    OR (not_before_time IS NOT NULL AND (
      not_before_time <= 0 OR not_before_time <> pg_catalog.trunc(not_before_time)
      OR not_before_time > now_seconds
    ))
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;
END;
$identity$;
REVOKE ALL ON FUNCTION ${privateSchema}.assert_reader_identity(text[]) FROM ${restricted};
`

  const functions = readers.filter((reader) => !authAdmin || reader.rpc === 'read_auth_admin_key').map((reader) => {
    const { rpc, roles: allowedRoles } = reader
    const grants = [...allowedRoles].sort()
    return `${renderPrivateReader(privateSchema, reader)}REVOKE ALL ON FUNCTION ${privateSchema}.${rpc}() FROM ${restricted};

CREATE OR REPLACE FUNCTION ${schema}.${rpc}()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN ${privateSchema}.${rpc}();
REVOKE ALL ON FUNCTION ${schema}.${rpc}() FROM ${restricted};
GRANT EXECUTE ON FUNCTION ${schema}.${rpc}() TO ${grants.join(', ')};
`
  }).join('')

  const verify = `
DO $acl$
DECLARE
  owner_role oid := to_regrole('${definerOwner}');
  gateway oid := to_regrole('${gatewayRole}');
  ingress oid := to_regrole('coach_ingress');
  contract record;
  permitted record;
  exact_oid oid;
  expected_count integer := 0;
  subjects name[] := ARRAY['anon', 'authenticated', 'service_role', '${gatewayRole}', 'coach_app', 'coach_admin', 'coach_ingress'${authAdmin ? `, '${authRole}'` : ''}];
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ${entryValues}
  ) AS entries(schema_name, routine_name, signature, definer, grant_roles)
  LOOP
    expected_count := expected_count + 1;
    exact_oid := to_regprocedure(format('%I.%I(%s)', contract.schema_name, contract.routine_name, contract.signature));
    IF exact_oid IS NULL OR NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = exact_oid AND p.proowner = owner_role AND p.prosecdef = contract.definer
        AND p.proconfig = ARRAY['search_path=""'] AND NOT p.proretset
    ) OR EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) grant_row
      WHERE p.oid = exact_oid AND (
        grant_row.grantor <> owner_role OR
        (grant_row.grantee <> owner_role AND (
          grant_row.is_grantable OR NOT EXISTS (
            SELECT FROM pg_roles r WHERE r.oid = grant_row.grantee AND r.rolname = ANY(contract.grant_roles)
          )
        ))
      )
    ) THEN
      RAISE EXCEPTION 'Vault routine ownership, configuration, or direct ACL does not match';
    END IF;
    FOR permitted IN SELECT rolname FROM pg_roles WHERE rolname = ANY(subjects) LOOP
      IF has_function_privilege(permitted.rolname, exact_oid, 'EXECUTE')
        IS DISTINCT FROM (permitted.rolname = ANY(contract.grant_roles))
        OR has_function_privilege(permitted.rolname, exact_oid, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Vault routine effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('${schema}', '${privateSchema}')) <> expected_count
    OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('${schema}', '${privateSchema}'))
    OR EXISTS (
      SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) grant_row
      WHERE n.nspname IN ('${schema}', '${privateSchema}') AND (
        grant_row.grantor <> owner_role OR (grant_row.grantee <> owner_role AND (
          n.nspname <> '${schema}' OR grant_row.is_grantable OR grant_row.privilege_type <> 'USAGE'
          OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.oid = grant_row.grantee
            AND r.rolname IN (${externallyAllowed.map((role) => "'" + role + "'").join(', ')}))
        ))
      )
    ) OR EXISTS (
      SELECT FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = ingress
        AND d.deptype IN ('o', 'a', 'i', 'r') AND NOT (
          d.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND d.deptype = 'a'
          AND (
            (d.classid = 'pg_namespace'::regclass AND d.objid = to_regnamespace('${schema}'))
            OR (d.classid = 'pg_proc'::regclass AND EXISTS (
              SELECT FROM pg_proc p WHERE p.oid = d.objid AND p.pronamespace = to_regnamespace('${schema}')
            ))
          )
        )
    ) THEN
    RAISE EXCEPTION 'Vault reader namespace or ingress dependencies do not match';
  END IF;

  FOR permitted IN SELECT rolname FROM pg_roles WHERE rolname = ANY(subjects) LOOP
    IF has_schema_privilege(permitted.rolname, '${privateSchema}', 'USAGE')
      OR has_schema_privilege(permitted.rolname, '${privateSchema}', 'CREATE')
      OR has_schema_privilege(permitted.rolname, '${schema}', 'CREATE')
      OR has_schema_privilege(permitted.rolname, '${schema}', 'USAGE WITH GRANT OPTION')
      OR has_schema_privilege(permitted.rolname, '${schema}', 'USAGE')
        IS DISTINCT FROM (permitted.rolname IN (${externallyAllowed.map((role) => "'" + role + "'").join(', ')}))
    THEN
      RAISE EXCEPTION 'Vault schema effective ACL does not match';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private', 'storage', 'realtime', 'auth')
      AND has_schema_privilege(ingress, n.oid, 'USAGE')
      AND CASE
        WHEN c.relkind = 'S' THEN has_sequence_privilege(ingress, c.oid, 'USAGE, SELECT, UPDATE')
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_table_privilege(ingress, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege(ingress, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR CASE WHEN current_setting('server_version_num')::integer >= 170000
            THEN has_table_privilege(ingress, c.oid, 'MAINTAIN') ELSE false END
        ELSE false
      END
  ) OR EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private', 'storage', 'realtime', 'auth') AND p.prosecdef
      AND p.prokind IN ('f', 'p') AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
      AND has_schema_privilege(ingress, n.oid, 'USAGE')
      AND has_function_privilege(ingress, p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Vault ingress has an unexpected effective application privilege';
  END IF;

  FOR permitted IN SELECT rolname FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'coach_ingress'${authAdmin ? `, '${authRole}'` : ''}) LOOP
    IF has_schema_privilege(permitted.rolname, 'vault', 'USAGE')
      OR has_table_privilege(permitted.rolname, 'vault.decrypted_secrets', 'SELECT')
      OR has_any_column_privilege(permitted.rolname, 'vault.decrypted_secrets', 'SELECT')
    THEN
      RAISE EXCEPTION 'Workload role unexpectedly has direct Vault access';
    END IF;
  END LOOP;
END;
$acl$;

`

  const authSetup = `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $setup$
DECLARE
  auth_workload oid := to_regrole('${authRole}');
  gateway oid := to_regrole('${gatewayRole}');
  owner_role oid := to_regrole('${definerOwner}');
BEGIN
  IF current_user IS DISTINCT FROM '${definerOwner}' OR current_setting('server_version_num')::integer < 160000
    OR gateway IS NULL OR to_regrole('coach_ingress') IS NULL
    OR to_regrole('coach_app') IS NULL OR to_regrole('coach_admin') IS NULL
    OR to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT has_schema_privilege(current_user, 'vault', 'USAGE')
    OR NOT has_table_privilege(current_user, 'vault.decrypted_secrets', 'SELECT')
    OR (SELECT count(*) FROM pg_namespace WHERE nspname IN ('${schema}', '${privateSchema}')
      AND nspowner = owner_role AND obj_description(oid, 'pg_namespace') = '${marker}') <> 2
  THEN
    RAISE EXCEPTION 'Auth Admin Vault reader prerequisites do not match';
  END IF;

${renderWorkloadRole(authRole, 'auth_workload', gatewayRole, 'Auth Admin')}
END;
$setup$;

GRANT USAGE ON SCHEMA ${schema} TO ${authRole};
`
  const authIsolation = `DO $auth_isolation$
DECLARE
  workload oid := to_regrole('${authRole}');
BEGIN
  IF EXISTS (
    SELECT FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) acl
    WHERE n.nspname = 'public' AND acl.grantee = workload
  ) OR has_schema_privilege(workload, 'public', 'CREATE')
    OR has_schema_privilege(workload, 'storage', 'USAGE, CREATE')
    OR EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'storage')
        AND CASE
          WHEN c.relkind = 'S' THEN has_sequence_privilege(workload, c.oid, 'USAGE, SELECT, UPDATE')
          WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
            has_table_privilege(workload, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            OR has_any_column_privilege(workload, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
            OR CASE WHEN current_setting('server_version_num')::integer >= 170000
              THEN has_table_privilege(workload, c.oid, 'MAINTAIN') ELSE false END
          ELSE false
        END
    ) OR EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND has_function_privilege(workload, p.oid, 'EXECUTE')
    ) OR EXISTS (
      SELECT FROM pg_shdepend d
      WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = workload
        AND d.deptype IN ('o', 'a', 'i', 'r') AND NOT (
          d.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND d.deptype = 'a'
          AND (
            (d.classid = 'pg_namespace'::regclass AND d.objid = to_regnamespace('${schema}'))
            OR (d.classid = 'pg_proc'::regclass AND d.objid = to_regprocedure('${schema}.read_auth_admin_key()'))
          )
        )
    ) THEN
    RAISE EXCEPTION 'Auth Admin workload has an unexpected application privilege';
  END IF;
END;
$auth_isolation$;

`
  const finish = `NOTIFY pgrst, 'reload schema';
COMMIT;
`
  const body = (authAdmin ? authSetup : baselineSetup) + identity + functions + verify
    + (authAdmin ? authIsolation : '') + finish
  return generatedSql(body)
}

function generatedSql(body: string) {
  const sha256 = createHash('sha256').update(body).digest('hex')
  return {
    sql: `-- Generated from ${manifestPath} by scripts/db-roles/render-vault.ts.\n-- SQL body SHA-256: ${sha256}\n${body}`,
    sha256,
  }
}

export function renderVaultRenames(input: unknown) {
  const manifest = manifestSchema.parse(input)
  const { schema, privateSchema, definerOwner } = manifest
  const readers = Object.values(manifest.readers).sort((a, b) => a.rpc < b.rpc ? -1 : Number(a.rpc > b.rpc))
  const priorNames = new Map<string, string>()
  for (const [path, sha256] of historicalMigrations) {
    const historicalSql = readFileSync(resolve(repository, path), 'utf8')
    if (createHash('sha256').update(historicalSql).digest('hex') !== sha256) {
      throw new Error(`Shipped Vault migration changed: ${path}`)
    }
    const pattern = /^CREATE OR REPLACE FUNCTION coach_vault_private[.](read_[a-z0-9_]+)\(\)\n[\s\S]*?^    WHERE name = '(coach_dashboard_[a-z0-9_]+)';$/gm
    for (const [, rpc, secretName] of historicalSql.matchAll(pattern)) priorNames.set(rpc, secretName)
  }
  if (readers.length !== priorNames.size || readers.some(({ rpc }) => !priorNames.has(rpc))) {
    throw new Error('Current Vault readers differ from the shipped reader inventory')
  }
  const targets = readers.map(({ rpc, secretName }) =>
    `  ('${rpc}', '${priorNames.get(rpc)}', '${secretName}')`).join(',\n')
  const bodies = readers.map((reader) => renderPrivateReader(privateSchema, reader)).join('')

  const body = `BEGIN;

SET LOCAL search_path = pg_catalog;

CREATE TEMP TABLE vault_rename_targets (
  rpc name PRIMARY KEY,
  old_name text NOT NULL,
  new_name text NOT NULL
) ON COMMIT DROP;

INSERT INTO pg_temp.vault_rename_targets (rpc, old_name, new_name) VALUES
${targets};

CREATE TEMP TABLE vault_rename_before ON COMMIT DROP AS
SELECT p.oid, to_jsonb(p) - 'prosrc' AS metadata,
  CASE WHEN target.rpc IS NULL THEN p.prosrc ELSE replace(p.prosrc,
    format('WHERE name = %L;', target.old_name), format('WHERE name = %L;', target.new_name)) END AS expected_source
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN pg_temp.vault_rename_targets target ON n.nspname = '${privateSchema}'
  AND p.proname = target.rpc AND p.pronargs = 0
WHERE n.nspname IN ('${schema}', '${privateSchema}');

DO $preflight$
BEGIN
  IF current_user IS DISTINCT FROM '${definerOwner}'
    OR (SELECT count(*) FROM pg_temp.vault_rename_before) <> ${2 * readers.length + 1}
    OR to_regprocedure('${privateSchema}.assert_reader_identity(text[])') IS NULL
    OR EXISTS (
      SELECT FROM pg_temp.vault_rename_targets target
      WHERE to_regprocedure(format('%I.%I()', '${schema}', target.rpc)) IS NULL
        OR NOT EXISTS (
          SELECT FROM pg_temp.vault_rename_before stored
          WHERE stored.oid = to_regprocedure(format('%I.%I()', '${privateSchema}', target.rpc))
            AND strpos(stored.expected_source, format('WHERE name = %L;', target.new_name)) > 0
        )
    ) THEN
    RAISE EXCEPTION 'Vault reader rename prerequisites do not match';
  END IF;
END;
$preflight$;
${bodies}
DO $verify$
BEGIN
  IF EXISTS (
    WITH after AS (
      SELECT p.oid, to_jsonb(p) - 'prosrc' AS metadata, p.prosrc AS source
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('${schema}', '${privateSchema}')
    )
    SELECT FROM pg_temp.vault_rename_before stored FULL JOIN after USING (oid)
    WHERE stored.oid IS NULL OR after.oid IS NULL OR stored.metadata IS DISTINCT FROM after.metadata
      OR stored.expected_source IS DISTINCT FROM after.source
  ) THEN
    RAISE EXCEPTION 'Vault reader source or ACL has changed outside the approved name replacement';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('${schema}', '${privateSchema}')
      AND CASE WHEN p.prokind IN ('f','p','w')
        THEN strpos(pg_get_functiondef(p.oid), 'coach_dashboard_') > 0 ELSE false END
  ) THEN
    RAISE EXCEPTION 'A Vault routine still refers to a retired name';
  END IF;
END;
$verify$;

COMMIT;
`
  return generatedSql(body)
}

function renderVaultCaptureContract(input: unknown, capture: string) {
  const manifest = manifestSchema.parse(input)
  const pattern = /^  'vaultNameContract', jsonb_build_array\('[A-Za-z][A-Za-z0-9_]*'\),$/gm
  if (Array.from(capture.matchAll(pattern)).length !== 1) throw new Error('Missing Vault catalog name contract')
  return capture.replace(pattern, `  'vaultNameContract', jsonb_build_array('${manifest.readers.authAdminKey.secretName}'),`)
}

export function checkVaultArtifacts(input: unknown, generated: string, migration: string): string[] {
  const { sql } = renderVaultSql(input)
  return [
    ...(sql === generated ? [] : [`${generatedPath} differs from the Vault reader manifest`]),
    ...(renderVaultRenames(input).sql === migration ? [] : [`${renameMigrationPath} differs from the Vault reader manifest`]),
  ]
}

function writeVaultMigration(sql: string, migration: string) {
  try {
    writeFileSync(migration, sql, { flag: 'wx' })
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    if (readFileSync(migration, 'utf8') !== sql) {
      throw new Error('Refusing to overwrite an existing Vault reader migration. Use a new migration for a changed contract.')
    }
  }
}

export function writeVaultArtifacts(sql: string, generated: string, migration: string) {
  writeVaultMigration(sql, migration)
  writeFileSync(generated, sql)
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render-vault.ts [--check]')
  }
  const manifest: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  const { sql, sha256 } = renderVaultSql(manifest)
  const generated = resolve(repository, generatedPath)
  const renameMigration = resolve(repository, renameMigrationPath)
  const captureFile = resolve(repository, capturePath)
  const capture = readFileSync(captureFile, 'utf8')
  const currentCapture = renderVaultCaptureContract(manifest, capture)
  const rename = renderVaultRenames(manifest)
  if (args[0] === '--check') {
    const problems = checkVaultArtifacts(manifest, readFileSync(generated, 'utf8'), readFileSync(renameMigration, 'utf8'))
    if (capture !== currentCapture) problems.push(`${capturePath} differs from the Vault reader manifest`)
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    writeVaultMigration(rename.sql, renameMigration)
    writeFileSync(generated, sql)
    writeFileSync(captureFile, currentCapture)
  }
  process.stdout.write(`Vault reader SQL SHA-256 ${sha256}\nVault secret name migration SQL SHA-256 ${rename.sha256}\n`)
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Vault reader rendering failed')
    process.exitCode = 1
  }
}
