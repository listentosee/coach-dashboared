-- Supabase Realtime does not apply row policies to DELETE events, so any
-- signed-in subscriber could receive the primary key of a deleted row on a
-- published table. No part of the app listens for DELETE or TRUNCATE, so the
-- publication stops emitting them. INSERT and UPDATE events are unchanged.
ALTER PUBLICATION supabase_realtime SET (publish = 'insert, update');
