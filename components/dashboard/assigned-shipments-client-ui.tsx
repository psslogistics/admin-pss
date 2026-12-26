"use client";
import { assignedClientLabel } from "@/lib/assigned-client-label";

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, PackageSearch, RefreshCw, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEmployee } from "@/components/dashboard/employee-provider";
import { getPssErrorDetails, pssApi } from "@/lib/pss-api";
import { formatDate } from "@/lib/date-format";
import { recordedShipmentWeight } from "@/lib/employee-workspace-state";
import { cn } from "@/lib/utils";
import { WorkspaceToast } from "@/components/ui/workspace-toast";
import { verifyEmployeeShipmentPage } from "@/lib/employee-shipment-page";

type Status = "All" | "Active" | "Booked" | "In Transit" | "Out for Delivery" | "Delivered" | "Delayed" | "Exception" | "Returned" | "Cancelled";
type Row = { id: string; client_id: string; pss_reference?: string; status?: string; origin?: string; destination?: string; edd?: string; created_at?: string; lr_number?: string; master_awb?: string; tracking_number?: string; provider_reference?: string; pickup_reference?: string; provider?: string; total_weight_kg?: number; weight_override_kg?: number; pieces?: number };
type SortKey = "reference" | "booked" | "origin" | "destination" | "pieces" | "weight" | "eta" | "status";
const sortColumns: ReadonlyArray<{ key: SortKey; label: string }> = [
  { key: "reference", label: "Courier reference" },
  { key: "booked", label: "Booking date" },
  { key: "origin", label: "Consignor" },
  { key: "destination", label: "Consignee" },
  { key: "pieces", label: "No. of box" },
  { key: "weight", label: "Recorded weight" },
  { key: "eta", label: "ETA" },
  { key: "status", label: "Status" },
];
const statuses: Status[] = ["All", "Active", "Booked", "In Transit", "Out for Delivery", "Delivered", "Delayed", "Exception", "Returned", "Cancelled"];
const normalizedStatus = (value: unknown): Exclude<Status, "All" | "Active"> => { const status = String(value ?? "booked").toLowerCase().replaceAll("_", " "); if (status === "picked up" || status === "in transit") return "In Transit"; if (status === "out for delivery") return "Out for Delivery"; if (status === "delivered") return "Delivered"; if (status === "delayed") return "Delayed"; if (status === "exception") return "Exception"; if (status === "returned" || status === "rto") return "Returned"; if (status === "cancelled" || status === "canceled") return "Cancelled"; return "Booked"; };
const reference = (row: Row) => row.lr_number || row.master_awb || row.pickup_reference || row.tracking_number || row.provider_reference || row.pss_reference || row.id;
const statusClass: Record<Exclude<Status, "All" | "Active">, string> = { Booked: "bg-blue-500/10 text-blue-700 dark:text-blue-300", "In Transit": "bg-sky-500/10 text-sky-700 dark:text-sky-300", "Out for Delivery": "bg-amber-500/10 text-amber-700 dark:text-amber-300", Delivered: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", Delayed: "bg-amber-500/10 text-amber-700 dark:text-amber-300", Exception: "bg-destructive/10 text-destructive", Returned: "bg-violet-500/10 text-violet-700 dark:text-violet-300", Cancelled: "bg-muted text-muted-foreground" };

export default function AssignedShipmentsClientUI() {
  const router = useRouter(); const { profile, getVisibleClients, can } = useEmployee(); const clients = getVisibleClients();
  const [rows, setRows] = useState<Row[]>([]); const [query, setQuery] = useState(""); const [search, setSearch] = useState(""); const [status, setStatus] = useState<Status>("All"); const [clientId, setClientId] = useState(""); const [sort, setSort] = useState<{ key: SortKey; direction: "asc" | "desc" }>({ key: "booked", direction: "desc" }); const [error, setError] = useState(""); const [offset, setOffset] = useState(0); const [page, setPage] = useState({ has_more: false, next_offset: 0, total: 0 }); const [revision, setRevision] = useState(0);
  const [loadedKey,setLoadedKey] = useState("");
  const requestKey = JSON.stringify([profile.id,profile.assignedClientIds,clientId,offset,search,sort,status,revision]);
  const pending = loadedKey !== requestKey || query.trim() !== search;
  const filterScope = JSON.stringify([profile.id,[...profile.assignedClientIds].sort()]);
  const [filterUndo,setFilterUndo] = useState<{scope:string;query:string;clientId:string;status:Status;sort:{key:SortKey;direction:"asc"|"desc"}}|null>(null);
  const hasFilters = Boolean(query.trim()||clientId||status!=="All"||sort.key!=="booked"||sort.direction!=="desc");
  const undoStillScoped = filterUndo?.scope===filterScope && !hasFilters;
  const resetFilters = () => { if (!hasFilters) return; setFilterUndo({scope:filterScope,query,clientId,status,sort});setQuery("");setSearch("");setClientId("");setStatus("All");setSort({key:"booked",direction:"desc"});setOffset(0); };
  const undoFilters = () => { if (!filterUndo || !undoStillScoped || (filterUndo.clientId && !profile.assignedClientIds.includes(filterUndo.clientId))) {setFilterUndo(null);return;} setQuery(filterUndo.query);setSearch(filterUndo.query.trim());setClientId(filterUndo.clientId);setStatus(filterUndo.status);setSort(filterUndo.sort);setOffset(0);setFilterUndo(null); };
  const load = () => setRevision(value => value + 1);
  useEffect(() => { if(query.trim()===search)return; const timer = window.setTimeout(() => { setOffset(0); setSearch(query.trim()); }, 300); return () => window.clearTimeout(timer); }, [query,search]);
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ view: "register", limit: "50", offset: String(offset), sort: sort.key, direction: sort.direction });
    if (clientId) params.set("client_id", clientId);
    if (search) params.set("search", search);
    if (status !== "All") params.set("status", status.toLowerCase().replaceAll(" ", "_"));

    void pssApi<{ data?: Row[], applied_register_filters?: boolean, pagination?: { has_more: boolean; next_offset: number; total: number } }>(`/v1/shipments?${params}`, { cache: "no-store", expectedUserId: profile.id }).then(result => {
      if (cancelled) return;
      const verified = verifyEmployeeShipmentPage(result, profile.assignedClientIds, offset, 50, clientId);
      if (result.applied_register_filters !== true) throw new Error("The shipment service returned an unconfirmed client scope or pagination.");
      setRows(verified.rows); setPage(verified.page); setError("");
    }).catch(caught => { if (!cancelled) setError(getPssErrorDetails(caught, "Shipment records are temporarily unavailable.").message); }).finally(() => { if (!cancelled) { setLoadedKey(requestKey); } });
    return () => { cancelled = true; };
  }, [clientId, offset, search, sort, status, revision, profile.id, profile.assignedClientIds, requestKey]);
  const visible = pending || error ? [] : rows;
  const toggleSort = (key: SortKey) => { setFilterUndo(null); setOffset(0); setSort(current => ({ key, direction: current.key === key && current.direction === "asc" ? "desc" : "asc" })); };
  const changeSort = (key: SortKey, direction: "asc" | "desc") => { setFilterUndo(null); setOffset(0); setSort({ key, direction }); };
  const column = (key: SortKey, label: string) => <th key={key} scope="col" aria-sort={sort.key === key ? sort.direction === "asc" ? "ascending" : "descending" : undefined} className="px-4 py-3 font-semibold"><button type="button" onClick={() => toggleSort(key)} className="inline-flex min-h-11 items-center gap-1 hover:text-foreground">{label}{sort.key === key ? (sort.direction === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />) : <span aria-hidden="true">↕</span>}</button></th>;
  return <div className="flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col gap-4"><header className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Shipment operations</p><h1 className="mt-1 text-2xl font-semibold tracking-tight">All shipments</h1><p className="mt-1 text-sm text-muted-foreground">Browse shipments for your assigned clients.</p></div><button type="button" onClick={() => void load()} disabled={pending} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-input px-3 text-xs font-semibold disabled:opacity-50"><RefreshCw className={cn("size-3.5", pending && "animate-spin")} />{pending ? "Refreshing…" : "Refresh"}</button></header><section className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:flex-row"><label className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><input aria-label="Search shipments" value={query} onChange={(event) => {setFilterUndo(null);setQuery(event.target.value);}} placeholder="Search shipments, references, customers, or cities…" className="h-10 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm outline-none focus:border-primary" /></label><select aria-label="Filter shipments by assigned client" value={clientId} onChange={(event) => { setFilterUndo(null);setOffset(0); setClientId(event.target.value); }} className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm sm:w-auto"><option value="">All assigned clients</option>{clients.map((client) => <option key={client.id} value={client.id}>{assignedClientLabel(clients,client.id)}</option>)}</select><button type="button" disabled={!hasFilters} onClick={resetFilters} className="min-h-11 rounded-lg border border-input px-3 text-sm font-semibold disabled:opacity-40">Reset filters</button></section>
    <section aria-label="Sort shipments" className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border border-border bg-card p-3 min-[1440px]:hidden sm:grid-cols-2">
      <label className="min-w-0"><span className="mb-1 block text-xs font-semibold">Sort by</span><select aria-label="Sort shipments by" value={sort.key} onChange={event => changeSort(event.target.value as SortKey, sort.direction)} className="min-h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm">{sortColumns.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
      <label className="min-w-0"><span className="mb-1 block text-xs font-semibold">Sort direction</span><select aria-label="Shipment sort direction" value={sort.direction} onChange={event => changeSort(sort.key, event.target.value as "asc" | "desc")} className="min-h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
    </section><nav aria-label="Shipment status" className="flex min-w-0 max-w-full flex-wrap gap-1 rounded-xl border border-border bg-card p-1 shadow-xs">{statuses.map((item) => <button type="button" key={item} aria-pressed={status === item} onClick={() => { setFilterUndo(null);setOffset(0); setStatus(item); }} className={cn("min-h-11 rounded-lg px-3 py-2 text-xs font-semibold transition", status === item ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>{item}</button>)}</nav>{error && !pending && <div role="alert" className="flex min-w-0 items-center justify-between rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"><span className="min-w-0 break-words">{error}</span><button type="button" onClick={() => void load()} className="min-h-11 shrink-0 rounded border border-destructive/30 px-2 font-semibold">Retry</button></div>}<section className="min-h-0 min-w-0 max-w-full overflow-hidden rounded-xl border border-border bg-card shadow-xs"><div role="status" className="border-b border-border/70 px-4 py-3 text-sm text-muted-foreground">{pending ? "Loading…" : error ? "Unavailable" : `Showing ${visible.length ? offset + 1 : 0}–${offset + visible.length} of ${page.total} matching records`}</div>{pending ? <div role="status" aria-label="Loading production shipments" className="min-h-64 space-y-3 p-4"><p className="text-sm text-muted-foreground">Loading production shipments…</p>{Array.from({length:4},(_,i)=><div key={i} aria-hidden="true" className="h-12 animate-pulse rounded border bg-muted/40" />)}</div> : error ? <p className="p-6 text-center text-xs text-muted-foreground">Unable to load shipment records.</p> : visible.length ? <>
      <ul aria-label="Assigned shipment cards" className="divide-y divide-border/70 min-[1440px]:hidden">
        {visible.map(row => {
          const value = normalizedStatus(row.status);
          const effectiveWeight = recordedShipmentWeight(row);
          const clientName = clients.find(client => client.id === row.client_id)?.name ?? "Assigned client";
          return <li key={row.id} className="min-w-0 space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">Courier reference</p>
                <p className="mt-1 break-all font-mono text-sm font-semibold">{reference(row)}</p>
              </div>
              <span className={cn("rounded-full px-2 py-1 text-xs font-semibold", statusClass[value])}>{value}</span>
            </div>
            <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-3 text-sm">
              <div className="col-span-2 min-w-0"><dt className="text-xs text-muted-foreground">Client</dt><dd className="mt-1 break-words font-medium">{clientName}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Consignor</dt><dd className="mt-1 break-words font-medium">{row.origin || "Not provided"}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Consignee</dt><dd className="mt-1 break-words font-medium">{row.destination || "Not provided"}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Booking date</dt><dd className="mt-1 break-words">{formatDate(row.created_at)}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">ETA</dt><dd className="mt-1 break-words">{formatDate(row.edd)}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Boxes</dt><dd className="mt-1">{row.pieces ?? "—"}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Recorded weight</dt><dd className="mt-1 break-words">{effectiveWeight === null ? "Not available" : `${effectiveWeight} kg`}</dd></div>
            </dl>
            {can("admin.tracking.view") && <button type="button" aria-label={`Track shipment ${reference(row)}`} onClick={() => router.push(`/dashboard/tracking?id=${encodeURIComponent(row.id)}`)} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-input px-3 text-sm font-semibold text-primary hover:bg-accent"><PackageSearch aria-hidden="true" className="size-4" />View tracking</button>}
          </li>;
        })}
      </ul>
      <div role="region" aria-label="Scrollable shipment table" tabIndex={0} className="hidden overflow-auto min-[1440px]:block"><table className="w-full min-w-[1120px] text-left text-sm"><thead className="sticky top-0 z-10 bg-muted/95 text-xs uppercase tracking-wider text-muted-foreground"><tr>{sortColumns.map(item => column(item.key, item.label))}<th scope="col" className="px-4 py-3 font-semibold">Client</th></tr></thead><tbody className="divide-y divide-border/70">{visible.map((row) => { const value = normalizedStatus(row.status); const effectiveWeight = recordedShipmentWeight(row); return <tr key={row.id} className="transition hover:bg-accent/30"><td className="px-4 py-3 font-mono font-semibold">{can("admin.tracking.view") ? <button type="button" onClick={() => router.push(`/dashboard/tracking?id=${encodeURIComponent(row.id)}`)} className="inline-flex min-h-11 items-center gap-1.5 hover:text-primary">{reference(row)}<PackageSearch className="size-3.5" /></button> : reference(row)}</td><td className="px-4 py-3 text-muted-foreground">{formatDate(row.created_at)}</td><td className="max-w-[180px] truncate px-4 py-3 font-medium" title={row.origin}>{row.origin || "Not provided"}</td><td className="max-w-[180px] truncate px-4 py-3 font-medium" title={row.destination}>{row.destination || "Not provided"}</td><td className="px-4 py-3">{row.pieces ?? "—"}</td><td className="px-4 py-3">{effectiveWeight === null ? "Not available" : `${effectiveWeight} kg`}</td><td className="px-4 py-3">{formatDate(row.edd)}</td><td className="px-4 py-3"><span className={cn("rounded-full px-2 py-1 text-xs font-semibold", statusClass[value])}>{value}</span></td><td className="max-w-[180px] truncate px-4 py-3 text-muted-foreground">{clients.find((client) => client.id === row.client_id)?.name ?? "Assigned client"}</td></tr>; })}</tbody></table></div></> : <div className="grid min-h-64 place-items-center p-8 text-center text-sm text-muted-foreground">No assigned shipments match this search.</div>}{!pending && !error && <div className="flex items-center justify-between border-t border-border p-3 text-xs"><button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))} className="min-h-11 rounded border px-3 py-2 text-sm disabled:opacity-40">Previous</button><span>Page {Math.floor(offset / 50) + 1}</span><button type="button" disabled={!page.has_more} onClick={() => setOffset(page.next_offset)} className="min-h-11 rounded border px-3 py-2 text-sm disabled:opacity-40">Next</button></div>}</section><WorkspaceToast feedback={undoStillScoped?{kind:"info",message:"Shipment filters reset. No records were changed."}:null} dismiss={()=>setFilterUndo(null)} undo={undoFilters} /></div>;
}
