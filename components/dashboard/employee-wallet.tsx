"use client";

import { useEffect, useState } from "react";
import { RefreshCw, WalletCards } from "lucide-react";
import { useEmployee } from "@/components/dashboard/employee-provider";
import { getPssErrorDetails, pssApi } from "@/lib/pss-api";
import { employeeFinanceScopeKey, formatEmployeeWalletAmount, formatWalletBalanceAfter, validateEmployeeFinanceRegister, type EmployeeFinancePage } from "@/lib/employee-finance-register";

type WalletRow = {
  id: string;
  client_id: string;
  type?: string | null;
  amount?: number | string | null;
  balance_after?: number | string | null;
  reference?: string | null;
  status?: string | null;
  created_at?: string | null;
};
const PAGE_SIZE = 100;

export default function EmployeeWallet() {
  const { can, profile, getVisibleClients } = useEmployee();
  if (!can("admin.wallet.view")) return null;
  return <EmployeeWalletRegister key={employeeFinanceScopeKey(profile.id, profile.assignedClientIds)} assignedClientIds={profile.assignedClientIds} clients={getVisibleClients()} />;
}

function EmployeeWalletRegister({ assignedClientIds, clients }: { assignedClientIds: readonly string[]; clients: ReturnType<ReturnType<typeof useEmployee>["getVisibleClients"]> }) {
  const [scope] = useState(assignedClientIds);
  const [rows, setRows] = useState<WalletRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [pagination, setPagination] = useState({ total: 0, has_more: false, next_offset: 0 });
  const clientName = (id: string) => clients.find((client) => client.id === id)?.name ?? "Assigned client";
  const refresh = () => { setLoading(true); setRows([]); setNotice(""); setRevision(v => v + 1); };
  const moveTo = (next: number) => { if (loading || next === offset) return; setRows([]); setLoading(true); setNotice(""); setOffset(next); };

  useEffect(() => {
    let active = true;
    void pssApi<EmployeeFinancePage<WalletRow>>(`/v1/wallet?limit=100&offset=${offset}`, { cache: "no-store" }).then(result => {
      if (!active) return;
      const page = validateEmployeeFinanceRegister(result, offset, PAGE_SIZE, scope);
      setRows(page.data);
      setPagination(page.pagination);
    }).catch(error => {
      if (!active) return;
      setRows([]);
      setNotice(getPssErrorDetails(error, "Wallet activity is unavailable.").message);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [offset, revision, scope]);

  return (
    <section className="rounded-xl border border-border/70 bg-card shadow-xs">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-4">
        <div>
          <h1 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-primary"><WalletCards className="size-3.5" /> Wallet activity</h1>
          <p className="mt-1 text-xs text-muted-foreground">Read-only transaction history for assigned clients. Wallet adjustments require a separate authorized control flow.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-semibold disabled:opacity-50"><RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
      </div>
      {notice ? <div role="alert" className="flex items-center justify-between gap-3 border-b border-destructive/20 bg-destructive/5 px-5 py-3 text-xs text-destructive"><span>Wallet register could not be verified. No stale records are shown. {notice}</span><button type="button" onClick={refresh} className="font-semibold underline">Retry</button></div> : loading ? <div role="status" className="p-6 text-sm text-muted-foreground">Loading wallet activity…</div> : <>
        {rows.length ? <><p className="border-b border-border/60 px-5 py-3 text-xs text-muted-foreground">Showing {offset + 1}–{offset + rows.length} of {pagination.total} transactions</p><div className="divide-y divide-border/60">{rows.map(row => <article key={row.id} className="grid gap-2 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"><div className="min-w-0"><p className="truncate text-sm font-semibold">{row.reference || "Wallet transaction"}</p><p className="mt-1 text-xs text-muted-foreground">{clientName(row.client_id)} · {row.type || "activity"} · {row.status || "status unavailable"}</p><p className="mt-1 text-[11px] text-muted-foreground">{row.created_at ? new Date(row.created_at).toLocaleString() : "Date unavailable"}</p></div><div className="text-left sm:text-right"><p className="text-sm font-semibold">{formatEmployeeWalletAmount(row.amount)}</p><p className="mt-1 text-[11px] text-muted-foreground">Balance after: {formatWalletBalanceAfter(row.balance_after, row.status)}</p></div></article>)}</div></> : offset > 0 ? <div className="space-y-3 p-6 text-center text-xs text-muted-foreground"><p>This wallet page is no longer available.</p><button type="button" onClick={() => moveTo(0)} className="rounded border border-border px-3 py-2">Back to first page</button></div> : <div className="p-6 text-sm text-muted-foreground">No wallet activity for the assigned client scope.</div>}
        {(offset > 0 || pagination.has_more) && <nav aria-label="Wallet pages" className="flex justify-end gap-2 border-t border-border px-5 py-3"><button type="button" disabled={offset === 0} onClick={() => moveTo(Math.max(0, offset - PAGE_SIZE))} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-50">Previous</button><button type="button" disabled={!pagination.has_more} onClick={() => moveTo(pagination.next_offset)} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-50">Next</button></nav>}
      </>}
    </section>
  );
}
