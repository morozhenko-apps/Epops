ALTER TABLE real_messages ADD COLUMN sealed_media TEXT
  CHECK(sealed_media IS NULL OR state IN ('queued','event_sending','awaiting_reply'));
