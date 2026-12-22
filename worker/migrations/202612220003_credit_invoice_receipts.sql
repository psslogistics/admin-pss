-- One independently verified receipt may clear one whole staff-credit invoice.
-- No partial, multi-invoice, excess, reversal or refund allocation is permitted.
CREATE TABLE IF NOT EXISTS credit_invoice_receipts (
  id TEXT PRIMARY KEY,
  billing_id TEXT NOT NULL UNIQUE REFERENCES billing_records(id),
  client_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reference TEXT NOT NULL UNIQUE,
  received_on TEXT NOT NULL,
  evidence_locator TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  request_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(actor_user_id, idempotency_key)
);
CREATE TRIGGER IF NOT EXISTS credit_receipt_settle
BEFORE INSERT ON credit_invoice_receipts
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM billing_records b
    JOIN shipments s ON s.id=b.shipment_id AND s.client_id=b.client_id
    JOIN pricing_shipment_snapshots p ON p.shipment_id=b.shipment_id AND p.client_id=b.client_id
    WHERE b.id=NEW.billing_id AND b.client_id=NEW.client_id
      AND b.invoice_number=NEW.invoice_number AND b.status='pending' AND b.paid_at IS NULL
      AND abs(b.amount*100-NEW.amount_paise)<0.00001
      AND lower(s.status) NOT IN ('cancelled','exception','failed','draft')
      AND s.provider_sync_status='confirmed'
      AND CASE WHEN json_valid(p.original_client_breakdown_json) THEN json_extract(p.original_client_breakdown_json,'$.billing_settlement_mode') ELSE NULL END='credit'
      AND 1=(SELECT COUNT(*) FROM billing_records other WHERE other.shipment_id=b.shipment_id AND other.client_id=b.client_id AND other.status NOT IN ('void','cancelled'))
      AND EXISTS (SELECT 1 FROM billing_line_items l WHERE l.billing_id=b.id)
      AND abs((SELECT SUM(l.amount) FROM billing_line_items l WHERE l.billing_id=b.id AND l.client_id=b.client_id AND l.shipment_id=b.shipment_id)*100-NEW.amount_paise)<0.00001
  ) THEN RAISE(ABORT,'CREDIT_RECEIPT_INVOICE_CHANGED') END;
  UPDATE billing_records SET status='paid', paid_at=NEW.received_on, updated_at=CURRENT_TIMESTAMP
    WHERE id=NEW.billing_id AND client_id=NEW.client_id;
END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_immutable_update BEFORE UPDATE ON credit_invoice_receipts
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_immutable_delete BEFORE DELETE ON credit_invoice_receipts
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_invoice_guard BEFORE UPDATE ON billing_records
WHEN EXISTS (SELECT 1 FROM credit_invoice_receipts r WHERE r.billing_id=OLD.id)
AND (NEW.id IS NOT OLD.id OR NEW.client_id IS NOT OLD.client_id OR NEW.shipment_id IS NOT OLD.shipment_id
 OR NEW.invoice_number IS NOT OLD.invoice_number OR NEW.amount IS NOT OLD.amount OR NEW.status IS NOT OLD.status OR NEW.paid_at IS NOT OLD.paid_at)
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_FINANCE_REVIEW_REQUIRED'); END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_invoice_delete BEFORE DELETE ON billing_records
WHEN EXISTS (SELECT 1 FROM credit_invoice_receipts r WHERE r.billing_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_FINANCE_REVIEW_REQUIRED'); END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_items_insert BEFORE INSERT ON billing_line_items
WHEN EXISTS (SELECT 1 FROM credit_invoice_receipts r WHERE r.billing_id=NEW.billing_id)
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_FINANCE_REVIEW_REQUIRED'); END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_items_update BEFORE UPDATE ON billing_line_items
WHEN EXISTS (SELECT 1 FROM credit_invoice_receipts r WHERE r.billing_id IN (OLD.billing_id,NEW.billing_id))
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_FINANCE_REVIEW_REQUIRED'); END;
CREATE TRIGGER IF NOT EXISTS credit_receipt_items_delete BEFORE DELETE ON billing_line_items
WHEN EXISTS (SELECT 1 FROM credit_invoice_receipts r WHERE r.billing_id=OLD.billing_id)
BEGIN SELECT RAISE(ABORT,'CREDIT_RECEIPT_FINANCE_REVIEW_REQUIRED'); END;
