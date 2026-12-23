-- Reserve managed invoice objects atomically across all references before permanent copy.
CREATE TABLE IF NOT EXISTS staged_invoice_booking_claims (
 object_key TEXT PRIMARY KEY NOT NULL,
 stage_id TEXT NOT NULL REFERENCES staged_invoice_uploads(stage_id) ON DELETE CASCADE,
 client_id TEXT NOT NULL,
 shipment_id TEXT NOT NULL,
 booking_key_hash TEXT NOT NULL,
 claimed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS staged_invoice_claim_stage ON staged_invoice_booking_claims(stage_id,client_id);
CREATE INDEX IF NOT EXISTS staged_invoice_claim_shipment ON staged_invoice_booking_claims(client_id,shipment_id);
-- Only unresolved managed permanent-copy intents; successful files have permanent references.
CREATE TABLE IF NOT EXISTS staged_invoice_copy_reservations (
 object_key TEXT PRIMARY KEY NOT NULL,
 shipment_id TEXT NOT NULL,
 client_id TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS staged_invoice_copy_owner ON staged_invoice_copy_reservations(client_id,shipment_id);
-- Tombstone persists independently of claims so a failed pre-carrier draft cannot be manually rebooked.
CREATE TABLE IF NOT EXISTS staged_invoice_booking_attempts (
 shipment_id TEXT PRIMARY KEY NOT NULL,
 client_id TEXT NOT NULL,
 booking_key_hash TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 carrier_started_at INTEGER,
 pre_carrier_failed_at INTEGER
);
CREATE INDEX IF NOT EXISTS staged_invoice_attempt_scope ON staged_invoice_booking_attempts(client_id,shipment_id);
