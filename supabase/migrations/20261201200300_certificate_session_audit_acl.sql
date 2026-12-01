BEGIN;

-- The certificate audit uses the verified admin session and existing activity-log RLS.
GRANT INSERT (user_id, action, entity_type, entity_id, metadata, ip_address, user_agent, created_at)
ON TABLE public.activity_logs TO authenticated;

COMMIT;
