ALTER TABLE real_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'
  CHECK(kind IN ('message','reaction') AND
    (kind='message' OR (state NOT IN ('awaiting_reply','telegram_sending') AND sealed_media IS NULL)));
CREATE TABLE real_reaction_receipts (
  target_tag TEXT PRIMARY KEY NOT NULL CHECK(length(target_tag)=64),
  intent_id TEXT NOT NULL CHECK(length(intent_id)=36),
  intent_kind TEXT NOT NULL CHECK(intent_kind IN ('reply','notification')),
  grant_id TEXT NOT NULL CHECK(length(grant_id) BETWEEN 1 AND 128),
  client_id TEXT NOT NULL CHECK(length(client_id) BETWEEN 1 AND 128),
  accepted_at_ms INTEGER NOT NULL,
  purge_at_ms INTEGER NOT NULL CHECK(purge_at_ms=accepted_at_ms+604800000),
  last_date INTEGER NOT NULL DEFAULT 0 CHECK(last_date>=0),
  last_update_id INTEGER NOT NULL DEFAULT -1 CHECK(last_update_id>=-1)
);
CREATE INDEX real_reaction_receipts_purge ON real_reaction_receipts(purge_at_ms);
