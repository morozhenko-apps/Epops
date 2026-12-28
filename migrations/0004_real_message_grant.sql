ALTER TABLE real_messages ADD COLUMN dispatch_grant_id TEXT
  CHECK(dispatch_grant_id IS NULL OR length(dispatch_grant_id) BETWEEN 1 AND 128);
ALTER TABLE real_messages ADD COLUMN dispatch_client_id TEXT
  CHECK((dispatch_grant_id IS NULL)=(dispatch_client_id IS NULL)
    AND (dispatch_client_id IS NULL OR length(dispatch_client_id) BETWEEN 1 AND 128));
