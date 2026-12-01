-- Restore the authenticated download lookup after the historical table-level REVOKE.
-- The existing coach_library_select policy still governs access to shared metadata.
GRANT SELECT (id, description, file_path, file_name, content_type)
ON TABLE public.coach_library_documents TO authenticated;
