export type ShipmentPage = { offset: number; limit: number; next_offset: number; has_more: boolean; total: number };

/** A scoped page is only usable when its identity and cursor are attested. */
export function verifyEmployeeShipmentPage<T extends {id: string; client_id: string}>(
  response: { data?: T[]; pagination?: unknown },
  assignedClientIds: readonly string[], offset: number, limit: number, clientId?: string,
): { rows: T[]; page: ShipmentPage } {
  const rows = response.data;
  const page = response.pagination as Partial<ShipmentPage> | undefined;
  if (!Array.isArray(rows) || rows.length > limit || !page ||
      page.offset !== offset || page.limit !== limit ||
      page.next_offset !== offset + rows.length ||
      typeof page.total !== "number" || !Number.isSafeInteger(page.total) || page.total < 0 ||
      typeof page.has_more !== "boolean" ||
      (rows.length > 0 && page.total < offset + rows.length) ||
      page.has_more !== (offset + rows.length < page.total) ||
      (page.has_more && rows.length !== limit)) {
    throw Error("The shipment service returned incomplete pagination. Refresh to retry.");
  }
  const allowed = new Set(assignedClientIds);
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id.trim() || ids.has(row.id) ||
        !allowed.has(row.client_id) || (clientId && row.client_id !== clientId)) {
      throw Error("The shipment service returned an unconfirmed client scope. Refresh to retry.");
    }
    ids.add(row.id);
  }
  return { rows, page: page as ShipmentPage };
}
