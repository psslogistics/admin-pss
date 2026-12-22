# Credit receipt reconciliation (Finance review required)

This candidate does not enable receipt reconciliation in production. The Worker
feature gate CREDIT_RECEIPT_RECONCILIATION_ENABLED must be exactly true; it is
unset by default. Apply the local D1 migration and approve the receiving bank
statement workflow, designated Finance operators, and documented verification
process before any release or enablement. The endpoint records evidence
verified by an authorized operator; it cannot independently interrogate a bank
or prove that a transfer cleared.

GET /v1/billing/:id/credit-receipt returns the scoped invoice and availability,
plus the immutable existing receipt when the feature is enabled. POST requires
Idempotency-Key, client_id, invoice_number, amount_paise (integer in INR
minor units), payment_reference (globally unique normalized bank transaction
reference; letters, digits, hyphen), received_on (YYYY-MM-DD, not future),
evidence_locator (a non-secret statement location), independently_verified
(true after checking the credited bank statement independently). No documents,
account credentials, or bank account numbers should be pasted in the locator.
System Super Admin or assigned employee with the exact
admin.billing.credit_receipt.reconcile permission is required. Ordinary
billing permission, API key and client portal are not sufficient. The patch
does not grant this permission to any user.

Only a single confirmed, non-cancelled, entirely unpaid, priced staff-credit
shipment invoice with matching line-item total and received balance is
eligible. Partial payments, overpayment, bundled receipts, unidentified
receipts, refunds or reversals, disputed invoices and adjustments after receipt
must remain with Finance. The receipt is unique and immutable, changes the
existing pending invoice atomically, and does not create or alter wallet
transactions. An exact same-actor request replay returns the same receipt.
Different requests with the same reference or key conflict. No receipt causes
a bank transfer, refund or provider cancellation. Existing client/API prepaid
booking and billing rules remain unchanged.

No UI control is introduced before Finance approves usage and permission
assignment. The existing paid/pending billing display reflects reconciliation
when and only when the gated receipt endpoint has cleared an invoice.
