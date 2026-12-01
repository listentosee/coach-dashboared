-- Restore the authenticated projections required by the session-backed admin reads.
-- The activity and reference SELECT policies continue to govern row access.
GRANT SELECT (id, user_id, action, entity_type, entity_id, metadata, ip_address, created_at)
ON TABLE public.activity_logs TO authenticated;

GRANT SELECT (work_role_id, created_at)
ON TABLE public.nice_framework_work_roles TO authenticated;
