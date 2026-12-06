"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, RefreshCw, Search } from "lucide-react";
import { getPssErrorDetails, pssApi, type PssErrorDetails } from "@/lib/pss-api";
import { useEmployee } from "@/components/dashboard/employee-provider";

type BillingRecord = {
  id?: string;
  client_id?: string;
  invoice_number?: string;
  amount?: number | string;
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
};

export default function EmployeeBilling() {
  const { getVisibleClients } = useEmployee();
  const clients = getVisibleClients();
  const [rows, setRows] = useState<BillingRecord[]>([]);
  const [query, setQuery] = useState("");
  const [selectedClient, setSelectedClient] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<PssErrorDetails | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    void pssApi<{ data?: BillingRecord[] }>("/v1/billing?limit=200")
      .then((payload) => setRows(payload.data ?? []))
      .catch((caught) => setError(getPssErrorDetails(caught, "Billing records are temporarily unavailable.")))
      .finally(() => setLoading(false));
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  const visibleRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (selectedClient && row.client_id !== selectedClient) return false;
      if (!needle) return true;
      return [row.invoice_number, row.shipment_pss_reference, row.tracking_number, row.lr_number, row.status]
        .filter(Boolean).join(" ").toLowerCase().includes(needle);
    });
  }, [query, rows, selectedClient]);

  return <div className="space-y-6">
    <header>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-primary"><FileText className="size-4" /> Finance</div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">Billing</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Review billing records for your assigned client workspaces.</p>
        </div>
        <button type="button" onClick={load} disabled={loading} className="inline-flex h-10 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold disabled:opacity-50"><RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />{loading ? "Refreshing…" : "Refresh"}</button>
      </div>
    </header>

    <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-xs sm:flex-row">
      <label className="relative flex-1"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><span className="sr-only">Search billing records</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search invoice, shipment, tracking…" className="h-10 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm outline-none focus:border-primary" /></label>
      <label className="sr-only" htmlFor="billing-client-filter">Filter billing by client</label>
      <select id="billing-client-filter" value={selectedClient} onChange={(event) => setSelectedClient(event.target.value)} className="h-10 rounded-lg border border-input bg-background px-3 text-sm"><option value="">All assigned clients</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select>
    </div>

    {error ? <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive"><div><p>Billing records are unavailable; no empty totals are being shown as valid data. {error.message}</p>{error.requestId && <p className="mt-1">Request ID: {error.requestId}</p>}</div>{error.retryable && <button type="button" onClick={load} className="rounded border border-destructive/30 px-2 py-1 font-semibold">Retry</button>}</div> : <section className="overflow-hidden rounded-xl border border-border/70 bg-card">
      <div className="flex items-center justify-between border-b border-border/70 p-4"><div><h2 className="text-sm font-semibold">Assigned billing records</h2><p className="mt-1 text-xs text-muted-foreground">{loading ? "Loading production records…" : `${visibleRows.length} record${visibleRows.length === 1 ? "" : "s"}`}</p></div></div>
      {loading ? <p className="p-6 text-center text-xs text-muted-foreground">Loading production billing…</p> : visibleRows.length ? <div className="divide-y divide-border/70">{visibleRows.map((row) => <article key={row.id ?? `${row.invoice_number}-${row.created_at}`} className="grid gap-3 p-4 text-xs md:grid-cols-[1.4fr_1fr_auto] md:items-center"><div><p className="font-semibold">{row.invoice_number || "Invoice pending"}</p><p className="mt-1 text-muted-foreground">{row.shipment_pss_reference || "No shipment reference"}{row.tracking_number ? ` · ${row.tracking_number}` : ""}</p></div><div className="text-muted-foreground"><p>Status: <span className="font-semibold capitalize text-foreground">{row.status || "Unknown"}</span></p><p className="mt-1">Created: {formatDate(row.created_at)}</p></div><div className="text-left md:text-right"><p className="font-semibold">{formatAmount(row.amount, row.currency)}</p><p className="mt-1 text-muted-foreground">Due: {formatDate(row.due_date)}</p></div><BillingBreakdown record={row} /></article>)}</div> : <p className="p-6 text-center text-xs text-muted-foreground">No assigned billing records match this search.</p>}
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
function formatAmount(value?: number | string, currency?: string) { const amount = Number(value); if (!Number.isFinite(amount)) return "Amount pending"; return `${currency || "INR"} ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
