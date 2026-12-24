type Pagination = { total: number; offset: number; has_more: boolean; next_offset: number };
export type BillingPage<T> = { data: T[]; pagination: Pagination; applied_billing_filters?: true };

export function validateEmployeeBillingPage<T>(payload: BillingPage<T>, offset: number, filtered: boolean): BillingPage<T> {
  const page = payload.pagination;
  if (!Array.isArray(payload.data) || !page || page.offset !== offset ||
      !Number.isSafeInteger(page.total) || page.total < payload.data.length ||
      page.next_offset !== offset + payload.data.length || typeof page.has_more !== "boolean" ||
      (page.has_more && !payload.data.length)) {
    throw new Error("The server did not return a valid billing page. Refresh and try again.");
  }
  if (filtered && payload.applied_billing_filters !== true) {
    throw new Error("The server did not apply the billing filters. Refresh after the Worker has been updated.");
  }
  return payload;
}

export function formatEmployeeBillingAmount(value?: number | string | null, currency?: string) {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return "Amount pending";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "Amount pending";
  return `${currency || "INR"} ${amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function isEmployeeBillingPageOutOfRange(offset: number, total: number, visibleRows: number): boolean {
  return offset > 0 && total > 0 && offset >= total && visibleRows === 0;
}
