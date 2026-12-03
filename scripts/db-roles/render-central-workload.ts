import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
const bucketName = z.string().regex(/^[a-z][a-z0-9-]{0,48}$/)
const verb = z.enum(['select', 'insert', 'update', 'delete'])
const relationVerbSet = {
  app: z.array(verb),
  adminOnly: z.array(verb),
}
const routineArgument = z.enum(['boolean', 'integer', 'interval', 'jsonb', 'text', 'text[]', 'timestamptz', 'uuid'])
const marker = 'coach-dashboard Phase B central workload grants'

export const centralWorkloadAccessSchema = z.object({
  relations: z.array(z.object({
    object: identifier, kind: z.enum(['table', 'view']), ...relationVerbSet,
  }).strict()).min(1),
  routines: z.array(z.object({
    object: identifier, arguments: z.array(routineArgument), app: z.boolean(),
  }).strict()).min(1),
  buckets: z.array(z.object({
    bucket: bucketName, ...relationVerbSet,
  }).strict()).min(1),
}).strict().superRefine((manifest, ctx) => {
  function verifySet(values: string[], path: string[]) {
    if (values.length === 0 || values.length !== new Set(values).size) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'Expected a nonempty set of unique grants' })
    }
  }
  verifySet(manifest.relations.map(row => row.object), ['relations'])
  verifySet(manifest.routines.map(row => `${row.object}(${row.arguments.join(',')})`), ['routines'])
  verifySet(manifest.buckets.map(row => row.bucket), ['buckets'])
  for (const row of manifest.relations) {
    const verbs = [...row.app, ...row.adminOnly]
    verifySet(verbs, ['relations', row.object])
    if (row.kind === 'view' && verbs.some(value => value !== 'select')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['relations', row.object], message: 'Views support SELECT only' })
    }
  }
  for (const row of manifest.buckets) verifySet([...row.app, ...row.adminOnly], ['buckets', row.bucket])
})

export type CentralWorkloadAccess = z.infer<typeof centralWorkloadAccessSchema>
type Verb = z.infer<typeof verb>
const roles = ['coach_app', 'coach_admin'] as const
const commands = { select: 'r', insert: 'a', update: 'w', delete: 'd' } as const

export function centralGrantRows(manifest: CentralWorkloadAccess) {
  const rows = []
  for (const role of roles) {
    const suffix = role === 'coach_app' ? 'app' : 'admin'
    const selectedVerbs = (row: { app: Verb[]; adminOnly: Verb[] }) =>
      role === 'coach_app' ? row.app : [...row.app, ...row.adminOnly]
    for (const row of manifest.relations) {
      for (const verb of selectedVerbs(row)) {
        rows.push({
          kind: row.kind, schema: 'public', object: row.object, arguments: [],
          privilege: verb.toUpperCase(), role, bucket: null, command: commands[verb],
          policy: row.kind === 'table' ? `central_${suffix}_${verb}_${row.object}` : null,
        })
      }
    }
    for (const row of manifest.routines) {
      if (role === 'coach_app' && !row.app) continue
      rows.push({
        kind: 'routine', schema: 'public', object: row.object, arguments: row.arguments,
        privilege: 'EXECUTE', role, bucket: null, command: null, policy: null,
      })
    }
    for (const row of manifest.buckets) {
      for (const verb of selectedVerbs(row)) {
        rows.push({
          kind: 'storage', schema: 'storage', object: 'objects', arguments: [],
          privilege: verb.toUpperCase(), role, bucket: row.bucket, command: commands[verb],
          policy: `central_${suffix}_${verb}_${row.bucket.replaceAll('-', '_')}`,
        })
      }
    }
    rows.push({
      kind: 'schema', schema: null, object: 'storage', arguments: [],
      privilege: 'USAGE', role, bucket: null, command: null, policy: null,
    })
  }
  return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
}

function guardDefinition() {
  const old = readFileSync(resolve(__dirname, '../../supabase/migrations/20261201201400_guard_competitor_server_owned_writes.sql'), 'utf8')
  const statement = old.match(/^CREATE OR REPLACE FUNCTION public\.guard_competitor_server_owned_writes\(\)[\s\S]*?^\$function\$;/m)?.[0]
  const original = "IF current_user IN ('postgres', 'supabase_admin', 'service_role') THEN"
  if (!statement?.includes(original)) throw new Error('Reviewed competitor guard definition is missing')
  return {
    source: statement.split('$function$')[1],
    updated: statement.replace(original,
      "IF current_user IN ('postgres', 'supabase_admin', 'service_role', 'coach_app', 'coach_admin') THEN"),
    updatedSource: statement.split('$function$')[1].replace(original,
      "IF current_user IN ('postgres', 'supabase_admin', 'service_role', 'coach_app', 'coach_admin') THEN"),
  }
}

const aclRows = `SELECT 'relation'::text AS kind, c.oid AS object_id, 0::integer AS column_id, acl.grantor, acl.grantee,
  acl.privilege_type, acl.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) acl
WHERE n.nspname IN ('public','storage') AND c.relkind IN ('r','p','v','m','f','S')
UNION ALL
SELECT 'column', c.oid, a.attnum, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) acl
WHERE n.nspname IN ('public','storage')
UNION ALL
SELECT 'routine', p.oid, 0, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl
WHERE n.nspname IN ('public','storage')
UNION ALL
SELECT 'schema', n.oid, 0, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_namespace n
CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n',n.nspowner))) acl
WHERE n.nspname IN ('public','storage')`

export function renderCentralWorkloadAccess(manifest: CentralWorkloadAccess) {
  const rows = centralGrantRows(manifest)
  const guard = guardDefinition()
  const value = (input: string | null) => input === null ? 'NULL' : "'" + input.replaceAll("'", "''") + "'"
  const sqlRows = rows.map(row => [
    row.kind, row.schema, row.object, row.arguments.join(', '), row.privilege, row.role,
    row.bucket, row.command, row.policy,
  ].map(value).join(', '))
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

CREATE TEMP TABLE central_grants ON COMMIT DROP AS
SELECT * FROM (VALUES
${sqlRows.map(row => '  (' + row + ')').join(',\n')}
) manifest(kind, schema_name, object_name, arguments, privilege, role_name, bucket, command, policy_name);

-- Keep a catalog-only baseline in this transaction. Outside the explicit
-- central grant set, ACLs and policies must compare byte-for-byte afterward.
CREATE TEMP TABLE central_acl_before ON COMMIT DROP AS
${aclRows};

CREATE TEMP TABLE central_policy_before ON COMMIT DROP AS
SELECT p.oid, p.polrelid, p.polname, p.polcmd, p.polroles, p.polpermissive,
  pg_get_expr(p.polqual,p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck,p.polrelid) AS check_expr
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','storage');

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid = to_regclass('storage.objects') AND c.relrowsecurity
      AND NOT c.relforcerowsecurity AND (c.relowner = 'postgres'::regrole OR COALESCE(
        (NULLIF(current_setting('supautils.policy_grants', true), '')::jsonb->'postgres') ? 'storage.objects', false
      ))
  ) OR EXISTS (
    SELECT FROM pg_temp.central_grants g LEFT JOIN pg_class c
      ON c.oid = to_regclass(format('%I.%I', g.schema_name, g.object_name))
    WHERE g.kind IN ('table','view') AND (
      c.oid IS NULL OR c.relowner <> 'postgres'::regrole
      OR (g.kind = 'table' AND (c.relkind NOT IN ('r','p') OR NOT c.relrowsecurity OR c.relforcerowsecurity))
      OR (g.kind = 'view' AND (c.relkind <> 'v' OR NOT COALESCE(c.reloptions @> ARRAY['security_invoker=true'], false)))
    )
  ) OR EXISTS (
    SELECT FROM pg_temp.central_grants g LEFT JOIN pg_proc p
      ON p.oid = to_regprocedure(format('%I.%I(%s)', g.schema_name, g.object_name, g.arguments))
    WHERE g.kind = 'routine' AND (p.oid IS NULL OR p.prokind <> 'f' OR p.proowner <> 'postgres'::regrole)
  ) OR EXISTS (
    SELECT FROM pg_roles r WHERE r.rolname IN ('coach_app','coach_admin') AND (
      r.rolbypassrls OR r.rolsuper OR r.rolcanlogin OR pg_has_role(r.oid,'anon','MEMBER')
      OR pg_has_role(r.oid,'authenticated','MEMBER') OR pg_has_role(r.oid,'service_role','MEMBER')
    )
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.guard_competitor_server_owned_writes()')
      AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.prosrc IN (
        $old_guard$${guard.source}$old_guard$, $updated_guard$${guard.updatedSource}$updated_guard$
      )
  ) THEN RAISE EXCEPTION 'Central workload grants prerequisites do not match'; END IF;
END;
$preflight$;

INSERT INTO storage.buckets(id,name,public)
VALUES ('monday-cache','monday-cache',false)
ON CONFLICT (id) DO NOTHING;

DO $private_buckets$
BEGIN
  IF EXISTS (
    SELECT FROM pg_temp.central_grants g WHERE g.kind = 'storage'
      AND NOT EXISTS (SELECT FROM storage.buckets b WHERE b.id = g.bucket AND NOT b.public)
  ) THEN RAISE EXCEPTION 'Central workload Storage bucket is missing or public'; END IF;
END;
$private_buckets$;

${guard.updated}

CREATE TEMP TABLE central_expected ON COMMIT DROP AS
SELECT g.*, CASE g.kind WHEN 'routine' THEN
  to_regprocedure(format('%I.%I(%s)',g.schema_name,g.object_name,g.arguments))::oid
  WHEN 'schema' THEN to_regnamespace(g.object_name)::oid
  ELSE to_regclass(format('%I.%I',g.schema_name,g.object_name))::oid END AS object_id,
  g.role_name::regrole::oid AS role_id,
  CASE WHEN g.bucket IS NULL THEN 'true' ELSE format('(bucket_id = %L::text)',g.bucket) END AS expression
FROM pg_temp.central_grants g;

DO $grants_and_policies$
DECLARE
  grant_row record;
  existing_policy pg_policy;
  policy_using text;
  policy_check text;
BEGIN
  FOR grant_row IN SELECT DISTINCT kind, schema_name, object_name, arguments, privilege, role_name
    FROM pg_temp.central_expected
    ORDER BY kind, schema_name, object_name, arguments, privilege, role_name
  LOOP
    CASE grant_row.kind
      WHEN 'routine' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%I(%s) TO %I',
        grant_row.schema_name,grant_row.object_name,grant_row.arguments,grant_row.role_name);
      WHEN 'schema' THEN EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',grant_row.object_name,grant_row.role_name);
      ELSE EXECUTE format('GRANT %s ON TABLE %I.%I TO %I',
        grant_row.privilege,grant_row.schema_name,grant_row.object_name,grant_row.role_name);
    END CASE;
  END LOOP;

  FOR grant_row IN SELECT * FROM pg_temp.central_expected WHERE policy_name IS NOT NULL ORDER BY policy_name LOOP
    policy_using := CASE WHEN grant_row.privilege <> 'INSERT' THEN grant_row.expression END;
    policy_check := CASE WHEN grant_row.privilege IN ('INSERT','UPDATE') THEN grant_row.expression END;

    SELECT p.* INTO existing_policy FROM pg_policy p WHERE p.polrelid = grant_row.object_id
      AND p.polname = grant_row.policy_name;
    IF NOT FOUND THEN
      EXECUTE format('CREATE POLICY %I ON %I.%I AS PERMISSIVE FOR %s TO %I%s%s',
        grant_row.policy_name,grant_row.schema_name,grant_row.object_name,grant_row.privilege,grant_row.role_name,
        CASE WHEN policy_using IS NULL THEN '' ELSE format(' USING (%s)',policy_using) END,
        CASE WHEN policy_check IS NULL THEN '' ELSE format(' WITH CHECK (%s)',policy_check) END
      );
    ELSIF NOT existing_policy.polpermissive OR existing_policy.polcmd::text <> grant_row.command
      OR existing_policy.polroles <> ARRAY[grant_row.role_id]
      OR pg_get_expr(existing_policy.polqual,existing_policy.polrelid) IS DISTINCT FROM policy_using
      OR pg_get_expr(existing_policy.polwithcheck,existing_policy.polrelid) IS DISTINCT FROM policy_check
    THEN RAISE EXCEPTION 'Central workload policy differs: %', grant_row.policy_name; END IF;
    EXECUTE format('COMMENT ON POLICY %I ON %I.%I IS %L',
      grant_row.policy_name,grant_row.schema_name,grant_row.object_name,'${marker}');
  END LOOP;
END;
$grants_and_policies$;

CREATE TEMP TABLE central_acl_after ON COMMIT DROP AS
${aclRows};

DO $verify_acl$
BEGIN
  IF EXISTS (
    SELECT FROM (SELECT * FROM pg_temp.central_acl_before EXCEPT SELECT * FROM pg_temp.central_acl_after) removed
  ) OR EXISTS (
    SELECT FROM (SELECT * FROM pg_temp.central_acl_after EXCEPT SELECT * FROM pg_temp.central_acl_before) added
    WHERE added.is_grantable OR added.column_id <> 0 OR NOT EXISTS (
      SELECT FROM pg_temp.central_expected e WHERE e.object_id = added.object_id AND e.role_id = added.grantee
        AND e.privilege = added.privilege_type
        AND added.kind = CASE WHEN e.kind IN ('routine','schema') THEN e.kind ELSE 'relation' END
    )
  ) OR EXISTS (
    SELECT FROM pg_temp.central_expected e WHERE NOT EXISTS (
      SELECT FROM pg_temp.central_acl_after acl WHERE acl.object_id = e.object_id AND acl.grantee = e.role_id
        AND acl.privilege_type = e.privilege AND acl.column_id = 0 AND NOT acl.is_grantable
        AND acl.kind = CASE WHEN e.kind IN ('routine','schema') THEN e.kind ELSE 'relation' END
    )
  ) OR EXISTS (
    SELECT FROM pg_temp.central_policy_before before
    LEFT JOIN pg_policy p ON p.oid = before.oid
    WHERE p.oid IS NULL OR ROW(p.polrelid,p.polname,p.polcmd,p.polroles,p.polpermissive,
      pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))
      IS DISTINCT FROM ROW(before.polrelid,before.polname,before.polcmd,before.polroles,before.polpermissive,
        before.using_expr,before.check_expr)
  ) OR EXISTS (
    SELECT FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','storage') AND NOT EXISTS (SELECT FROM pg_temp.central_policy_before b WHERE b.oid = p.oid)
      AND NOT EXISTS (SELECT FROM pg_temp.central_expected e WHERE e.object_id = p.polrelid AND e.policy_name = p.polname)
  ) THEN RAISE EXCEPTION 'Central workload grant verification failed'; END IF;
END;
$verify_acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}
