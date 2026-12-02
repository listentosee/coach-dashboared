-- Run after contract, followed by the expansion assertion for viewer behavior.
BEGIN;
-- Let fixture DELETE statements reach the Storage policies on hosted previews.
SELECT pg_catalog.set_config('storage.allow_delete_query', 'true', true);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects'
            AND policyname IN ('message_images 1rdzryk_0', 'message_images 1rdzryk_1',
                'message_images 1rdzryk_2', 'message_images 1rdzryk_3')
    ) THEN
        RAISE EXCEPTION 'Legacy bucket-wide message policies still exist';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'messages' AND NOT public) THEN
        RAISE EXCEPTION 'Expected private messages bucket';
    END IF;

    IF EXISTS (
        SELECT 1 FROM storage.objects AS object
        WHERE object.bucket_id = 'messages' AND object.owner IS NOT NULL
            AND object.name ~ '^[^/]+/[^/]+$'
            AND split_part(object.name, '/', 1) = object.owner::text
            AND split_part(object.name, '/', 2) NOT IN ('.', '..')
            AND object.name !~ '[[:cntrl:]]' AND strpos(object.name, chr(92)) = 0
            AND COALESCE(NULLIF(to_jsonb(object)->>'owner_id', ''), object.owner::text) = object.owner::text
            AND NOT EXISTS (
                SELECT 1 FROM public.message_attachment_objects AS attachment
                WHERE attachment.object_key = object.name AND attachment.uploader_id = object.owner
            )
    ) THEN
        RAISE EXCEPTION 'A well-owned legacy attachment is missing its registration';
    END IF;

    IF (SELECT count(*) FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'RESTRICTIVE'
            AND ((policyname = 'messages_attachment_update_guard' AND cmd = 'UPDATE'
                    AND qual NOT LIKE '%attachments/%' AND with_check NOT LIKE '%attachments/%')
                OR (policyname = 'messages_attachment_delete_guard' AND cmd = 'DELETE'
                    AND qual NOT LIKE '%attachments/%'))) <> 2
    THEN
        RAISE EXCEPTION 'Expected immutable guards on the full bucket';
    END IF;
END $$;

ROLLBACK;
