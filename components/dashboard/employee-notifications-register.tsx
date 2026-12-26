"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCheck } from "lucide-react";
import { markDisplayedNotifications, NOTIFICATION_PAGE_SIZE, parseNotificationPage, type NotificationPage } from "@/lib/employee-notifications";

export function EmployeeNotificationsRegister({ employeeId, assignedClientIds, fetchPage, markRead }: {
  employeeId: string;
  assignedClientIds: readonly string[];
  fetchPage: (offset: number, limit: number) => Promise<unknown>;
  markRead: (id: string) => Promise<{ error?: string }>;
}) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; page: NotificationPage | null; error: string } | null>(null);
  const pageKey = JSON.stringify([employeeId, assignedClientIds, offset, refresh]);
  const page = result?.key === pageKey ? result.page : null;
  const loadError = result?.key === pageKey ? result.error : "";
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const requestId = useRef(0);
  useEffect(() => {
    let active = true;
    const request = ++requestId.current;
    void fetchPage(offset, NOTIFICATION_PAGE_SIZE)
      .then(result => parseNotificationPage(result, offset, employeeId, assignedClientIds))
      .then(result => { if (active && request === requestId.current) setResult({key:pageKey,page:result,error:""}); })
      .catch(() => { if (active && request === requestId.current) setResult({key:pageKey,page:null,error:"Notification register could not be verified. Retry before marking any records read."}); });
    return () => { active = false; };
  }, [assignedClientIds, employeeId, fetchPage, offset, pageKey]);

  const unreadIds = page?.rows.filter(item => !item.read).map(item => item.id) ?? [];
  const mark = async (ids: string[]) => {
    if (!page || lock.current || ids.some(id => !unreadIds.includes(id))) return;
    const pageRequest = requestId.current;
    lock.current = true; setBusy(true); setNotice(null);
    try {
      const result = await markDisplayedNotifications(ids, markRead);
      if (pageRequest !== requestId.current) return;
      const confirmed = new Set(result.confirmedIds);
      setResult(current => current?.key === pageKey && current.page ? { ...current, page: { ...current.page, rows: current.page.rows.map(row => confirmed.has(row.id) ? { ...row, read: true } : row) } } : current);
      const failure = result.failedIds.length;
      setNotice({ failed: failure > 0, text: failure
        ? `${confirmed.size} displayed notification${confirmed.size === 1 ? "" : "s"} confirmed read; ${failure} could not be confirmed. Retry the remaining unread records or refresh to verify them.`
        : `${confirmed.size} displayed notification${confirmed.size === 1 ? "" : "s"} confirmed read.` });
    } catch {
      if (pageRequest === requestId.current) setNotice({ failed: true, text: "Notification read status could not be verified. Refresh or retry." });
    } finally { lock.current = false; setBusy(false); }
  };
  const navigate = (next: number) => { setNotice(null); setOffset(next); };
  return <section className="space-y-3" aria-busy={!page && !loadError || busy}>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card p-4">
      <div>
        <p role="status" className="text-sm font-medium">{page ? `Showing ${page.rows.length ? page.offset + 1 : 0}–${page.offset + page.rows.length} of ${page.total} notifications` : loadError ? "Notification register unavailable" : "Loading notification register…"}</p>
        {page && <p className="mt-1 text-xs text-muted-foreground"><strong className="text-primary">{unreadIds.length} unread</strong> on this page. Older pages are unchanged when you mark these notifications read.</p>}
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={() => { setNotice(null); setRefresh(value => value + 1); }} disabled={busy || !page && !loadError} className="min-h-11 rounded-lg border border-border px-3 py-2 text-sm font-semibold disabled:opacity-40">Refresh</button>
        <button type="button" onClick={() => void mark(unreadIds)} disabled={!page || !unreadIds.length || busy} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm font-semibold disabled:opacity-40"><CheckCheck className="size-3.5" />{busy ? "Saving…" : "Mark shown read"}</button>
      </div>
    </div>
    {loadError && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">{loadError}{offset > 0 && <button type="button" className="ml-2 underline" onClick={() => navigate(0)}>Return to first page</button>}</p>}
    {notice && <p role={notice.failed ? "alert" : "status"} className="rounded-lg border border-dashed border-border p-3 text-xs">{notice.text}</p>}
    {page?.rows.map(item => <button key={item.id} type="button" onClick={() => void mark([item.id])} disabled={busy || item.read} className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left shadow-xs disabled:opacity-70 ${item.read ? "border-border/70 bg-card" : "border-primary/20 bg-primary/[0.04]"}`}>
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${item.read ? "bg-muted-foreground/30" : item.tone === "warning" ? "bg-amber-500" : "bg-primary"}`} />
      <span className="min-w-0 flex-1 break-words"><span className="block text-sm font-medium">{item.title}</span><span className="mt-1 block text-sm text-muted-foreground">{item.detail}</span></span>
      <span className="text-xs font-semibold text-primary">{item.read ? "Read" : "Unread"}</span>
    </button>)}
    {page && !page.rows.length && <p className="rounded-xl border border-border/70 p-8 text-center text-sm text-muted-foreground">No notifications in this register.</p>}
    {page && <nav aria-label="Notification pages" className="flex items-center justify-between rounded-xl border border-border/70 bg-card p-3 text-xs">
      <button type="button" disabled={busy || offset === 0} onClick={() => navigate(Math.max(0, offset - NOTIFICATION_PAGE_SIZE))} className="min-h-11 rounded border px-3 py-2 text-sm disabled:opacity-40">Previous</button>
      <span>Page {Math.floor(offset / NOTIFICATION_PAGE_SIZE) + 1}</span>
      <button type="button" disabled={busy || !page.hasMore} onClick={() => navigate(page.nextOffset)} className="min-h-11 rounded border px-3 py-2 text-sm disabled:opacity-40">Next</button>
    </nav>}
  </section>;
}
