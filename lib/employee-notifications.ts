import type { DemoNotification } from "./employee-data";

export const NOTIFICATION_PAGE_SIZE = 50;
export type NotificationPage = { rows: DemoNotification[]; offset: number; total: number; nextOffset: number; hasMore: boolean };

/** An incomplete page is never represented as an empty or all-read register. */
export function parseNotificationPage(value: unknown, offset: number, employeeId: string, assignedClientIds: readonly string[]): NotificationPage {
  if (!value || typeof value !== "object") throw new Error("Notification register response is unavailable.");
  const response = value as { ok?: boolean; data?: unknown; pagination?: Record<string, unknown>; stale_data?: boolean };
  const page = response.pagination;
  if (response.ok !== true || response.stale_data || !page || !Array.isArray(response.data) || page.offset !== offset || page.limit !== NOTIFICATION_PAGE_SIZE
    || typeof page.total !== "number" || !Number.isSafeInteger(page.total) || page.total < offset
    || page.next_offset !== offset + response.data.length || response.data.length > NOTIFICATION_PAGE_SIZE
    || page.next_offset > page.total || typeof page.has_more !== "boolean" || page.has_more !== (page.next_offset < page.total)
    || (page.has_more && response.data.length !== NOTIFICATION_PAGE_SIZE)) throw new Error("The notification page could not be verified. Refresh the register.");
  const clients = new Set(assignedClientIds), seen = new Set<string>();
  const rows: DemoNotification[] = response.data.map(row => {
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id || seen.has(row.id)
      || !((employeeId && row.recipient_user_id === employeeId) || (typeof row.client_id === "string" && clients.has(row.client_id)))
      || typeof row.title !== "string" || typeof row.message !== "string" || ![true, false, 0, 1].includes(row.is_read)) throw new Error("Notification identity or recipient scope could not be verified.");
    seen.add(row.id);
    return { id: row.id, title: row.title, detail: row.message, tone: row.type === "warning" ? "warning" : "info", read: Boolean(row.is_read) };
  });
  return { rows, offset, total: page.total, nextOffset: page.next_offset as number, hasMore: page.has_more };
}

/** Retry only an unconfirmed write; accepted writes release their stored key. */
export function createNotificationReadRequests(makeKey: () => string = () => crypto.randomUUID()) {
  const keys = new Map<string, string>();
  return async (actor: string, id: string, send: (key: string) => Promise<unknown>) => {
    const signature = JSON.stringify([actor, id, true]);
    const key = keys.get(signature) ?? makeKey();
    keys.set(signature, key);
    const result = await send(key) as { ok?: boolean; data?: { id?: string; is_read?: boolean } } | null;
    if (result?.ok !== true || result.data?.id !== id || result.data.is_read !== true) throw new Error("Notification read status could not be confirmed. Retry the same record.");
    if (keys.get(signature) === key) keys.delete(signature);
  };
}

/** Bound each page action to displayed ids. A partial failure is reported, not lost. */
export async function markDisplayedNotifications(ids: readonly string[], mark: (id: string) => Promise<{ error?: string }>) {
  const distinct = [...new Set(ids)];
  if (!distinct.length || distinct.length > NOTIFICATION_PAGE_SIZE || distinct.some(id => !id)) throw new Error("Select a valid displayed notification range.");
  const confirmedIds: string[] = [], failedIds: string[] = [];
  for (let i = 0; i < distinct.length; i += 4) {
    const results = await Promise.all(distinct.slice(i, i + 4).map(async id => {
      try { return { id, ok: !(await mark(id)).error }; }
      catch { return { id, ok: false }; }
    }));
    for (const result of results) (result.ok ? confirmedIds : failedIds).push(result.id);
  }
  return { confirmedIds, failedIds };
}
