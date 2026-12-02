BEGIN;

-- Release after the expansion uploader and publisher are verified, old
-- deployments are drained, and late legacy objects and links are checked.
DROP POLICY IF EXISTS "message_images 1rdzryk_0" ON storage.objects;
DROP POLICY IF EXISTS "message_images 1rdzryk_1" ON storage.objects;
DROP POLICY IF EXISTS "message_images 1rdzryk_2" ON storage.objects;
DROP POLICY IF EXISTS "message_images 1rdzryk_3" ON storage.objects;

ALTER POLICY messages_attachment_select_guard ON storage.objects
USING (bucket_id <> 'messages' OR public.message_attachment_can_read(name));

ALTER POLICY messages_attachment_insert_guard ON storage.objects
WITH CHECK (bucket_id <> 'messages' OR public.message_attachment_can_upload(name));

ALTER POLICY messages_attachment_update_guard ON storage.objects
USING (bucket_id <> 'messages')
WITH CHECK (bucket_id <> 'messages');

ALTER POLICY messages_attachment_delete_guard ON storage.objects
USING (bucket_id <> 'messages');

-- Refuse ownership drift for an existing registration. Completed legacy
-- uploads carry both independently verified key prefix and Storage ownership.
-- Reserved keys can use the managed owner_id field without the old owner field.
DO $$
DECLARE
    registered bigint;
BEGIN
    IF EXISTS (
        SELECT 1 FROM storage.objects AS object
        JOIN public.message_attachment_objects AS attachment ON attachment.object_key = object.name
        WHERE object.bucket_id = 'messages'
            AND (
                ((object.owner IS NOT NULL OR object.name ~ '^[^/]+/[^/]+$')
                    AND object.owner IS DISTINCT FROM attachment.uploader_id)
                OR COALESCE(NULLIF(to_jsonb(object)->>'owner_id', ''), object.owner::text)
                    IS DISTINCT FROM attachment.uploader_id::text
            )
    ) THEN
        RAISE EXCEPTION 'Registered message attachment ownership drift';
    END IF;

    -- Register late flat uploads with proved ownership for the uploader only.
    -- The expansion was the one-time historical conversation backfill.
    INSERT INTO public.message_attachment_objects (object_key, uploader_id)
    SELECT object.name, object.owner
    FROM storage.objects AS object
    WHERE object.bucket_id = 'messages' AND object.owner IS NOT NULL
        AND object.name ~ '^[^/]+/[^/]+$'
        AND split_part(object.name, '/', 1) = object.owner::text
        AND split_part(object.name, '/', 2) NOT IN ('.', '..')
        AND object.name !~ '[[:cntrl:]]'
        AND strpos(object.name, chr(92)) = 0
        AND COALESCE(NULLIF(to_jsonb(object)->>'owner_id', ''), object.owner::text) = object.owner::text
    ON CONFLICT (object_key) DO NOTHING;

    GET DIAGNOSTICS registered = ROW_COUNT;
    RAISE NOTICE 'Registered % late legacy message attachment(s) for uploader-only access', registered;
END $$;

COMMIT;
