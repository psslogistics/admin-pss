-- Dedicated API access requests, no raw credentials stored.
CREATE TABLE IF NOT EXISTS api_access_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  requested_by_user_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 1 AND 1000),
  requested_scopes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled','claimed','expired')),
  reviewed_by_user_id TEXT,
  reviewed_at TEXT,
  decision_note TEXT,
  claim_by TEXT,
  key_expires_at TEXT,
  api_key_id TEXT UNIQUE,
  claimed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_api_access_requests_client_user ON api_access_requests(client_id,requested_by_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_access_requests_status ON api_access_requests(status,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_access_requests_one_open ON api_access_requests(client_id,requested_by_user_id) WHERE status IN ('pending','approved');

CREATE TABLE IF NOT EXISTS api_access_request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  decision_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_api_access_request_events ON api_access_request_events(request_id,created_at);
CREATE TRIGGER IF NOT EXISTS api_access_request_created
AFTER INSERT ON api_access_requests
BEGIN
  INSERT INTO api_access_request_events(id,request_id,client_id,event_type,actor_user_id)
  VALUES(lower(hex(randomblob(16))),NEW.id,NEW.client_id,'requested',NEW.requested_by_user_id);
END;
CREATE TRIGGER IF NOT EXISTS api_access_request_changed
AFTER UPDATE OF status ON api_access_requests WHEN OLD.status<>NEW.status
BEGIN
  INSERT INTO api_access_request_events(id,request_id,client_id,event_type,actor_user_id,decision_note)
  VALUES(lower(hex(randomblob(16))),NEW.id,NEW.client_id,NEW.status,
    CASE WHEN NEW.status IN ('approved','rejected') THEN NEW.reviewed_by_user_id ELSE NEW.requested_by_user_id END,
    CASE WHEN NEW.status IN ('approved','rejected') THEN NEW.decision_note ELSE NULL END);
END;
