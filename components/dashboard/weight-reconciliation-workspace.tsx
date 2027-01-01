"use client";

import { useEffect, useState } from "react";
import { getPssErrorDetails, pssApi } from "@/lib/pss-api";
import { employeeFinanceScopeKey } from "@/lib/employee-finance-register";
import { assignedClientLabel } from "@/lib/assigned-client-label";
import { useEmployee } from "@/components/dashboard/employee-provider";

type Row = {
  id: string; shipment_id: string; client_id: string; shipment_pss_reference?: string;
  lr_number?: string; master_awb?: string; tracking_number?: string;
  declared_weight_kg?: number; declared_volumetric_weight_kg?: number;
  initial_billable_weight_kg?: number; billable_weight_kg?: number;
  measured_weight_kg?: number; courier_billed_weight_kg?: number;
  provider_recovery_amount?: number; retained_recovery_amount?: number; client_credit_amount?: number;
  status?: string; ticket_deadline_at?: string; provider_dispute_status?: string;
  ticket_status?: string; ticket_reason?: string;
};
type Result = { reconciliation_id: string; shipment_id: string; status: string; invoice_adjustment_amount?: number; invoice_review_required?: boolean };
type Mode = "provider-update" | "resolve";
const busyRegisters = new WeakSet<Set<string>>();
const kg = (n?: number) => n == null ? "—" : n + " kg";
const rupees = (n?: number) => n == null ? "—" : "₹" + Number(n).toFixed(2);
const shipmentReference = (r: Row) => r.shipment_pss_reference || r.lr_number || r.tracking_number || r.master_awb || r.shipment_id;
function deadline(value?: string) {
  if (!value) return "Not set";
  const date = new Date(value.replace(" ", "T") + (/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? "" : "Z"));
  return Number.isFinite(date.getTime()) ? date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST" : "Not set";
}

export default function WeightReconciliationPage() {
  const { profile, can, getVisibleClients } = useEmployee();
  if (!can("admin.weight.view")) return null;
  const manage = can("admin.weight.manage"), resolve = can("admin.weight.resolve");
  return <Register key={employeeFinanceScopeKey(profile.id, profile.assignedClientIds) + manage + ":" + resolve}
    ids={profile.assignedClientIds} clients={getVisibleClients()} manage={manage} resolve={resolve} />;
}

function Register({ ids, clients, manage, resolve }: {
  ids: readonly string[]; clients: readonly { id: string; name: string }[]; manage: boolean; resolve: boolean;
}) {
  const [scope] = useState(() => new Set(ids));
  const [rows, setRows] = useState<Row[]>([]);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const refresh = () => { setRows([]); setLoading(true); setError(""); setRevision(v => v + 1); };
  useEffect(() => {
    let active = true;
    void pssApi<{ data: Row[] }>("/v1/weight-reconciliation", {cache:"no-store"}).then(result => {
      if (!active) return;
      const seen = new Set<string>();
      if (!Array.isArray(result?.data)) throw new Error("Incomplete response");
      for (const r of result.data) {
        if (!r?.id || !r.shipment_id || seen.has(r.id) || !scope.has(r.client_id)) throw new Error("Unexpected row");
        seen.add(r.id);
      }
      setRows(result.data);
    }).catch(() => { if (active) setError("Could not verify the assigned weight records. Refresh before taking action."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision, scope]);

  async function submit(row: Row, mode: Mode, data: FormData) {
    if (busyRegisters.has(scope) || loading || !scope.has(row.client_id) || row.status === "resolved" ||
        (mode === "resolve" ? !resolve : !manage)) return;
    const input = (name: string) => String(data.get(name) ?? "").trim();
    const measured = Number(input("measured")), billed = Number(input("billed"));
    const reason = input("reason");
    const credit = Number(input("credit")), recovery = Number(input("recovery"));
    if (!reason || !Number.isFinite(measured) || measured <= 0) return setNotice("Enter a positive measurement and a reason.");
    if (mode === "provider-update" && input("billed") && (!Number.isFinite(billed) || billed <= 0))
      return setNotice("Courier billed weight must be positive.");
    if (mode === "resolve") {
      if (!["credit", "recovery"].every(k => !input(k) || (/^\d+(?:\.\d{1,2})?$/.test(input(k)) && Number.isSafeInteger(Math.round(Number(input(k)) * 100)))))
        return setNotice("Enter non-negative amounts in rupees with up to two decimal places.");
      if (row.ticket_status !== "open" && (credit || !recovery)) return setNotice("Without an open ticket, record only a positive courier recovery.");
    }
    const payload = mode === "resolve"
      ? { measured_weight_kg: measured, reason, client_credit_amount: credit, provider_recovery_amount: recovery }
      : { measured_weight_kg: measured, reason, ...(billed ? { courier_billed_weight_kg: billed } : {}),
          raise_provider_dispute: (billed || row.courier_billed_weight_kg || 0) > measured };
    busyRegisters.add(scope);
    setBusy(true); setNotice("");
    try {
      const { data: result } = await pssApi<{data: Result}>("/v1/weight-reconciliation/" + encodeURIComponent(row.id) + "/" + mode,
        { method:"POST", body:JSON.stringify(payload) });
      if (result?.reconciliation_id !== row.id || result.shipment_id !== row.shipment_id) throw new Error("Unable to confirm this shipment. Refresh before retrying.");
      const msg = mode === "resolve" ? (result.status === "resolved" ? "Ticket resolved." : "Courier recovery recorded. No client credit issued.")
        : result.invoice_review_required ? "Measurement saved. Finance must review the invoice."
        : Number(result.invoice_adjustment_amount) > 0 ? "Invoice increased by " + rupees(result.invoice_adjustment_amount) + "."
        : "Measurement saved. No automatic refund issued.";
      setNotice(shipmentReference(row) + ": " + msg);
      refresh();
    } catch (e) {
      refresh();
      setNotice(shipmentReference(row) + ": " + getPssErrorDetails(e, "Update not confirmed. Refresh and check the record before retrying.").message);
    } finally { busyRegisters.delete(scope); setBusy(false); }
  }

  const label = (r: Row) => assignedClientLabel(clients, r.client_id, "Client " + r.client_id.slice(0,8));
  const matching = rows.filter(r => [shipmentReference(r),r.shipment_id,r.lr_number,r.master_awb,r.tracking_number,label(r),r.ticket_status,r.status].some(x => x?.toLowerCase().includes(query.trim().toLowerCase())));
  const field = "block w-full rounded border border-input bg-background px-2 py-2 mt-1";
  const button = "rounded-lg border border-input px-3 py-2 font-semibold disabled:opacity-50";
  return <div className="space-y-4 text-sm">
    <header className="flex items-start justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Weight reconciliation</h1>
      <p className="mt-1 text-muted-foreground">Compare the booked weight with the courier’s measurement and review client disputes.</p></div>
      <button disabled={busy || loading} className={button} onClick={refresh}>Refresh</button>
    </header>
    <input className={field} aria-label="Search weight records" placeholder="Search shipment, LR, AWB, client or status" value={query} disabled={busy} onChange={e => setQuery(e.target.value)} />
    {notice && <p role="status" className="rounded-lg border p-3 font-medium">{notice}</p>}
    {error ? <p role="alert">{error}</p> : loading ? <p>Loading weight records…</p> : !matching.length ? <p>{rows.length ? "No matching records." : "No assigned weight records."}</p> :
    matching.map(row => {
      const ticket = row.ticket_status === "open";
      const closed = row.status === "resolved" || Boolean(row.ticket_status && !ticket);
      const recovered = row.provider_dispute_status === "recovered" || Number(row.provider_recovery_amount) > 0;
      return <article key={row.id} className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-semibold break-words">{shipmentReference(row)} · {label(row)}</h2>
        <p className="break-words text-xs text-muted-foreground">{[...new Set([row.lr_number,row.tracking_number,row.master_awb].filter(Boolean))].join(" · ")} · {row.status || "Pending"} · Ticket: {row.ticket_status || "None"}</p>
        <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
          {Object.entries({"Entered":row.declared_weight_kg,"Volumetric":row.declared_volumetric_weight_kg,"Booked":row.initial_billable_weight_kg,"Measured":row.measured_weight_kg,"Courier billed":row.courier_billed_weight_kg,"Current billable":row.billable_weight_kg}).map(([name,n]) =>
            <div key={name}><dt className="text-muted-foreground">{name}</dt><dd className="font-semibold">{kg(n)}</dd></div>)}
        </dl>
        <p className="text-xs">Dispute deadline: {deadline(row.ticket_deadline_at)} · Courier dispute: {row.provider_dispute_status || "Not reported"}</p>
        {row.ticket_reason && <p className="break-words text-xs">Client reason: {row.ticket_reason}</p>}
        {resolve && <p className="text-xs">Recovery: {rupees(row.provider_recovery_amount)} · Retained: {rupees(row.retained_recovery_amount)} · Client credit: {rupees(row.client_credit_amount)}</p>}
        {!closed && (["provider-update","resolve"] as const).map(mode => {
          const settling = mode === "resolve";
          if (settling ? !resolve || (!ticket && recovered) : !manage || recovered) return null;
          const action = settling ? (ticket ? "Resolve client ticket" : "Record courier recovery") : "Save courier weight";
          return <details key={mode} className="rounded-lg border p-3 text-xs">
            <summary className="cursor-pointer font-semibold">{action}</summary>
            <form onSubmit={e => { e.preventDefault(); void submit(row,mode,new FormData(e.currentTarget)); }}>
              <fieldset disabled={busy} className="mt-3 grid gap-3 sm:grid-cols-2">
                <label>Measured kg<input className={field} name="measured" type="number" step="any" min="0.001" required defaultValue={row.measured_weight_kg ?? ""}/></label>
                {!settling && <label>Courier billed kg (blank keeps existing)<input name="billed" type="number" min="0.001" step="any" className={field}/></label>}
                {settling && ticket && <label>Client credit ₹<input name="credit" type="number" step="0.01" min="0" className={field} defaultValue="0"/></label>}
                {settling && !recovered && <label>Courier recovery ₹<input name="recovery" type="number" step="0.01" min={ticket ? 0 : 0.01} required={!ticket} className={field}/></label>}
                <label>{settling ? "Resolution reason" : "Weight update reason"}<input name="reason" className={field} required maxLength={1000}/></label>
                <label className="sm:col-span-2"><input type="checkbox" required /> {settling ? (ticket ? "I checked the credit amount. This closes the client ticket." : "I checked this recovery. No client credit will be issued.") : "I checked the weights. This may increase the invoice or require Finance review."}</label>
                <button className={button} type="submit">{busy ? "Saving…" : action}</button>
              </fieldset>
            </form>
          </details>;
        })}
      </article>;
    })}
  </div>;
}
