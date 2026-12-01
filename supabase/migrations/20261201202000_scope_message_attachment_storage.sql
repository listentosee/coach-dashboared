BEGIN;

-- Expand first. The old flat-key policies remain until the old uploader is
-- drained. Restrictive policies protect newly reserved keys immediately.
INSERT INTO storage.buckets (id, name, public)
VALUES ('messages', 'messages', false)
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE TABLE public.message_attachment_objects (
    object_key text PRIMARY KEY,
    uploader_id uuid NOT NULL,
    published boolean NOT NULL DEFAULT false
);

CREATE INDEX message_attachment_objects_uploader
ON public.message_attachment_objects (uploader_id);

CREATE TABLE public.message_attachment_conversations (
    object_key text NOT NULL REFERENCES public.message_attachment_objects(object_key),
    conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    PRIMARY KEY (object_key, conversation_id)
);

ALTER TABLE public.message_attachment_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_attachment_conversations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.message_attachment_objects, public.message_attachment_conversations
FROM PUBLIC, anon, authenticated, service_role;

-- Match the existing composer's encodeURIComponent output byte for byte.
CREATE FUNCTION public.message_attachment_encoded_key(p_key text)
RETURNS text
LANGUAGE sql
IMMUTABLE STRICT
SET search_path = ''
AS $$
    WITH utf8 AS (SELECT convert_to(p_key, 'UTF8') AS bytes)
    SELECT string_agg(
        CASE
            WHEN byte BETWEEN 48 AND 57 OR byte BETWEEN 65 AND 90 OR byte BETWEEN 97 AND 122
                OR byte IN (33, 39, 40, 41, 42, 45, 46, 95, 126) THEN chr(byte)
            ELSE '%' || upper(lpad(to_hex(byte), 2, '0'))
        END,
        '' ORDER BY i
    )
    FROM utf8
    CROSS JOIN LATERAL generate_series(0, octet_length(bytes) - 1) AS offsets(i)
    CROSS JOIN LATERAL (SELECT get_byte(bytes, i) AS byte) AS codes;
$$;

REVOKE ALL ON FUNCTION public.message_attachment_encoded_key(text)
FROM PUBLIC, anon, authenticated, service_role;

-- Admit only the legacy flat key shape from the original upload route, with
-- the first component independently matching authenticated Storage ownership.
INSERT INTO public.message_attachment_objects (object_key, uploader_id)
SELECT object.name, object.owner
FROM storage.objects AS object
WHERE object.bucket_id = 'messages' AND object.owner IS NOT NULL
    AND object.name ~ '^[^/]+/[^/]+$'
    AND split_part(object.name, '/', 1) = object.owner::text
    AND split_part(object.name, '/', 2) NOT IN ('.', '..')
    AND object.name !~ '[[:cntrl:]]'
    AND strpos(object.name, chr(92)) = 0
    AND COALESCE(NULLIF(to_jsonb(object)->>'owner_id', ''), object.owner::text) = object.owner::text;

-- Legacy recipient backfill. Scott approved this one-time condition for
-- historical rows: exact canonical link, recorded sender is the verified
-- object uploader, and that sender currently belongs to the conversation.
-- Keep this statement separate from the uploader-only import above.
WITH linked AS (
    INSERT INTO public.message_attachment_conversations (object_key, conversation_id)
    SELECT DISTINCT attachment.object_key, message.conversation_id
    FROM public.message_attachment_objects AS attachment
    JOIN public.messages AS message ON message.sender_id = attachment.uploader_id
    JOIN public.conversation_members AS member
        ON member.conversation_id = message.conversation_id AND member.user_id = message.sender_id
    WHERE strpos(
        message.body,
        '](/api/messaging/file?path=' || public.message_attachment_encoded_key(attachment.object_key) || ')'
    ) > 0
    RETURNING object_key
)
UPDATE public.message_attachment_objects AS attachment
SET published = true
WHERE attachment.object_key IN (SELECT object_key FROM linked);

CREATE FUNCTION public.reserve_message_attachment(p_file_name text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    actor uuid := auth.uid();
    safe_name text;
    new_key text;
BEGIN
    IF actor IS NULL THEN
        RAISE EXCEPTION 'Sign-in required' USING ERRCODE = '42501';
    END IF;

    safe_name := regexp_replace(left(COALESCE(p_file_name, ''), 120), '[^A-Za-z0-9._-]+', '-', 'g');
    IF safe_name IN ('', '.', '..') THEN
        safe_name := 'attachment';
    END IF;

    new_key := actor::text || '/attachments/' || gen_random_uuid()::text || '/' || safe_name;
    INSERT INTO public.message_attachment_objects (object_key, uploader_id)
    VALUES (new_key, actor);
    RETURN new_key;
END
$$;

CREATE FUNCTION public.message_attachment_can_upload(p_object_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.message_attachment_objects AS attachment
        WHERE attachment.object_key = p_object_key AND attachment.uploader_id = auth.uid()
            AND NOT attachment.published AND attachment.object_key ~ '^[^/]+/attachments/'
    );
$$;

CREATE FUNCTION public.message_attachment_can_read(p_object_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.message_attachment_objects AS attachment
        WHERE attachment.object_key = p_object_key
            AND CASE WHEN NOT attachment.published THEN attachment.uploader_id = auth.uid()
            ELSE EXISTS (
                SELECT 1 FROM public.message_attachment_conversations AS binding
                JOIN public.conversation_members AS member ON member.conversation_id = binding.conversation_id
                WHERE binding.object_key = attachment.object_key AND member.user_id = auth.uid()
            ) END
    );
$$;

REVOKE ALL ON FUNCTION public.reserve_message_attachment(text),
    public.message_attachment_can_upload(text),
    public.message_attachment_can_read(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.reserve_message_attachment(text),
    public.message_attachment_can_upload(text),
    public.message_attachment_can_read(text)
TO authenticated;

-- Bind in the transaction which admits the message under existing RLS or
-- the supported announcement transaction. Only the uploader can grant a
-- conversation access, and the uploader must currently belong to it.
CREATE FUNCTION public.bind_message_attachments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    actor uuid := auth.uid();
    linked_attachment record;
BEGIN
    IF actor IS NULL OR NEW.sender_id IS DISTINCT FROM actor OR NOT EXISTS (
        SELECT 1 FROM public.conversation_members AS member
        WHERE member.conversation_id = NEW.conversation_id AND member.user_id = actor
    ) THEN
        RETURN NEW;
    END IF;

    FOR linked_attachment IN
        SELECT attachment.object_key, attachment.published
        FROM public.message_attachment_objects AS attachment
        WHERE attachment.uploader_id = actor
            AND strpos(
                NEW.body,
                '](/api/messaging/file?path=' || public.message_attachment_encoded_key(attachment.object_key) || ')'
            ) > 0
        ORDER BY attachment.object_key
        FOR UPDATE
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM storage.objects AS object
            WHERE object.bucket_id = 'messages' AND object.name = linked_attachment.object_key
                AND COALESCE(NULLIF(to_jsonb(object)->>'owner_id', ''), object.owner::text) = actor::text
        ) THEN
            IF NOT linked_attachment.published THEN
                RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE = '22023';
            END IF;
            CONTINUE;
        END IF;

        INSERT INTO public.message_attachment_conversations (object_key, conversation_id)
        VALUES (linked_attachment.object_key, NEW.conversation_id)
        ON CONFLICT (object_key, conversation_id) DO NOTHING;

        IF NOT linked_attachment.published THEN
            UPDATE public.message_attachment_objects
            SET published = true
            WHERE object_key = linked_attachment.object_key;
        END IF;
    END LOOP;

    RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.bind_message_attachments()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER bind_message_attachments_on_insert
AFTER INSERT ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.bind_message_attachments();

CREATE POLICY messages_attachment_insert_owner ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'messages' AND public.message_attachment_can_upload(name));

CREATE POLICY messages_attachment_select_authorized ON storage.objects
FOR SELECT TO authenticated
USING (bucket_id = 'messages' AND public.message_attachment_can_read(name));

-- Protect new keys even while old permissive policies coexist in expand.
CREATE POLICY messages_attachment_insert_guard ON storage.objects
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (bucket_id <> 'messages' OR name !~ '^[^/]+/attachments/' OR public.message_attachment_can_upload(name));

CREATE POLICY messages_attachment_select_guard ON storage.objects
AS RESTRICTIVE FOR SELECT TO authenticated
USING (bucket_id <> 'messages' OR name !~ '^[^/]+/attachments/' OR public.message_attachment_can_read(name));

CREATE POLICY messages_attachment_update_guard ON storage.objects
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (bucket_id <> 'messages' OR name !~ '^[^/]+/attachments/')
WITH CHECK (bucket_id <> 'messages' OR name !~ '^[^/]+/attachments/');

CREATE POLICY messages_attachment_delete_guard ON storage.objects
AS RESTRICTIVE FOR DELETE TO authenticated
USING (bucket_id <> 'messages' OR name !~ '^[^/]+/attachments/');

COMMIT;
