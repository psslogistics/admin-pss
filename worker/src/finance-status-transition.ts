type FinanceRecord = { status: string; shipment_id?: string | null; paid_at?: string | null };
type Transition = { allowed: true; unchanged: boolean } | { allowed: false; reason: string };

// Approved wallet rows already count toward available balance, just as posted rows do.
// Reversal must be a separately reconciled ledger entry, never a status rollback.
export function financeStatusTransition(entity: "billing" | "wallet", record: FinanceRecord, requested: unknown): Transition {
  const current = record.status.trim().toLowerCase();
  const next = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  if (entity === "billing" && next === "paid") return { allowed: false, reason: "A paid invoice requires reconciled payment evidence." };
  if (current === next && next !== "") return { allowed: true, unchanged: true };
  if (entity === "billing") {
    if (record.shipment_id || record.paid_at || current === "paid") return { allowed: false, reason: "Shipment or settled invoices require the dedicated pricing, cancellation or Finance reconciliation workflow." };
    if ((current === "pending" && ["approved", "void", "cancelled"].includes(next)) ||
        (current === "approved" && ["void", "cancelled"].includes(next))) return { allowed: true, unchanged: false };
  } else {
    if ((current === "pending" && ["approved", "posted", "rejected", "void"].includes(next)) ||
        (current === "approved" && next === "posted")) return { allowed: true, unchanged: false };
  }
  return { allowed: false, reason: "This finance status transition is not supported. Do not reverse settled money or reopen a final record by changing its status." };
}
