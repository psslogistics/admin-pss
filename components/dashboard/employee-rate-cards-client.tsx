"use client";
import { assignedClientLabel } from "@/lib/assigned-client-label";
/* eslint-disable react-hooks/set-state-in-effect */
import { useEffect, useState } from "react";
import { Download, Upload } from "lucide-react";
import { useEmployee } from "@/components/dashboard/employee-provider";

type Card = { client_id: string; original_filename: string; byte_size: number; updated_at: string; client_accounts?: { legal_name?: string } | { legal_name?: string }[] };

export default function EmployeeRateCardsClient() {
  const { clients, can } = useEmployee();
  const canManage = can("admin.rate_cards.manage");
  const [cards, setCards] = useState<Card[]>([]);
  const [clientId, setClientId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const load = async () => {
    setLoading(true); setLoadError("");
    try {
      const response = await fetch("/api/rate-cards");
      const data = await response.json() as { rateCards?: Card[]; error?: string };
      if (response.ok) { setCards(data.rateCards ?? []); setNotice(""); }
      else { const message = data.error ?? "Unable to load rate cards."; setLoadError(message); setNotice(""); }
    } catch { setLoadError("Unable to reach the rate-card service."); setNotice(""); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  const upload = async () => {
    if (!clientId || !file) return;
    setSaving(true); setNotice("");
    const form = new FormData(); form.set("clientId", clientId); form.set("file", file);
    try {
      const response = await fetch("/api/rate-cards", { method: "POST", body: form });
      const data = await response.json() as { error?: string };
      if (!response.ok) { setNotice(data.error ?? "Unable to save rate card."); return; }
      setFile(null); setNotice("Rate card saved."); await load();
    } catch { setNotice("Unable to reach the rate-card service."); }
    finally { setSaving(false); }
  };
  const download = async (id: string) => {
    try {
      const response = await fetch("/api/rate-cards", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: id }) });
      const data = await response.json() as { url?: string; error?: string };
      if (data.url) window.open(data.url, "_blank", "noopener,noreferrer"); else setNotice(data.error ?? "Unable to prepare download.");
    } catch { setNotice("Unable to reach the rate-card service."); }
  };
  return <div className="space-y-5"><div><h1 className="text-2xl font-semibold">Rate cards</h1><p className="mt-1 text-sm text-muted-foreground">{canManage ? "Manage the current PDF or XLSX rate card for your assigned clients." : "Review rate cards available for your assigned clients."}</p></div>{canManage && <section className="rounded-xl border border-border bg-card p-4"><div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]"><select aria-label="Select assigned client" value={clientId} onChange={(event) => setClientId(event.target.value)} className="h-10 rounded-lg border border-input bg-background px-3 text-sm"><option value="">Select assigned client</option>{clients.map((client) => <option key={client.id} value={client.id}>{assignedClientLabel(clients,client.id)}</option>)}</select><input aria-label="Rate card file" type="file" accept="application/pdf,.xlsx" onChange={(event) => setFile(event.target.files?.[0] ?? null)} className="text-sm" /><button disabled={!clientId || !file || saving} onClick={() => void upload()} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50"><Upload className="size-4" />{saving ? "Uploading…" : "Save rate card"}</button></div>{notice && <p role="status" className="mt-3 text-xs text-muted-foreground">{notice}</p>}</section>}{!canManage && <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">Rate-card management is restricted to employees with the assigned-client management permission.</p>}<section className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card">{loading ? <p className="p-8 text-center text-sm text-muted-foreground">Loading production rate cards…</p> : loadError ? <div role="alert" className="flex flex-wrap items-center justify-center gap-3 p-8 text-center text-sm text-destructive"><span>Rate cards are unavailable; no empty state is being shown. {loadError}</span><button type="button" onClick={() => void load()} className="rounded-lg border border-destructive/30 px-3 py-2 text-xs font-semibold hover:bg-destructive/10">Retry rate cards</button></div> : cards.length ? cards.map((card) => { const client = Array.isArray(card.client_accounts) ? card.client_accounts[0] : card.client_accounts; return <div key={card.client_id} className="flex items-center gap-3 p-4"><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{client?.legal_name ?? card.client_id}</p><p className="mt-1 truncate text-xs text-muted-foreground">{card.original_filename} · {(card.byte_size / 1024 / 1024).toFixed(2)} MB</p></div><button type="button" onClick={() => void download(card.client_id)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted"><Download className="size-3.5" />Download</button></div>; }) : <p className="p-8 text-center text-sm text-muted-foreground">No rate cards uploaded for your assigned clients.</p>}</section></div>;
}
