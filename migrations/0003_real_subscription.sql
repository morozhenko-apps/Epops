CREATE TABLE real_subscription (
  slot INTEGER PRIMARY KEY CHECK(slot=1),
  id TEXT NOT NULL CHECK(length(id)=64),
  grant_id TEXT NOT NULL CHECK(length(grant_id) BETWEEN 1 AND 128),
  client_id TEXT NOT NULL CHECK(length(client_id) BETWEEN 1 AND 128),
  state TEXT NOT NULL CHECK(state IN ('pending','active')),
  sealed TEXT,
  expires_at_ms INTEGER NOT NULL,
  claim_token TEXT CHECK(claim_token IS NULL OR length(claim_token)=36),
  claim_until_ms INTEGER,
  CHECK((claim_token IS NULL)=(claim_until_ms IS NULL)),
  CHECK((state='pending' AND sealed IS NULL AND expires_at_ms=0 AND claim_token IS NOT NULL)
      OR (state='active' AND sealed IS NOT NULL AND expires_at_ms>0))
);
