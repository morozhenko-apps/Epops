CREATE TABLE real_messages (
  request_id TEXT PRIMARY KEY NOT NULL CHECK(length(request_id)=36),
  event_id TEXT NOT NULL UNIQUE CHECK(length(event_id)=36),
  bot_id INTEGER NOT NULL CHECK(bot_id BETWEEN 1 AND 9007199254740991),
  update_id INTEGER NOT NULL CHECK(update_id BETWEEN 0 AND 9007199254740991),
  accepted_at_ms INTEGER NOT NULL CHECK(accepted_at_ms>0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms=accepted_at_ms+86400000),
  purge_at_ms INTEGER NOT NULL CHECK(purge_at_ms=accepted_at_ms+604800000),
  state TEXT NOT NULL CHECK(state IN ('queued','event_sending','awaiting_reply','telegram_sending','replied','failed','unknown','expired')),
  event_attempts INTEGER NOT NULL DEFAULT 0 CHECK(event_attempts BETWEEN 0 AND 5),
  event_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(event_confirmed IN (0,1)),
  next_attempt_at_ms INTEGER,
  lease_token TEXT CHECK(lease_token IS NULL OR length(lease_token)=36),
  lease_until_ms INTEGER,
  sealed_text TEXT,
  sealed_route TEXT,
  UNIQUE(bot_id,update_id),
  CHECK((state='queued' AND next_attempt_at_ms IS NOT NULL AND lease_token IS NULL AND lease_until_ms IS NULL)
    OR (state IN ('event_sending','telegram_sending') AND next_attempt_at_ms IS NULL AND lease_token IS NOT NULL AND lease_until_ms IS NOT NULL)
    OR (state NOT IN ('queued','event_sending','telegram_sending') AND next_attempt_at_ms IS NULL AND lease_token IS NULL AND lease_until_ms IS NULL)),
  CHECK((state IN ('queued','event_sending','awaiting_reply') AND sealed_text IS NOT NULL AND sealed_route IS NOT NULL)
    OR (state='telegram_sending' AND sealed_text IS NULL AND sealed_route IS NOT NULL)
    OR (state IN ('replied','failed','unknown','expired') AND sealed_text IS NULL AND sealed_route IS NULL)),
  CHECK(event_confirmed=0 OR event_attempts>0),
  CHECK(state NOT IN ('event_sending','awaiting_reply','telegram_sending','replied','unknown') OR event_attempts>0)
);
CREATE INDEX real_messages_due ON real_messages(state,next_attempt_at_ms,lease_until_ms,accepted_at_ms);
CREATE INDEX real_messages_expiry ON real_messages(expires_at_ms);
CREATE INDEX real_messages_purge ON real_messages(purge_at_ms);
