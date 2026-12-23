-- Only new temporary invoice stages are recorded here. No legacy or permanent object is changed.
CREATE TABLE IF NOT EXISTS staged_invoice_uploads (
  stage_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  documents_json TEXT NOT NULL,
  stage_status TEXT NOT NULL CHECK(stage_status IN ('uploading','ready','cleaned')),
  lease_id TEXT NOT NULL,
  lease_until INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  response_body TEXT,
  cleaned_at INTEGER,
  cleanup_retry_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(client_id,key_hash)
);
CREATE INDEX IF NOT EXISTS staged_invoice_expiry ON staged_invoice_uploads(expires_at,stage_status,lease_until,cleanup_retry_at);
CREATE TABLE IF NOT EXISTS staged_invoice_disposals (
  object_key TEXT PRIMARY KEY,
  stage_id TEXT NOT NULL REFERENCES staged_invoice_uploads(stage_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('consumed','expired')),
  marked_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS staged_invoice_disposal_stage ON staged_invoice_disposals(stage_id,client_id);
