type TaskRow = Record<string, unknown>;
export type TaskCoverage = { status: "complete" | "limited" | "unavailable"; loaded: number; total: number | null; message?: string };
type Page = { data?: unknown; pagination?: { offset?: unknown; limit?: unknown; has_more?: unknown; next_offset?: unknown; total?: unknown }; stale_data?: boolean };
const limit = 100;
const maxPages = 20;
/** Fetch a bounded, fresh assigned task register; never treat a partial page as all tasks. */
export async function fetchEmployeeTaskPages(fetchPage: (offset: number, limit: number) => Promise<Page>, isCancelled: () => boolean = () => false): Promise<{ rows: TaskRow[]; coverage: TaskCoverage }> {
  return fetchEmployeeRegisterPages("Task", fetchPage, isCancelled);
}
export async function fetchEmployeeTicketPages(fetchPage: (offset: number, limit: number) => Promise<Page>, isCancelled: () => boolean = () => false): Promise<{ rows: TaskRow[]; coverage: TaskCoverage }> {
  return fetchEmployeeRegisterPages("Ticket", fetchPage, isCancelled);
}
export async function fetchEmployeeTicketMessagePages(fetchPage: (offset: number, limit: number) => Promise<Page>, isCancelled: () => boolean = () => false): Promise<{ rows: TaskRow[]; coverage: TaskCoverage }> {
  return fetchEmployeeRegisterPages("Message", fetchPage, isCancelled);
}
async function fetchEmployeeRegisterPages(label: "Task" | "Ticket" | "Message", fetchPage: (offset: number, limit: number) => Promise<Page>, isCancelled: () => boolean): Promise<{ rows: TaskRow[]; coverage: TaskCoverage }> {
  const rows: TaskRow[] = [], seen = new Set<string>();
  let offset = 0, total: number | null = null;
  for (let pageNo = 0; pageNo < maxPages; pageNo++) {
    if (isCancelled()) throw new Error(`${label} loading cancelled.`);
    const page = await fetchPage(offset, limit);
    if (isCancelled()) throw new Error(`${label} loading cancelled.`);
    const p = page.pagination;
    if (page.stale_data || !p || !Array.isArray(page.data) || p.offset !== offset || p.limit !== limit || typeof p.next_offset !== "number" || p.next_offset !== offset + page.data.length || page.data.length > limit || typeof p.total !== "number" || !Number.isSafeInteger(p.total) || p.total < p.next_offset || typeof p.has_more !== "boolean" || p.has_more !== (p.next_offset < p.total) || (p.has_more && page.data.length !== limit) || (total !== null && total !== p.total)) throw new Error(`${label} list changed or the service returned incomplete pagination. Refresh to retry.`);
    total = p.total;
    for (const item of page.data) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id || seen.has(item.id)) throw new Error(`${label} list changed while loading. Refresh to retry.`);
      seen.add(item.id); rows.push(item as TaskRow);
    }
    if (!p.has_more) return { rows, coverage: { status: "complete", loaded: rows.length, total } };
    offset = p.next_offset;
  }
  return { rows, coverage: { status: "limited", loaded: rows.length, total, message: `The 2,000-${label.toLowerCase()} safety limit was reached. Only the loaded ${label.toLowerCase()}s are shown; more exist on the server.` } };
}
