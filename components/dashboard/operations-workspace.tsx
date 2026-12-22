"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Check, ClipboardList, FileBarChart, PackagePlus, Search, Truck, X } from "lucide-react";
import { useEmployee } from "@/components/dashboard/employee-provider";
import type { DemoShipment, PermissionKey } from "@/lib/employee-data";
import ShipmentBookingForm, { type ShipmentBooking } from "@/components/dashboard/shipment-booking-form";
import { getPssErrorDetails, pssApi, type PssErrorDetails } from "@/lib/pss-api";
import ProviderHealth from "@/components/dashboard/provider-health";
import EmployeePickupForm from "@/components/dashboard/employee-pickup-form";
import { buildEmployeeBookingPayload, EmployeeBookingValidationError } from "@/lib/employee-booking-payload";

type Mode = "booking" | "tracking" | "pickup" | "reports";
type ProductionShipment = DemoShipment & { pickupReference?: string; lrNumber?: string; masterAwb?: string; boxAwbs?: string[]; providerBookingId?: string; providerPickupId?: string; providerSyncStatus?: string };
const config: Record<Mode, { title: string; eyebrow: string; description: string; permission: PermissionKey; icon: typeof Truck }> = {
  booking: { title: "Booking desk", eyebrow: "Operations", description: "Create a shipment on credit for a selected assigned client. No wallet balance is required for authorized staff booking.", permission: "admin.booking.view", icon: PackagePlus },
  tracking: { title: "Tracking desk", eyebrow: "Operations", description: "Review milestones and record the next operational tracking action.", permission: "admin.tracking.view", icon: Truck },
  pickup: { title: "Pickup desk", eyebrow: "Operations", description: "Schedule and monitor pickup commitments for assigned clients.", permission: "admin.pickup.view", icon: ClipboardList },
  reports: { title: "Reports desk", eyebrow: "Insights", description: "Review production operational summaries available to this employee.", permission: "admin.reports.view", icon: FileBarChart },
};

export default function OperationsWorkspace({ mode }: { mode: Mode }) {
  const { profile, getVisibleClients, addActivity, can } = useEmployee();
  const copy = config[mode];
  const Icon = copy.icon;
  const [query, setQuery] = useState("");
  const [selectedClient, setSelectedClient] = useState(getVisibleClients()[0]?.id ?? "");
  const [notice, setNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState<"success" | "error">("success");
  const [bookingClientId, setBookingClientId] = useState<string | null>(null);
  const [productionShipments, setProductionShipments] = useState<ProductionShipment[]>([]);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [pickupClientId, setPickupClientId] = useState<string | null>(null);
  const clients = getVisibleClients();
  // Synchronize the assigned-client view with the authenticated production API.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (mode === "reports") return; let cancelled = false; setLoading(true); setLoadError(""); void pssApi<{ data?: Array<{ id: string; client_id: string; status?: string; origin?: string; destination?: string; edd?: string; pickup_reference?: string; lr_number?: string; master_awb?: string; box_awbs_json?: string; provider_booking_id?: string; provider_pickup_id?: string; provider_sync_status?: string }> }>("/v1/shipments").then((payload) => { if (!cancelled) { setProductionShipments((payload.data ?? []).map((shipment) => ({ id: shipment.id, clientId: shipment.client_id, route: `${shipment.origin || "Origin"} → ${shipment.destination || "Destination"}`, status: shipment.status || "booked", eta: shipment.edd || "Not provided", pickupReference: shipment.pickup_reference || undefined, lrNumber: shipment.lr_number || undefined, masterAwb: shipment.master_awb || undefined, boxAwbs: parseBoxAwbs(shipment.box_awbs_json), providerBookingId: shipment.provider_booking_id || undefined, providerPickupId: shipment.provider_pickup_id || undefined, providerSyncStatus: shipment.provider_sync_status || undefined }))); setNotice(""); } }).catch((error) => { if (!cancelled) { const message = getPssErrorDetails(error, "Shipment data is temporarily unavailable. Existing records are unchanged.").message; setLoadError(productionShipments.length ? `Showing last successful shipment records. ${message}` : message); setNoticeTone("error"); setNotice(message); } }).finally(() => { if (!cancelled) setLoading(false); }); return () => { cancelled = true; }; }, [mode, reloadKey, productionShipments.length]);
  const visibleShipments = productionShipments.filter((shipment) => profile.assignedClientIds.includes(shipment.clientId) && `${shipment.id} ${shipment.route} ${shipment.status}`.toLowerCase().includes(query.toLowerCase()));
  const handleBookingSubmit = async (booking: ShipmentBooking) => {
    try {
      if(!bookingClientId || !profile.assignedClientIds.includes(bookingClientId) || !clients.some(client=>client.id===bookingClientId)) throw new EmployeeBookingValidationError("Select an assigned client before booking.");
      const body=JSON.stringify(await buildEmployeeBookingPayload(bookingClientId,booking));
      if(new TextEncoder().encode(body).length>32*1024*1024) throw new EmployeeBookingValidationError("The combined documents are too large for this shipment request. Reduce the file sizes and retry.");
      const payload=await pssApi<{data:{id:string;client_id:string;status?:string;billing_settlement_mode?:string}}>("/v1/shipments",{method:"POST",headers:{"Idempotency-Key":booking.attemptId},body});
      const shipment=payload.data;
      if(!shipment?.id || shipment.client_id!==bookingClientId) throw new Error("The booking response could not be verified. Check existing shipments before retrying.");
      setProductionShipments(current=>[{id:shipment.id,clientId:shipment.client_id,route:`${booking.origin} → ${booking.destination}`,status:shipment.status||"pending",eta:"Not provided"},...current.filter(row=>row.id!==shipment.id)]);
      addActivity("Shipment booking",`${booking.clientName} · ${booking.invoiceReference} · ${booking.consignor} → ${booking.consignee} · ${booking.pieces} boxes · production API`,"green");
      setBookingClientId(null); setNoticeTone("success"); setNotice(`Shipment ${shipment.id} was saved${shipment.billing_settlement_mode === "credit" ? " on credit (wallet not debited)" : " — check its settlement mode in Billing"}. Check its provider status before dispatch.`);
    } catch(error) {
      const details=getPssErrorDetails(error,"Shipment booking could not be completed. Check existing shipments before retrying if the result is uncertain.");
      setNoticeTone("error"); setNotice(`Shipment booking failed: ${details.message}${details.requestId?` · Request ID: ${details.requestId}`:""}`);
      throw error;
    }
  };
  const handleShipmentAction = async (shipment: { id: string; clientId: string }) => { const actionKey = `${mode}:${shipment.id}`; if (busyActionId === actionKey) return; setBusyActionId(actionKey); try { if (mode === "tracking") { const result = await pssApi<{ data?: Array<{ status?: string; location?: string; description?: string; event_time?: string }>; provider_status?: string }>(`/v1/shipments/${encodeURIComponent(shipment.id)}/tracking`); const events = result.data ?? []; const latest = events.at(-1); setNoticeTone("success"); setNotice(`Live tracking loaded for ${shipment.id}: ${result.provider_status ?? "provider status unavailable"}${latest?.status ? ` · ${latest.status}` : ""}.`); } else if (mode === "pickup") { setNoticeTone("success"); setNotice(`Open the full Pickup desk to schedule ${shipment.id}. Select the courier account, pickup address, contact, date, and provider-backed time slot before submitting.`); } } catch (error) { const details = getPssErrorDetails(error, "The operational action could not be completed."); setNoticeTone("error"); setNotice(`${mode === "tracking" ? "Tracking" : "Pickup"} action failed: ${details.message}${details.requestId ? ` · Request ID: ${details.requestId}` : ""}`); } finally { setBusyActionId(null); } };
  return <div className="space-y-6"><header><div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"><div><div className="flex items-center gap-2 text-xs font-medium text-primary"><Icon className="size-4" /> {copy.eyebrow}</div><h1 className="mt-2 text-2xl font-semibold tracking-tight">{copy.title}</h1><p className="mt-2 max-w-2xl text-sm text-muted-foreground">{copy.description}</p></div>{mode === "booking" && can("admin.booking.create") && <button disabled={!selectedClient || !clients.some(client=>client.id===selectedClient)} onClick={() => setBookingClientId(selectedClient)} className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm disabled:cursor-not-allowed disabled:opacity-40"><PackagePlus className="size-3.5" /> New shipment booking</button>}{mode === "pickup" && can("admin.pickup.create") && <button disabled={!clients.length} onClick={() => setPickupClientId(selectedClient || clients[0]?.id || null)} className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm disabled:cursor-not-allowed disabled:opacity-40"><ClipboardList className="size-3.5" /> Schedule pickup</button>}</div></header>{notice && <div role={noticeTone === "error" ? "alert" : "status"} className={noticeTone === "error" ? "flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" : "flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"}>{noticeTone === "error" ? <X className="size-4" /> : <Check className="size-4" />}{notice}<button className="ml-auto" aria-label="Dismiss notice" onClick={() => setNotice("")}><X className="size-3.5" /></button></div>}<div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-xs sm:flex-row">{mode !== "reports" && <label className="relative flex-1"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search assigned records..." className="h-10 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm outline-none focus:border-primary" /></label>}<select aria-label="Filter by assigned client" value={selectedClient} onChange={(event) => setSelectedClient(event.target.value)} className="h-10 rounded-lg border border-input bg-background px-3 text-sm"><option value="">All assigned clients</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></div>{mode === "reports" ? <><ProviderHealth clientId={selectedClient} /><ReportCards key={selectedClient} clientId={selectedClient} /></> : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{loading && <p className="text-xs text-muted-foreground md:col-span-2 xl:col-span-3">Loading production shipments…</p>}{loadError && !loading && <div role="alert" className="md:col-span-2 xl:col-span-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">Shipment records are unavailable; existing records were not cleared. <button type="button" onClick={() => setReloadKey((value) => value + 1)} className="ml-2 rounded border border-destructive/30 px-2 py-1 font-semibold hover:bg-destructive/10">Retry shipment load</button></div>}{visibleShipments.filter((shipment) => !selectedClient || shipment.clientId === selectedClient).map((shipment) => <article key={shipment.id} className="rounded-xl border border-border/70 bg-card p-4 shadow-xs"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-semibold">{shipment.id}</p><p className="mt-1 text-xs text-muted-foreground">{shipment.route}</p></div><span className="rounded-full bg-muted px-2 py-1 text-[10px] font-semibold">{shipment.status}</span></div><div className="mt-3 grid gap-1 rounded-lg bg-muted/30 p-2 font-mono text-[10px] text-muted-foreground">{shipment.pickupReference && <p><span className="mr-2 font-sans font-semibold uppercase tracking-wide">PUR</span>{shipment.pickupReference}</p>}{shipment.lrNumber && <p><span className="mr-2 font-sans font-semibold uppercase tracking-wide">LR/LRN</span>{shipment.lrNumber}</p>}{shipment.masterAwb && <p><span className="mr-2 font-sans font-semibold uppercase tracking-wide">Master AWB</span>{shipment.masterAwb}</p>}{shipment.boxAwbs?.length ? <p><span className="mr-2 font-sans font-semibold uppercase tracking-wide">Box AWB</span>{shipment.boxAwbs.join(", ")}</p> : null}{shipment.providerBookingId && <p><span className="mr-2 font-sans font-semibold uppercase tracking-wide">Provider booking</span>{shipment.providerBookingId}</p>}{shipment.providerPickupId && <p><span className="mr-2 font-sans font-semibold uppercase tracking-wide">Provider pickup</span>{shipment.providerPickupId}</p>}{shipment.providerSyncStatus && shipment.providerSyncStatus !== "confirmed" && <p className="font-sans text-amber-700 dark:text-amber-300">Provider sync: {shipment.providerSyncStatus}</p>}{!shipment.pickupReference && !shipment.lrNumber && !shipment.masterAwb && !shipment.boxAwbs?.length && <p className="font-sans">Provider references pending</p>}</div><p className="mt-3 text-xs text-muted-foreground">ETA: <strong className="text-foreground">{shipment.eta}</strong></p>{(mode !== "booking" || can("admin.booking.create")) && (mode !== "pickup" || can("admin.pickup.create")) && <button disabled={busyActionId === mode + ":" + shipment.id} onClick={() => mode === "booking" ? setBookingClientId(shipment.clientId) : void handleShipmentAction(shipment)} className="mt-4 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-primary text-xs font-semibold text-primary-foreground">{mode === "booking" ? "Book shipment" : mode === "tracking" ? "Load live tracking" : "Schedule pickup"}<ArrowRight className="size-3.5" /></button>}</article>)}{!visibleShipments.length && !loading && !loadError && <EmptyState />}</div>}{bookingClientId && <ShipmentBookingForm key={bookingClientId} clientId={bookingClientId} clientName={clients.find((client) => client.id === bookingClientId)?.name ?? "Assigned client"} onCancel={() => setBookingClientId(null)} onSubmit={handleBookingSubmit} />}{pickupClientId && <EmployeePickupForm clientId={pickupClientId} clientName={clients.find((client) => client.id === pickupClientId)?.name ?? "Assigned client"} onCancel={() => setPickupClientId(null)} onSaved={() => { setPickupClientId(null); setReloadKey((value) => value + 1); setNoticeTone("success"); setNotice("Pickup request submitted to the courier."); }} />}</div>;
}

function SchedulePreview({ clientId }: { clientId: string }) {
  const [open, setOpen] = useState(false); const [frequency, setFrequency] = useState("weekly"); const [time, setTime] = useState("09:00"); const [timezone, setTimezone] = useState("Asia/Kolkata"); const [recipientEmail, setRecipientEmail] = useState(""); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(""); const lock = useRef(false);
  const run = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (lock.current) return; lock.current = true; setBusy(true); setNotice("");
    try { const response = await fetch("/api/reports/schedule/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ report: "shipments", frequency, time, timezone, delivery: "email", recipientEmail, clientId: clientId || undefined }) });
      const result = await response.json() as { ok?: boolean; dryRun?: boolean; scheduleCreated?: boolean; externalDeliveryStarted?: boolean; message?: string; error?: { user_safe_message?: string } };
      if (!response.ok || !result.ok || !result.dryRun || result.scheduleCreated !== false || result.externalDeliveryStarted !== false) throw new Error(result.error?.user_safe_message || "Unable to validate the schedule preview.");
      setNotice(result.message || "Schedule validated. No job or delivery created.");
    } catch (caught) { setNotice(caught instanceof Error ? caught.message : "Schedule preview unavailable."); }
    finally { lock.current = false; setBusy(false); }
  };
  return <div className="relative"><button type="button" className="rounded-lg border border-border px-3 py-2 text-xs font-semibold" onClick={() => setOpen(value => !value)} aria-expanded={open}>Preview schedule</button>{open && <div className="absolute right-0 top-full z-20 mt-2 w-72 max-w-[80vw] rounded-xl border border-border bg-popover p-4 shadow-lg"><p className="mb-3 text-xs text-muted-foreground">Nothing will be scheduled or sent. Automated email delivery is not connected; this validates a proposed email schedule only.</p><form onSubmit={run} className="space-y-3"><fieldset disabled={busy} className="space-y-2"><label className="block text-xs">Frequency<select className="mt-1 w-full rounded-md border border-input bg-background p-2" value={frequency} onChange={event => { setFrequency(event.target.value); setNotice(""); }}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label><label className="block text-xs">Time<input type="time" required className="mt-1 w-full rounded-md border border-input bg-background p-2" value={time} onChange={event => { setTime(event.target.value); setNotice(""); }}/></label><label className="block text-xs">Timezone<input required maxLength={64} className="mt-1 w-full rounded-md border border-input bg-background p-2" value={timezone} onChange={event => { setTimezone(event.target.value); setNotice(""); }}/></label><label className="block text-xs">Recipient email<input type="email" required maxLength={254} autoComplete="email" value={recipientEmail} onChange={event => { setRecipientEmail(event.target.value); setNotice(""); }} className="mt-1 w-full rounded-md border border-input bg-background p-2" /></label><button className="w-full rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground">{busy ? "Validating…" : "Validate schedule"}</button></fieldset>{notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}</form></div>}</div>;
}
function ReportCards({ clientId }: { clientId: string }){
  const { can } = useEmployee();
  const [rows, setRows] = useState<Array<{ status?: string; shipments?: number; delayed?: number }>>([]);
  const [error, setError] = useState<PssErrorDetails | null>(null);
  const [exportError, setExportError] = useState<PssErrorDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [reload, setReload] = useState(0);
  const active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const endpoint = (exportCsv: boolean) => {
    const params = new URLSearchParams(exportCsv ? { format: "csv" } : { summary_only: "1" });
    if (clientId) params.set("client_id", clientId);
    return `/v1/reports/shipments?${params}`;
  };
  const requireScope = (value: string | null | undefined) => {
    if (value !== (clientId || null)) throw new Error("The server did not confirm the selected client scope. Refresh after the report service is updated.");
  };
  const load = () => setReload((value) => value + 1);
  // The parent keys this component by clientId so a switch never displays
  // the previous tenant's totals, even while the next request is pending.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setRows([]);
    setError(null);
    setExportError(null);
    const params = new URLSearchParams({ summary_only: "1" });
    if (clientId) params.set("client_id", clientId);
    void pssApi<{ data: Array<{ status?: string; shipments?: number; delayed?: number }>; applied_client_id?: string | null }>(`/v1/reports/shipments?${params}`)
      .then((result) => {
        if (cancelled) return;
        if (result.applied_client_id !== (clientId || null)) throw new Error("The server did not confirm the selected client scope. Refresh after the report service is updated.");
        setRows(result.data ?? []);
      })
      .catch((caught) => { if (!cancelled) setError(getPssErrorDetails(caught, "Shipment report is temporarily unavailable.")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [clientId, reload]);
  const total = rows.reduce((sum, row) => sum + Number(row.shipments ?? 0), 0);
  const delayed = rows.reduce((sum, row) => sum + Number(row.delayed ?? 0), 0);
  const exportReport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const result = await pssApi<{ csv?: string; filename?: string; applied_client_id?: string | null }>(endpoint(true));
      if (!active.current) return;
      requireScope(result.applied_client_id);
      if (typeof result.csv !== "string") throw new Error("The server did not return a CSV report.");
      const blob = new Blob([result.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = result.filename ?? "shipment-report.csv"; anchor.click(); URL.revokeObjectURL(url);
    } catch (caught) { if (active.current) setExportError(getPssErrorDetails(caught, "The report export is temporarily unavailable.")); }
    finally { if (active.current) setExporting(false); }
  };
  return <div className="space-y-4 md:col-span-2 xl:col-span-3">
    <div className="grid gap-3 sm:grid-cols-3">
      <Metric label="Shipments" value={loading || error ? "—" : String(total)} detail={loading ? "Loading production report…" : "Production records"} icon={ClipboardList} />
      <Metric label="Delayed" value={loading || error ? "—" : String(delayed)} detail={loading ? "Loading production report…" : "EDD variance"} icon={Truck} tone="warning" />
      <Metric label="Statuses" value={loading || error ? "—" : String(rows.length)} detail={loading ? "Loading production report…" : "Grouped results"} icon={FileBarChart} />
    </div>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-card">
      <div className="flex items-center justify-between border-b border-border/70 p-4">
        <div><h2 className="text-sm font-semibold">Shipment report</h2><p className="mt-1 text-xs text-muted-foreground">Grouped from the production Worker report endpoint.</p></div>
        <div className="flex flex-wrap items-center justify-end gap-2"><button type="button" onClick={load} disabled={loading} className="rounded-lg border border-border px-3 py-2 text-xs font-semibold disabled:opacity-50">{loading ? "Refreshing…" : "Refresh"}</button>{can("admin.reports.export") && <button type="button" onClick={() => void exportReport()} disabled={exporting || loading || Boolean(error)} className="rounded-lg border border-border px-3 py-2 text-xs font-semibold disabled:opacity-50">{exporting ? "Exporting…" : "Export CSV"}</button>}{can("admin.reports.schedule") && <SchedulePreview clientId={clientId} />}</div>
      </div>
      {exportError && <p role="alert" className="p-4 text-xs text-destructive">Export failed. {exportError.message}</p>}
      {error ? <div role="alert" className="flex flex-wrap items-start justify-between gap-3 p-4 text-xs text-destructive">
        <div><p>Shipment report is unavailable; no empty totals are being shown as valid data. {error.message}</p><details className="mt-2"><summary className="cursor-pointer font-semibold">Technical details</summary><p className="mt-1 break-words">{error.technicalMessage}{error.providerCode ? ` · Provider code: ${error.providerCode}` : ""}{error.requestId ? ` · Request ID: ${error.requestId}` : ""}</p></details></div>
        {error.retryable && <button type="button" onClick={load} className="rounded border border-destructive/30 px-2 py-1 font-semibold hover:bg-destructive/10">Retry report</button>}
      </div> : rows.length ? <div className="divide-y divide-border/70">{rows.map((row) => <div key={row.status} className="flex items-center justify-between px-4 py-3 text-xs"><span className="font-semibold capitalize">{row.status || "Unknown"}</span><span className="text-muted-foreground">{row.shipments ?? 0} shipments · {row.delayed ?? 0} delayed</span></div>)}</div> : <p className="p-6 text-center text-xs text-muted-foreground">{loading ? "Loading production report…" : "No production report records."}</p>}
    </section>
  </div>;
}
function Metric({ label, value, detail, icon: Icon, tone = "normal" }: { label: string; value: string; detail: string; icon: typeof Truck; tone?: "normal" | "warning" }) { return <article className="rounded-xl border border-border/70 bg-card p-4 shadow-xs"><div className="flex items-center gap-2"><Icon className={tone === "warning" ? "size-4 text-amber-600" : "size-4 text-primary"} /><span className="text-xs font-semibold">{label}</span></div><p className="mt-3 text-2xl font-semibold">{value}</p><p className="mt-1 text-[11px] text-muted-foreground">{detail}</p></article>; }
function EmptyState() { return <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground md:col-span-2 xl:col-span-3">No assigned records match this search.</div>; }
function parseBoxAwbs(value: string | undefined): string[] { if (!value) return []; try { const parsed = JSON.parse(value) as unknown; return Array.isArray(parsed) ? parsed.map((item) => typeof item === "string" ? item.trim() : typeof item === "object" && item !== null && "awb" in item ? String((item as { awb?: unknown }).awb ?? "").trim() : "").filter(Boolean) : []; } catch { return []; } }
