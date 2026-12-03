import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/vault-readers.json'
const generatedPath = 'deploy/db-roles/coach_vault_readers.sql'
const migrationVersion = '20261203183300'
const migrationPath = 'supabase/migrations/' + migrationVersion + '_single_vault_reader.sql'
const baselineMigration = 'supabase/migrations/20261202173000_prepare_named_vault_readers.sql'
const authMigration = 'supabase/migrations/20261203145911_auth_admin_workload.sql'
const historicalMigrations = [
  [baselineMigration, 'd47606b63f8ac983624159d740e76a1f44640539ab905111bbf35065b855f2ca'],
  [authMigration, 'a55eb5c06059e23cf6247c13fb1e1a652fc3075ddfd8359f99a269772b7249f6'],
  ['supabase/migrations/20261203160824_vault_env_secret_names.sql', '853a9ef2e2b5121d111de4aafd230d0e2e8096d3a6f6e1d17d732e373dbde487'],
] as const
export const vaultWorkloadRoles = ['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'] as const
const roleSchema = z.enum(vaultWorkloadRoles)
const issuerIdentity = z.object({ id: z.string().uuid(), subject: z.string().uuid() }).strict()
const secretName = z.string().regex(/^[A-Z][A-Z0-9_]*$/)
const readerSchema = z.object({
  secretName,
  environmentVariable: secretName.optional(),
  roles: z.array(roleSchema).min(1).refine((allowed) => new Set(allowed).size === allowed.length),
}).strict()
const manifestSchema = z.object({
  formatVersion: z.literal(1),
  migrationVersion: z.literal(migrationVersion),
  gatewayRole: z.literal('authenticator'),
  definerOwner: z.literal('postgres'),
  audience: z.literal('authenticated'),
  issuers: z.object({
    coach_admin: issuerIdentity, coach_app: issuerIdentity, coach_ingress: issuerIdentity, coach_auth: issuerIdentity,
  }).strict(),
  readers: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), readerSchema),
}).strict().superRefine((manifest, context) => {
  const readers = Object.entries(manifest.readers)
  function issue(message: string) {
    context.addIssue({ code: 'custom', path: ['readers'], message })
  }
  if (readers.length !== 21 || readers.reduce((count, [, reader]) => count + reader.roles.length, 0) !== 24
    || new Set(readers.map(([, reader]) => reader.secretName)).size !== readers.length) {
    issue('Expected 21 distinct Vault names and 24 role/name pairs')
  }
  for (const [operation, reader] of readers) {
    if (operation === 'authAdminKey') {
      if (reader.secretName !== 'DB_SUPABASE_AUTH_ADMIN_KEY' || reader.environmentVariable !== undefined
        || reader.roles.length !== 1 || reader.roles[0] !== 'coach_auth') {
        issue('Invalid Auth Admin reader boundary')
      }
    } else if (reader.environmentVariable !== reader.secretName || reader.roles.includes('coach_auth')) {
      issue('Vault secret name must equal its environment variable and exclude coach_auth')
    }
  }
  if (!manifest.readers.authAdminKey) issue('Missing Auth Admin reader')
  for (const field of ['id', 'subject'] as const) {
    if (new Set(Object.values(manifest.issuers).map((issuer) => issuer[field].toLowerCase())).size !== vaultWorkloadRoles.length) {
      context.addIssue({ code: 'custom', path: ['issuers'], message: 'Duplicate workload issuer ' + field })
    }
  }
})

export function vaultAllowlistPairs(manifest: {
  readers: Record<string, { secretName: string; roles: readonly string[] }>
}) {
  return Object.values(manifest.readers).flatMap((reader) =>
    reader.roles.map((role): [string, string] => [role, reader.secretName]))
    .sort(([leftRole, leftName], [rightRole, rightName]) =>
      leftRole.localeCompare(rightRole, 'en') || leftName.localeCompare(rightName, 'en'))
}

function historicalSql() {
  return new Map<string, string>(historicalMigrations.map(([path, sha256]) => {
    const sql = readFileSync(resolve(repository, path), 'utf8')
    if (createHash('sha256').update(sql).digest('hex') !== sha256) {
      throw new Error('Shipped Vault migration changed: ' + path)
    }
    return [path, sql]
  }))
}

export function vaultReaderSource(input: unknown) {
  return renderReaderSource(manifestSchema.parse(input), historicalSql().get(authMigration)!)
}

function renderReaderSource(manifest: z.infer<typeof manifestSchema>, sql: string) {
  const identity = sql.match(/^AS \$identity\$\n(DECLARE\n[\s\S]+)\nEND;\n\$identity\$;/m)?.[1]
  if (!identity) throw new Error('Missing shipped Vault identity check')
  const allowed = vaultWorkloadRoles.map((role) => "'" + role + "'").join(', ')
  const pins = vaultWorkloadRoles.map((role) => {
    const { id, subject } = manifest.issuers[role]
    return "      ('" + role + "', 'https://kms.vercel.com/" + id + "', '" + subject + "')"
  }).join(',\n')

  // Keep the shipped check verbatim, including its clock, claim types and error text.
  const guard = identity
    .replace('DECLARE\n', "DECLARE\n  allowed CONSTANT text[] := ARRAY[" + allowed + "];\n  v_claim_role text;\n  v_secret text;\n")
    .replace(/(FROM \(VALUES\n)[\s\S]+?(\n  \) AS identity)/, '$1' + pins + '$2')

  return '\n' + guard + '\n' + READER_TAIL
}

const READER_TAIL = `
  v_claim_role := claims ->> 'role';
  IF NOT EXISTS (
    SELECT 1 FROM public.coach_secret_allowlist AS a
    WHERE a.db_role = v_claim_role AND a.secret_name = p_name
  ) THEN
    RAISE EXCEPTION 'get_coach_secret: % may not read this secret', v_claim_role
      USING ERRCODE = '42501';
  END IF;

  SELECT s.decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets AS s
  WHERE s.name = p_name
  LIMIT 1;

  RETURN v_secret;
END;
`

export function renderVaultSql(input: unknown) {
  const manifest = manifestSchema.parse(input)
  const immutable = historicalSql()
  const wrapperNames = [baselineMigration, authMigration].flatMap((path) =>
    [...immutable.get(path)!.matchAll(/^CREATE OR REPLACE FUNCTION coach_secrets\.(read_\w+)\(\)$/gm)]
      .map((match) => match[1])).sort()
  if (wrapperNames.length !== 21 || new Set(wrapperNames).size !== 21) {
    throw new Error('Unexpected shipped Vault wrapper inventory')
  }
  const wrappers = wrapperNames.map((name) => 'coach_secrets.' + name + '()')
  const privateReaders = wrapperNames.map((name) => 'coach_vault_private.' + name + '()')
  const routines = [...wrappers, ...privateReaders, 'coach_vault_private.assert_reader_identity(text[])']
  const signatures = routines.map((signature) => "'" + signature + "'").join(',\n    ')
  const drops = routines.map((signature) => 'DROP FUNCTION ' + signature + ' RESTRICT;').join('\n')
  const pairs = JSON.stringify(vaultAllowlistPairs(manifest))
  const roles = vaultWorkloadRoles.join(', ')
  const source = renderReaderSource(manifest, immutable.get(authMigration)!)
  const sourceHash = createHash('sha256').update(source).digest('hex')
  const body = renderMigration({ signatures, drops, pairs, roles, source, sourceHash })
  const sha256 = createHash('sha256').update(body).digest('hex')
  const sql = '-- Generated from ' + manifestPath + ' by scripts/db-roles/render-vault.ts.\n'
    + '-- SQL body SHA-256: ' + sha256 + '\n' + body
  return { sql, sha256 }
}

function renderMigration({ signatures, drops, pairs, roles, source, sourceHash }: {
  signatures: string; drops: string; pairs: string; roles: string; source: string; sourceHash: string
}) {
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $install$
DECLARE
  old_schemas oid[] := ARRAY[to_regnamespace('coach_secrets'), to_regnamespace('coach_vault_private')];
  old_routines text[] := ARRAY[
    ${signatures}
  ];
  expected_pairs jsonb := '${pairs}'::jsonb;
  workload_roles text[] := ARRAY['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'];
  vault_schema oid := 'vault'::regnamespace;
  auth_workload oid := 'coach_auth'::regrole;
  allowed_reader oid;
  allowlist oid;
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'The Vault reader migration requires the postgres executor';
  END IF;

  -- On a second application, verify the installed state without recreating it.
  IF old_schemas[1] IS NOT NULL OR old_schemas[2] IS NOT NULL THEN
    IF (SELECT count(*) FROM pg_namespace WHERE oid = ANY(old_schemas)
        AND nspowner = 'postgres'::regrole
        AND obj_description(oid, 'pg_namespace') = 'coach-dashboard managed Vault readers; manifest v1') <> 2
      OR EXISTS (
        SELECT FROM unnest(old_routines) AS r(signature)
        LEFT JOIN pg_proc p ON p.oid = to_regprocedure(r.signature)
        WHERE p.oid IS NULL OR p.proowner <> 'postgres'::regrole OR p.prokind <> 'f'
      ) OR EXISTS (
        SELECT FROM pg_depend d
        WHERE d.refclassid = 'pg_namespace'::regclass AND d.refobjid = ANY(old_schemas)
          AND (d.classid <> 'pg_proc'::regclass OR NOT EXISTS (
            SELECT FROM unnest(old_routines) AS r(signature) WHERE d.objid = to_regprocedure(r.signature)
          ))
      )
    THEN
      RAISE EXCEPTION 'Unexpected object or missing reviewed routine in the legacy Vault schemas';
    END IF;

CREATE TABLE public.coach_secret_allowlist (
  db_role text NOT NULL,
  secret_name text NOT NULL,
  PRIMARY KEY (db_role, secret_name)
);
COMMENT ON TABLE public.coach_secret_allowlist IS
  'Vault secret names each coach role may read through get_coach_secret. Read only by that SECURITY DEFINER function; no API role has access.';
ALTER TABLE public.coach_secret_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coach_secret_allowlist FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name)
SELECT pair->>0, pair->>1 FROM pg_catalog.jsonb_array_elements(expected_pairs) AS pair;

CREATE FUNCTION public.get_coach_secret(p_name text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$${source}$function$;
REVOKE EXECUTE ON FUNCTION public.get_coach_secret(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_coach_secret(text) TO ${roles};
COMMENT ON FUNCTION public.get_coach_secret(text) IS
  'Returns a Vault secret to a verified coach role only when (claim role = SET ROLE, name) is in coach_secret_allowlist; 42501 otherwise.';

${drops}
DROP SCHEMA coach_secrets RESTRICT;
DROP SCHEMA coach_vault_private RESTRICT;
  END IF;

  allowlist := 'public.coach_secret_allowlist'::regclass;
  allowed_reader := 'public.get_coach_secret(text)'::regprocedure;

  IF to_regnamespace('coach_secrets') IS NOT NULL OR to_regnamespace('coach_vault_private') IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy Vault schemas remain';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_class WHERE oid = allowlist AND relkind = 'r' AND relrowsecurity
      AND relowner = 'postgres'::regrole
  ) OR (SELECT count(*) FROM public.coach_secret_allowlist) <> 24
    OR EXISTS (
      (SELECT db_role, secret_name FROM public.coach_secret_allowlist
       EXCEPT SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair)
      UNION ALL
      (SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair
       EXCEPT SELECT db_role, secret_name FROM public.coach_secret_allowlist)
    ) OR EXISTS (
      SELECT FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'authenticator'] || workload_roles) AS r(role)
      WHERE has_table_privilege(role, allowlist, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        OR has_any_column_privilege(role, allowlist, 'SELECT, INSERT, UPDATE, REFERENCES')
        OR CASE WHEN current_setting('server_version_num')::integer >= 170000
          THEN has_table_privilege(role, allowlist, 'MAINTAIN') ELSE false END
    ) THEN
    RAISE EXCEPTION 'Vault allowlist does not match the reviewed rows, owner, RLS or grants';
  END IF;

  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = allowed_reader AND p.proowner = 'postgres'::regrole
      AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = '${sourceHash}'
  ) OR EXISTS (
    SELECT FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = allowed_reader AND acl.privilege_type = 'EXECUTE'
      AND (acl.grantor <> p.proowner OR (acl.grantee <> p.proowner
        AND (acl.grantee = 0 OR acl.grantee::regrole::text <> ALL(workload_roles) OR acl.is_grantable)))
  ) OR EXISTS (
    SELECT FROM unnest(workload_roles) AS r(role)
    WHERE NOT has_function_privilege(role, allowed_reader, 'EXECUTE')
  ) OR EXISTS (
    SELECT FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'authenticator']) AS r(role)
    WHERE has_function_privilege(role, allowed_reader, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Vault reader definition or EXECUTE privileges do not match';
  END IF;

  IF EXISTS (
    SELECT FROM unnest(workload_roles) AS r(role)
    WHERE has_schema_privilege(role, vault_schema, 'USAGE, CREATE')
      OR EXISTS (
        SELECT FROM pg_class c WHERE c.relnamespace = vault_schema
          AND CASE
            WHEN c.relkind = 'S' THEN has_sequence_privilege(role, c.oid, 'USAGE, SELECT, UPDATE')
            WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
              has_table_privilege(role, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              OR has_any_column_privilege(role, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
              OR CASE WHEN current_setting('server_version_num')::integer >= 170000
                THEN has_table_privilege(role, c.oid, 'MAINTAIN') ELSE false END
            ELSE false END
      ) OR EXISTS (
        SELECT FROM pg_proc p WHERE p.pronamespace = vault_schema AND has_function_privilege(role, p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'A workload has direct Vault privileges';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.oid <> allowed_reader
      AND has_function_privilege(auth_workload, p.oid, 'EXECUTE')
  ) OR EXISTS (
    SELECT FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      AND CASE
        WHEN c.relkind = 'S' THEN has_sequence_privilege(auth_workload, c.oid, 'USAGE, SELECT, UPDATE')
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_table_privilege(auth_workload, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege(auth_workload, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR CASE WHEN current_setting('server_version_num')::integer >= 170000
            THEN has_table_privilege(auth_workload, c.oid, 'MAINTAIN') ELSE false END
        ELSE false END
  ) THEN
    RAISE EXCEPTION 'The Auth Admin workload has an unexpected public object privilege';
  END IF;
END;
$install$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

export function checkVaultArtifacts(input: unknown, generated: string, migration: string): string[] {
  const { sql } = renderVaultSql(input)
  return [
    ...(sql === generated ? [] : [generatedPath + ' differs from the Vault reader manifest']),
    ...(sql === migration ? [] : [migrationPath + ' differs from the Vault reader manifest']),
  ]
}

export function writeVaultArtifacts(sql: string, generated: string, migration: string) {
  try {
    writeFileSync(migration, sql, { flag: 'wx' })
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    if (readFileSync(migration, 'utf8') !== sql) {
      throw new Error('Refusing to overwrite an existing Vault reader migration. Use a new migration for a changed contract.')
    }
  }
  writeFileSync(generated, sql)
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render-vault.ts [--check]')
  }
  const manifest: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  const { sql, sha256 } = renderVaultSql(manifest)
  const generated = resolve(repository, generatedPath)
  const migration = resolve(repository, migrationPath)
  if (args[0] === '--check') {
    const problems = checkVaultArtifacts(manifest, readFileSync(generated, 'utf8'), readFileSync(migration, 'utf8'))
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    writeVaultArtifacts(sql, generated, migration)
  }
  process.stdout.write('Vault reader migration SQL SHA-256 ' + sha256 + '\n')
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Vault reader rendering failed')
    process.exitCode = 1
  }
}
