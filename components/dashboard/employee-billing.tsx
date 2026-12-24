"use client";
import { assignedClientLabel } from "@/lib/assigned-client-label";

import { useEffect, useState } from "react";
import { FileText, RefreshCw, Search } from "lucide-react";
import { getPssErrorDetails, pssApi, type PssErrorDetails } from "@/lib/pss-api";
import { useEmployee } from "@/components/dashboard/employee-provider";
import { employeeFinanceScopeKey, validateEmployeeFinanceRegister } from "@/lib/employee-finance-register";
import { formatEmployeeBillingAmount as formatAmount, isEmployeeBillingPageOutOfRange, validateEmployeeBillingPage, type BillingPage } from "@/lib/employee-billing-page";

type BillingRecord = {
  id?: string;
  client_id?: string;
  invoice_number?: string;
  amount?: number | string | null;
  currency?: string;
  status?: string;
  due_date?: string | null;
  pieces?: number | null;
  chargeable_weight_kg?: number | null;
  client_gstin?: string | null;
  line_items?: Array<{ code: string; label: string; amount: number }>;
  created_at?: string;
  shipment_pss_reference?: string | null;
  tracking_number?: string | null;
  lr_number?: string | null;
  master_awb?: string | null;
};

export default function EmployeeBilling() {
  const { profile, can, getVisibleClients } = useEmployee();
  if (!can("admin.billing.view")) return null;
  return <EmployeeBillingRegister key={employeeFinanceScopeKey(profile.id, profile.assignedClientIds)} assignedClientIds={profile.assignedClientIds} clients={getVisibleClients()} />;
}

function EmployeeBillingRegister({ assignedClientIds, clients }: { assignedClientIds: readonly string[]; clients: ReturnType<ReturnType<typeof useEmployee>["getVisibleClients"]> }) {
  const [scope] = useState(assignedClientIds);
  const [rows, setRows] = useState<BillingRecord[]>([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [selectedClient, setSelectedClient] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [pagination, setPagination] = useState({ total: 0, has_more: false, next_offset: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<PssErrorDetails | null>(null);

  const start = () => { setLoading(true); setError(null); setRows([]); };
  const reload = () => { start(); setRefresh((value) => value + 1); };
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ limit: "50", offset: String(offset) });
    if (search) params.set("billing_search", search);
    if (selectedClient) params.set("billing_client", selectedClient);
    void pssApi<BillingPage<BillingRecord>>(`/v1/billing?${params}`, { cache: "no-store" })
      .then((payload) => {
        if (!active) return;
        const page = validateEmployeeFinanceRegister(validateEmployeeBillingPage(payload, offset, Boolean(search || selectedClient)), offset, 50, scope, selectedClient);
        setRows(page.data);
        setPagination(page.pagination);
      })
      .catch((caught) => {
        if (active) { setRows([]); setError(getPssErrorDetails(caught, "Billing records are temporarily unavailable.")); }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [offset, refresh, search, selectedClient, scope]);

  const moveTo = (next: number) => {
    if (next === offset || loading) return;
    start();
    setOffset(next);
  };

  const pageOutOfRange = isEmployeeBillingPageOutOfRange(offset, pagination.total, rows.length);

  return <div className="space-y-6">
    <header>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-primary"><FileText className="size-4" /> Finance</div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">Billing</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Review billing records for your assigned client workspaces.</p>
        </div>
        <button type="button" onClick={reload} disabled={loading} className="inline-flex h-10 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold disabled:opacity-50"><RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />{loading ? "Refreshing…" : "Refresh"}</button>
      </div>
    </header>

    <form className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-xs sm:flex-row" onSubmit={(event) => { event.preventDefault(); const next = query.trim(); if (next === search && offset === 0) return; start(); setSearch(next); setOffset(0); }}>
      <label className="relative flex-1"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><span className="sr-only">Search billing records</span><input maxLength={128} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search invoice, shipment, tracking…" className="h-10 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm outline-none focus:border-primary" /></label>
      <label className="sr-only" htmlFor="billing-client-filter">Filter billing by client</label>
      <select id="billing-client-filter" value={selectedClient} onChange={(event) => { if (event.target.value === selectedClient) return; start(); setSelectedClient(event.target.value); setOffset(0); }} className="h-10 rounded-lg border border-input bg-background px-3 text-sm"><option value="">All assigned clients</option>{clients.map((client) => <option key={client.id} value={client.id}>{assignedClientLabel(clients,client.id)}</option>)}</select>
      <button type="submit" className="h-10 rounded-lg border border-border px-4 text-xs font-semibold">Search</button>
    </form>

    {error ? <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive"><div><p>Billing records are unavailable; no empty totals are being shown as valid data. {error.message}</p>{error.requestId && <p className="mt-1">Request ID: {error.requestId}</p>}</div>{error.retryable && <button type="button" onClick={reload} className="rounded border border-destructive/30 px-2 py-1 font-semibold">Retry</button>}</div> : <section className="overflow-hidden rounded-xl border border-border/70 bg-card">
      <div className="flex items-center justify-between border-b border-border/70 p-4"><div><h2 className="text-sm font-semibold">Assigned billing records</h2><p className="mt-1 text-xs text-muted-foreground">{loading ? "Loading production records…" : rows.length ? `Showing ${offset + 1}–${offset + rows.length} of ${pagination.total} records` : `${pagination.total} records`}</p></div></div>
      {loading ? <p className="p-6 text-center text-xs text-muted-foreground">Loading production billing…</p> : rows.length ? <div className="divide-y divide-border/70">{rows.map((row) => <article key={row.id ?? `${row.invoice_number}-${row.created_at}`} className="grid gap-3 p-4 text-xs md:grid-cols-[1.4fr_1fr_auto] md:items-center"><div><p className="font-semibold">{row.invoice_number || "Invoice pending"}</p><p className="mt-1 text-muted-foreground">{row.shipment_pss_reference || "No shipment reference"}{[...new Set([row.tracking_number, row.lr_number, row.master_awb].filter(Boolean))].map((reference) => <span key={reference}> · {reference}</span>)}</p></div><div className="text-muted-foreground"><p>Status: <span className="font-semibold capitalize text-foreground">{row.status || "Unknown"}</span></p><p className="mt-1">Created: {formatDate(row.created_at)}</p></div><div className="text-left md:text-right"><p className="font-semibold">{formatAmount(row.amount, row.currency)}</p><p className="mt-1 text-muted-foreground">Due: {formatDate(row.due_date)}</p></div><BillingBreakdown record={row} /></article>)}</div> : pageOutOfRange ? <div className="space-y-3 p-6 text-center text-xs text-muted-foreground"><p>This billing page is no longer available. Matching records are still available on earlier pages.</p><button type="button" onClick={() => moveTo(0)} className="rounded border border-border px-3 py-2 font-semibold">Back to first page</button></div> : <p className="p-6 text-center text-xs text-muted-foreground">No assigned billing records match this search.</p>}
      {(offset > 0 || pagination.has_more) && <nav aria-label="Billing pages" className="flex justify-end gap-2 border-t border-border/70 p-3"><button type="button" disabled={loading || offset === 0} onClick={() => moveTo(Math.max(0, offset - 50))} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-50">Previous</button><button type="button" disabled={loading || !pagination.has_more} onClick={() => moveTo(pagination.next_offset)} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-50">Next</button></nav>}
    </section>}
  </div>;
}

export function BillingBreakdown({ record }: { record: BillingRecord }) {
  if (!record.line_items?.length) return null;
  return <details className="md:col-span-3">
    <summary className="cursor-pointer font-medium">Charge breakdown</summary>
    <p className="mt-2">{[record.pieces != null && `${record.pieces} boxes`, record.chargeable_weight_kg != null && `${record.chargeable_weight_kg} kg charged`, record.client_gstin && `Client GSTIN ${record.client_gstin}`].filter(Boolean).join(" · ")}</p>
    <dl className="mt-2 space-y-1">{record.line_items.map((item, index) => <div key={`${item.code}-${index}`} className="flex justify-between gap-4"><dt>{item.label}</dt><dd>{formatAmount(item.amount, record.currency)}</dd></div>)}</dl>
  </details>;
}

function formatDate(value?: string | null) { if (!value) return "Not provided"; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(); }
