/** The Worker is authoritative for assignments; reject inconsistent responses in the UI too. */
type ScopedRow = { id?: unknown; client_id?: unknown };
export type EmployeeFinancePage<T> = { data: T[]; pagination: { total: number; offset: number; has_more: boolean; next_offset: number }; applied_billing_filters?: true };

export function validateEmployeeFinanceRegister<T extends ScopedRow>(
  payload: EmployeeFinancePage<T>, offset: number, limit: number, assignedClientIds: readonly string[], selectedClient = "",
): EmployeeFinancePage<T> {
  const page = payload?.pagination;
  if (!Array.isArray(payload?.data) || !page || page.offset !== offset ||
    !Number.isSafeInteger(page.total) || page.total < 0 ||
    payload.data.length > limit || page.next_offset !== offset + payload.data.length ||
    typeof page.has_more !== "boolean" ||
    (payload.data.length > 0 && page.next_offset > page.total) ||
    page.has_more !== (page.next_offset < page.total) ||
    (page.has_more && payload.data.length !== limit)) {
    throw new Error("Finance register pagination could not be verified. Refresh and try again.");
  }
  const scope = new Set(assignedClientIds);
  const seen = new Set<string>();
  if ((selectedClient && !scope.has(selectedClient)) || payload.data.some(row => {
    if (!row || typeof row.id !== "string" || !row.id.trim() || seen.has(row.id) ||
      typeof row.client_id !== "string" || !scope.has(row.client_id) ||
      (selectedClient && row.client_id !== selectedClient)) return true;
    seen.add(row.id);
    return false;
  }) || (!scope.size && page.total !== 0)) {
    throw new Error("Finance register client scope could not be verified. Refresh and try again.");
  }
  return payload;
}

export function employeeFinanceScopeKey(employeeId: string, assignedClientIds: readonly string[]) {
  return JSON.stringify([employeeId, [...new Set(assignedClientIds)].sort()]);
}

export function formatEmployeeWalletAmount(value: unknown) {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return "Amount unavailable";
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(amount)
    : "Amount unavailable";
}

export function formatWalletBalanceAfter(value: unknown, status?: string | null) {
  const normalized = typeof status === "string" ? status.trim().toLowerCase() : undefined;
  if (normalized && ["pending", "rejected", "void"].includes(normalized)) return "Not posted";
  if (!normalized || !["posted", "approved"].includes(normalized)) return "Amount unavailable";
  return formatEmployeeWalletAmount(value);
}
