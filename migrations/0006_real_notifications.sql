CREATE TABLE real_notifications (
  notification_id TEXT PRIMARY KEY NOT NULL,
  content_tag TEXT NOT NULL CHECK(length(content_tag)=64),
  accepted_at_ms INTEGER NOT NULL,
  purge_at_ms INTEGER NOT NULL CHECK(purge_at_ms=accepted_at_ms+604800000),
  state TEXT NOT NULL CHECK(state IN ('sending','sent','failed','unknown')),
  claim_token TEXT,
  claim_until_ms INTEGER,
  CHECK((state='sending' AND claim_token IS NOT NULL AND claim_until_ms=accepted_at_ms+60000)
    OR (state<>'sending' AND claim_token IS NULL AND claim_until_ms IS NULL))
);
CREATE INDEX real_notifications_rate ON real_notifications(accepted_at_ms);
CREATE INDEX real_notifications_purge ON real_notifications(purge_at_ms);
CREATE INDEX real_notifications_claim ON real_notifications(state,claim_until_ms);
