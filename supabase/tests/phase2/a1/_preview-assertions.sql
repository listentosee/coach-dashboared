DO $preview_control$
DECLARE
  probe oid := pg_catalog.to_regprocedure('public.phase2_a1_preview_no_rows()');
  operator_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user);
  anon_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'anon');
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc p WHERE p.oid = probe AND p.proowner = operator_oid
      AND NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']
      AND pg_catalog.obj_description(p.oid, 'pg_proc') = 'coach-dashboard A1 disposable preview no-row control v1')
    OR NOT pg_catalog.has_function_privilege(anon_oid, probe, 'EXECUTE')
    OR EXISTS (
      SELECT FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) acl
      WHERE p.oid = probe AND acl.grantee <> operator_oid
        AND (acl.grantee <> anon_oid OR acl.privilege_type <> 'EXECUTE' OR acl.is_grantable)
    )
  THEN
    RAISE EXCEPTION 'A1 preview control marker, ownership or ACL does not match';
  END IF;
END
$preview_control$;
