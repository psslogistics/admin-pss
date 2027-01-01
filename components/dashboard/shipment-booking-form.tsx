"use client";
import { useModalKeyboard } from "@/hooks/use-modal-keyboard";


import { useEffect, useRef, useState } from "react";
import { Check, FileText, Ruler, Trash2, Upload, X } from "lucide-react";

import { getPssErrorDetails, pssApi } from "@/lib/pss-api";
import { availablePickupWarehouses, type EmployeePickupWarehouse, bookingDocumentType, buildEmployeeQuotePayload, validateEmployeeBooking, validPieceCount, MAX_BOOKING_PIECES, type Dimension, type DimensionMode, type PartyAddress, type EmployeeBookingInput, type EmployeeBookingQuote, type ShipmentBooking } from "@/lib/employee-booking-payload";
export type { ShipmentBooking } from "@/lib/employee-booking-payload";
type Account = { id: string; provider: string; account_name: string; eligible_for_booking?: boolean };
type Props = { clientId: string; clientName: string; onCancel: () => void; onSubmit: (booking: ShipmentBooking) => void | Promise<void> };
const field = "min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none transition focus:border-primary focus:ring-4 focus:ring-primary/10";
const emptyDimension = (): Dimension => ({ length: "", width: "", height: "" });
const allowedTypes = ["application/pdf", "image/jpeg", "image/png"];
const allowedExtensions = [".pdf", ".jpg", ".jpeg", ".png"];

export default function ShipmentBookingForm(props: Props) {
  return <ShipmentBookingFields key={props.clientId} {...props} />;
}
function ShipmentBookingFields({ clientId, clientName, onCancel, onSubmit }: Props) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [providerAccountId, setProviderAccountId] = useState("");
  const [invoiceReference, setInvoiceReference] = useState("");
  const [riskType, setRiskType] = useState<"owner" | "carrier">("owner");
  const [paymentMode, setPaymentMode] = useState<"prepaid" | "cod" | "to_pay">("prepaid");
  const [appointmentDelivery, setAppointmentDelivery] = useState(false);
  const [csdArmyMall, setCsdArmyMall] = useState(false);
  const [ewayNumber, setEwayNumber] = useState("");
  const [ewayDocument, setEwayDocument] = useState<File | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const locked = useRef(false);
  const [dimensionPage, setDimensionPage] = useState(0);
  const pageSize = 50;

  const [description, setDescription] = useState("");
  const [consignor, setConsignor] = useState("");
  const [consignee, setConsignee] = useState("");
  const [consignorAddress, setConsignorAddress] = useState<PartyAddress>({ address: "", city: "", state: "", pincode: "", phone: "" });
  const [consigneeAddress, setConsigneeAddress] = useState<PartyAddress>({ address: "", city: "", state: "", pincode: "", phone: "" });
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [weight, setWeight] = useState("");
  const [pieces, setPieces] = useState("1");
  const [value, setValue] = useState("");
  const [invoices, setInvoices] = useState<File[]>([]);
  const [dimensionMode, setDimensionMode] = useState<DimensionMode>("same");
  const [dimensions, setDimensions] = useState<Dimension[]>([emptyDimension()]);
  const [error, setError] = useState("");
  const [savedWarehouses, setSavedWarehouses] = useState<{clientId:string;pin:string;rows:EmployeePickupWarehouse[];unavailable?:boolean} | null>(null);
  const [warehouseId, setWarehouseId] = useState("");
  const latestClient = useRef(clientId); latestClient.current = clientId;
  const [review, setReview] = useState<ShipmentBooking | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewPanel = useRef<HTMLElement>(null);
  const reviewStep = useRef(false);
  const editingFields = useRef<HTMLFieldSetElement>(null);
  const reviewing = Boolean(review);
  useEffect(() => {
    if (reviewing) {
      reviewPanel.current?.focus();
    } else if (reviewStep.current) {
      editingFields.current?.querySelector<HTMLElement>("input:not([type=file])")?.focus();
    }
    reviewStep.current = reviewing;
  }, [reviewing]);

  useEffect(() => {
    let cancelled = false;
    void pssApi<{ data?: Account[] }>(`/v1/provider-account-policies?client_id=${encodeURIComponent(clientId)}`).then(result => {
      if (cancelled) return;
      const ready=(result.data??[]).filter(a=>a.provider==="delhivery"&&a.eligible_for_booking===true);
      setAccounts(ready); setProviderAccountId(ready.length===1?ready[0].id:"");
    }).catch(reason=>{ if(!cancelled) setError(getPssErrorDetails(reason,"Courier accounts could not be loaded.").message); })
      .finally(()=>{if(!cancelled)setAccountsLoading(false);});
    return ()=>{cancelled=true;};
  }, [clientId]);
  const pickupPin = consignorAddress.pincode.trim();
  useEffect(() => {
    let cancelled = false;
    if (!/^\d{6}$/.test(pickupPin)) return;
    const load = async () => {
      try {
        let offset=0; const rows: EmployeePickupWarehouse[]=[];
        for(let i=0;i<10;i++){
          const result=await pssApi<{data:EmployeePickupWarehouse[];pagination:{next_offset:number;has_more:boolean}}>(`/v1/warehouses?client_id=${encodeURIComponent(clientId)}&search=${encodeURIComponent(pickupPin)}&limit=200&offset=${offset}`);
          if(cancelled)return;
          if (!Array.isArray(result.data) || result.data.some(row=>row.client_id!==clientId) || !result.pagination) throw Error("Warehouse scope could not be verified.");
          rows.push(...result.data);
          if (!result.pagination.has_more) { setSavedWarehouses({clientId,pin:pickupPin,rows}); return; }
          if (!Number.isInteger(result.pagination.next_offset) || result.pagination.next_offset<=offset) throw Error("Invalid warehouse pagination");
          offset=result.pagination.next_offset;
        }
        throw Error("Too many pickup locations to list.");
      } catch { if(!cancelled)setSavedWarehouses({clientId,pin:pickupPin,rows:[],unavailable:true}); }
    };
    void load();
    return ()=>{cancelled=true;};
  },[clientId,pickupPin]);
  const scopedWarehouses = savedWarehouses?.clientId===clientId && savedWarehouses.pin===pickupPin ? savedWarehouses : null;
  const pickupWarehouses = availablePickupWarehouses(scopedWarehouses?.rows??[],clientId,providerAccountId,pickupPin);
  const selectedWarehouse=pickupWarehouses.find(w=>w.id===warehouseId);
  const chooseWarehouse=(id:string)=>{
    setWarehouseId(id);setReview(null);
    const warehouse=pickupWarehouses.find(w=>w.id===id);
    if(!warehouse)return;
    setConsignorAddress({address:warehouse.address,city:warehouse.city,state:warehouse.state,pincode:warehouse.pincode,phone:warehouse.contact});
    setConsignor(warehouse.contact_name);setOrigin(warehouse.city);
  };
  const editConsignorAddress=(next:PartyAddress)=>{setWarehouseId("");setConsignorAddress(next);setReview(null);};
  useEffect(() => {
    if(dimensionMode==="same") return;
    const count=validPieceCount(pieces); if(!count)return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDimensions((current) => Array.from({ length: count }, (_, index) => current[index] ?? emptyDimension()));
  }, [pieces, dimensionMode]);

  const updateDimension = (index: number, key: keyof Dimension, nextValue: string) => {
    setDimensions((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: nextValue } : item));
  };

  const addInvoices = (files: FileList | null) => {
    if (!files) return;
    const nextFiles = Array.from(files);
    const invalid = nextFiles.find((file) => !file.size || file.name.length > 200 || (!allowedTypes.includes(file.type) && !allowedExtensions.some((extension) => file.name.toLowerCase().endsWith(extension))) || file.size > 10 * 1024 * 1024);
    if (invalid) {
      setError(`${invalid.name} must be a PDF, JPG, or PNG up to 10 MB.`);
      return;
    }
    if (invoices.length + nextFiles.length > 20) { setError("Upload up to 20 invoice files."); return; }
    if ([...invoices,...nextFiles].reduce((n,f)=>n+f.size,0)>20*1024*1024) { setError("Invoice files cannot exceed 20 MB total."); return; }
    setInvoices((current) => [...current, ...nextFiles]);
    setError("");
    if (fileInput.current) fileInput.current.value = "";
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked.current || review) return;
    const count = validPieceCount(pieces);
    if(warehouseId && !selectedWarehouse){setError("Saved pickup location changed. Select it again.");return;}
    const input: EmployeeBookingInput = { warehouseId:selectedWarehouse?.id, clientName, providerAccountId, invoiceReference, consignor: consignor.trim(), consignorAddress, consignee: consignee.trim(), consigneeAddress, origin: origin.trim(), destination: destination.trim(), description: description.trim(), weight, pieces, value, invoices, dimensionMode, dimensions: dimensions.slice(0,dimensionMode==="same"?1:count), riskType, paymentMode, appointmentDelivery, csdArmyMall, ewayNumber, ewayDocument };
    const invalid=validateEmployeeBooking(input);
    if (invalid) { setError(invalid); return; }
    locked.current=true; setPreparing(true); setError("");
    try {
      const result=await pssApi<{data: EmployeeBookingQuote}>("/v1/pricing/quotes", {method:"POST",body:JSON.stringify(buildEmployeeQuotePayload(clientId,input))});
      const quote=result.data;
      if(!quote?.quote_id || quote.client_id!==clientId || quote.provider_account_id!==providerAccountId || !Number.isFinite(quote.total) || quote.total<=0 || !Number.isFinite(quote.chargeableWeightKg) || quote.chargeableWeightKg<=0) throw new Error("A matching courier quote was not returned.");
      if(latestClient.current!==clientId)return;
      setReview({...input,quote,attemptId:crypto.randomUUID()});
    } catch (reason) { setError(getPssErrorDetails(reason,"The shipment quote could not be reviewed.").message); }
    finally { locked.current=false; setPreparing(false); }
  };
  const confirm = async () => {
    if (!review || review.quote.client_id!==clientId || locked.current || uncertain) return;
    locked.current=true; setSubmitting(true);
    try { setError(""); await onSubmit(review); } catch(reason) {
      const details=getPssErrorDetails(reason,"Booking failed.");
      const remoteStatus=typeof reason==="object"&&reason!==null&&"status" in reason?Number(reason.status):0;
      // A lost response can hide a successful carrier booking. Avoid an immediate
      // retry or a new idempotency key; the employee must check shipments first.
      const ambiguous=remoteStatus===408||remoteStatus>=500||((details.category==="network"||details.category==="server")&&remoteStatus===0)||/BOOKING_IN_PROGRESS|BILLING_DEFERRED|PROVIDER_TIMEOUT/.test(details.providerCode??"");
      if(ambiguous) setUncertain(true);
      setError(ambiguous?`${details.message} The booking outcome is uncertain. Close this form and check existing shipments before starting a new booking.`:details.message);
    } finally { locked.current=false; setSubmitting(false); }
  };
  const dismiss = () => { if(!locked.current) onCancel(); }; const dialog = useModalKeyboard<HTMLElement>(true,dismiss);
  const lastPage=Math.max(0,Math.ceil(dimensions.length/pageSize)-1);
  const page=Math.min(dimensionPage,lastPage);

  const dimensionFields = (dimension: Dimension, index: number) => <div key={index} className="grid grid-cols-3 gap-2"><label className="sr-only" htmlFor={`length-${index}`}>Box {index + 1} length in centimetres</label><input id={`length-${index}`} required type="number" min="0.1" step="0.1" placeholder="Length" value={dimension.length} onChange={(event) => updateDimension(index, "length", event.target.value)} className={field} /><label className="sr-only" htmlFor={`width-${index}`}>Box {index + 1} width in centimetres</label><input id={`width-${index}`} required type="number" min="0.1" step="0.1" placeholder="Width" value={dimension.width} onChange={(event) => updateDimension(index, "width", event.target.value)} className={field} /><label className="sr-only" htmlFor={`height-${index}`}>Box {index + 1} height in centimetres</label><input id={`height-${index}`} required type="number" min="0.1" step="0.1" placeholder="Height" value={dimension.height} onChange={(event) => updateDimension(index, "height", event.target.value)} className={field} /></div>;

  const addressFields = (label: string, value: PartyAddress, setValue: (next: PartyAddress) => void) => <section className="rounded-xl border border-border/70 p-4"><h3 className="text-sm font-semibold">{label} address</h3><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="sm:col-span-2"><span className="mb-1.5 block text-xs font-semibold">Complete address</span><textarea required value={value.address} onChange={(event) => setValue({ ...value, address: event.target.value })} placeholder="Building, street, locality" className={`${field} h-20 py-2`} /></label><label><span className="mb-1.5 block text-xs font-semibold">City</span><input required value={value.city} onChange={(event) => setValue({ ...value, city: event.target.value })} className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">State</span><input required value={value.state} onChange={(event) => setValue({ ...value, state: event.target.value })} className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">Pincode</span><input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={value.pincode} onChange={(event) => setValue({ ...value, pincode: event.target.value.replace(/\D/g, "").slice(0, 6) })} placeholder="110001" className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">Phone</span><input required inputMode="tel" value={value.phone} onChange={(event) => setValue({ ...value, phone: event.target.value })} placeholder="10-digit phone" className={field} /></label></div></section>;

  return <div className="fixed inset-0 z-50 grid place-items-center bg-background/70 p-4 backdrop-blur-sm" role="presentation" onClick={dismiss}><section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="shipment-booking-title" className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl" onClick={(event) => event.stopPropagation()}><div className="flex shrink-0 items-start justify-between gap-4 border-b border-border/70 p-5"><div><p className="text-xs font-semibold uppercase tracking-wider text-primary">Staff booking</p><h2 id="shipment-booking-title" className="mt-1 text-lg font-semibold">Book shipment</h2><p className="mt-1 text-xs text-muted-foreground">{clientName} · invoices and box dimensions are kept with this shipment.</p></div><button type="button" aria-label="Close shipment booking" disabled={preparing||submitting} onClick={dismiss} className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button></div><form onSubmit={submit} className="min-h-0 overflow-y-auto p-5"><fieldset ref={editingFields} disabled={Boolean(review)||preparing||submitting} className="min-w-0"><div className="grid gap-4 sm:grid-cols-2"><label><span className="mb-1.5 block text-xs font-semibold">Consignor name</span><input required value={consignor} onChange={(event) => {setWarehouseId("");setConsignor(event.target.value)}} placeholder="Sender name" className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">Consignee name</span><input required value={consignee} onChange={(event) => setConsignee(event.target.value)} placeholder="Receiver name" className={field} /></label></div><div className="mt-4 grid gap-4 lg:grid-cols-2">{addressFields("Consignor", consignorAddress, editConsignorAddress)}{addressFields("Consignee", consigneeAddress, setConsigneeAddress)}</div>{/^\d{6}$/.test(pickupPin) && <label className="mt-4 block"><span className="mb-1.5 block text-xs font-semibold">Saved pickup location (optional)</span><select className={field} value={warehouseId} onChange={e=>chooseWarehouse(e.target.value)}><option value="">Use entered pickup address</option>{pickupWarehouses.map(w=><option key={w.id} value={w.id}>{w.name} · {w.address}</option>)}</select><span className="text-xs text-muted-foreground">{scopedWarehouses?.unavailable?"Saved locations could not be loaded; regular address booking is available.":!scopedWarehouses?"Looking up saved locations…":"Select a verified warehouse for this PIN and courier. Pricing follows the configured tariff."}</span></label> }<div className="mt-4 grid gap-4 sm:grid-cols-2"><label><span className="mb-1.5 block text-xs font-semibold">Origin</span><input required value={origin} onChange={(event) => setOrigin(event.target.value)} placeholder="Pickup city" className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">Destination</span><input required value={destination} onChange={(event) => setDestination(event.target.value)} placeholder="Delivery city" className={field} /></label><label className="sm:col-span-2"><span className="mb-1.5 block text-xs font-semibold">What are you shipping?</span><input required maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Shipment description" className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">Total weight</span><div className="relative"><input required type="number" min="0.1" max="100000" step="0.1" value={weight} onChange={(event) => setWeight(event.target.value)} placeholder="Weight" className={`${field} pr-12`} /><span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">kg</span></div></label><label><span className="mb-1.5 block text-xs font-semibold">Number of boxes</span><input required type="number" min="1" max={MAX_BOOKING_PIECES} step="1" value={pieces} onChange={(event) => {setPieces(event.target.value);setDimensionPage(0);}} className={field} /></label><label><span className="mb-1.5 block text-xs font-semibold">Shipment value</span><div className="relative"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">₹</span><input required type="number" min="0.1" step="0.01" value={value} onChange={(event) => setValue(event.target.value)} placeholder="Declared value" className={`${field} pl-7`} /></div></label></div>

<section className="mt-4 rounded-xl border border-border/70 p-4 grid gap-3 sm:grid-cols-2"><label><span className="block text-xs font-semibold mb-1">Courier account</span><select required value={providerAccountId} onChange={e=>{setWarehouseId("");setProviderAccountId(e.target.value);}} disabled={accountsLoading} className={field}><option value="">{accountsLoading?"Loading courier accounts…":"Select booking-ready courier"}</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.account_name}</option>)}</select></label><label><span className="block text-xs font-semibold mb-1">Invoice reference</span><input required maxLength={80} value={invoiceReference} onChange={e=>setInvoiceReference(e.target.value)} className={field}/></label>
<label><span className="block text-xs font-semibold mb-1">Risk</span><select value={riskType} onChange={e=>setRiskType(e.target.value as typeof riskType)} className={field}><option value="owner">Owner risk</option><option value="carrier">Courier risk</option></select></label><label><span className="block text-xs font-semibold mb-1">Payment mode</span><select value={paymentMode} onChange={e=>setPaymentMode(e.target.value as typeof paymentMode)} className={field}><option value="prepaid">Prepaid</option><option value="cod">COD (invoice value)</option><option value="to_pay">To Pay</option></select></label><label><input type="checkbox" checked={appointmentDelivery} onChange={e=>setAppointmentDelivery(e.target.checked)}/> Appointment delivery</label><label><input type="checkbox" checked={csdArmyMall} onChange={e=>setCsdArmyMall(e.target.checked)}/> CSD / Army / Mall delivery</label>{!accountsLoading&&!accounts.length&&<p role="alert" className="text-destructive text-xs">No booking-ready Delhivery account is assigned to this client.</p>}</section>
<section className="mt-5 rounded-xl border border-border/70 p-4"><div className="flex items-start gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><FileText className="size-4" /></span><div><h3 className="text-sm font-semibold">Shipment invoices</h3><p className="mt-1 text-xs text-muted-foreground">Upload one or more invoices for this shipment. PDF, JPG, or PNG · max 10 MB each, 20 MB total.</p></div></div><input ref={fileInput} type="file" multiple accept=".pdf,.jpg,.jpeg,.png" className="hidden" onChange={(event) => addInvoices(event.target.files)} /><button type="button" onClick={() => fileInput.current?.click()} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-lg border border-dashed border-primary/40 bg-primary/5 px-3 text-sm font-semibold text-primary hover:border-primary"><Upload className="size-3.5" /> Add invoice files</button>{invoices.length > 0 && <div className="mt-3 space-y-2">{invoices.map((invoice, index) => <div key={`${invoice.name}-${index}`} className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs"><FileText className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{invoice.name}</span><button type="button" aria-label={`Remove ${invoice.name}`} onClick={() => setInvoices((current) => current.filter((_, itemIndex) => itemIndex !== index))} className="grid size-11 shrink-0 place-items-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"><Trash2 className="size-3.5" /></button></div>)}</div>}</section>

{Number(value)>=50000&&<section className="mt-4 rounded-xl border border-border/70 p-4 space-y-3"><h3 className="text-sm font-semibold">E-Way Bill required</h3><label><span className="block text-xs mb-1">12-digit number</span><input required inputMode="numeric" pattern="[0-9]{12}" maxLength={12} value={ewayNumber} onChange={e=>setEwayNumber(e.target.value)} className={field}/></label><label><span className="block text-xs mb-1">E-Way Bill file (PDF, JPG or PNG, max 10 MB)</span><input required type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>{const file=e.target.files?.[0]??null;setEwayDocument(file&&bookingDocumentType(file)?file:null);}}/></label></section>}
<section className="mt-4 rounded-xl border border-border/70 p-4"><div className="flex items-start gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sky-500/10 text-sky-600"><Ruler className="size-4" /></span><div><h3 className="text-sm font-semibold">Shipment dimensions</h3><p className="mt-1 text-xs text-muted-foreground">Enter box dimensions in centimetres. Box count: {pieces || "0"}.</p></div></div><div className="mt-4 grid grid-cols-2 gap-2 rounded-lg bg-muted/60 p-1"><button type="button" aria-pressed={dimensionMode === "same"} onClick={() => setDimensionMode("same")} className={`min-h-11 rounded-md px-3 py-2 text-sm font-semibold transition ${dimensionMode === "same" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>Same for all boxes</button><button type="button" aria-pressed={dimensionMode === "individual"} onClick={() => setDimensionMode("individual")} className={`min-h-11 rounded-md px-3 py-2 text-sm font-semibold transition ${dimensionMode === "individual" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>Individual per box</button></div><div className="mt-4 space-y-2"><div className="grid grid-cols-3 gap-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><span>Length (cm)</span><span>Width (cm)</span><span>Height (cm)</span></div>{dimensionMode === "same" ? dimensionFields(dimensions[0] ?? emptyDimension(), 0) : dimensions.slice(page*pageSize,(page+1)*pageSize).map((dimension, offset) => { const index=page*pageSize+offset; return <div key={index} className="flex items-center gap-2"><span className="w-14 shrink-0 text-xs font-semibold text-muted-foreground">Box {index + 1}</span><div className="min-w-0 flex-1">{dimensionFields(dimension, index)}</div></div>; })}</div>{dimensionMode==="individual"&&lastPage>0&&<div className="mt-3 flex gap-3 items-center text-xs"><button type="button" disabled={page===0} onClick={()=>setDimensionPage(page-1)}>Previous boxes</button><span>Boxes {page*pageSize+1}–{Math.min((page+1)*pageSize,dimensions.length)} of {dimensions.length}</span><button type="button" disabled={page===lastPage} onClick={()=>setDimensionPage(page+1)}>Next boxes</button></div>}</section></fieldset>

{error && <div role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive"><X className="mt-0.5 size-3.5 shrink-0" />{error}</div>}{review && <section ref={reviewPanel} tabIndex={-1} aria-labelledby="booking-review-title" className="mt-4 scroll-mt-3 rounded-xl border border-primary/20 bg-primary/[0.04] p-4 focus-visible:outline-2 focus-visible:outline-primary"><div className="flex items-center gap-2"><Check className="size-4 text-primary" /><h3 id="booking-review-title" className="text-base font-semibold">Review booking</h3></div><p className="mt-2 text-xs text-muted-foreground">Staff credit booking: the shipment fare remains payable through its invoice. No client wallet top-up is required. COD/prepaid remains the delivery payment choice, not the staff settlement method.</p><div className="mt-3 grid gap-3 text-xs sm:grid-cols-2"><div><p className="text-muted-foreground">Client · ₹{review.quote.total.toFixed(2)} · {review.quote.chargeableWeightKg} kg billed</p><p className="mt-1 font-semibold">{review.clientName}</p></div><div><p className="text-muted-foreground">Shipment</p><p className="mt-1 font-semibold">{review.description} · {review.pieces} box{Number(review.pieces) === 1 ? "" : "es"} · {review.weight} kg · ₹{review.value}</p></div><div className="sm:col-span-2"><p className="text-muted-foreground">Invoices ({review.invoices.length})</p><p className="mt-1 break-words font-semibold">{review.invoices.map((invoice) => invoice.name).join(" · ")}</p></div><div className="sm:col-span-2"><p className="text-muted-foreground">Dimensions</p><p className="mt-1 font-semibold">{review.dimensionMode === "same" ? `${review.dimensions[0].length} × ${review.dimensions[0].width} × ${review.dimensions[0].height} cm each` : review.dimensions.length>10?`${review.dimensions.length} individual boxes (all dimensions included)`:review.dimensions.map((item, index) => `Box ${index + 1}: ${item.length} × ${item.width} × ${item.height} cm`).join(" · ")}</p></div></div></section>}<div className="mt-5 flex flex-col gap-2 border-t border-border/70 pt-4 sm:flex-row sm:justify-end"><button type="button" disabled={preparing||submitting} onClick={review&&!uncertain ? () => setReview(null) : dismiss} className="min-h-11 rounded-lg border border-input px-4 text-sm font-semibold hover:bg-accent">{uncertain?"Close and check shipments":review ? "Back to edit" : "Cancel"}</button>{review ? <button type="button" disabled={submitting||uncertain} onClick={()=>void confirm()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90"><Check className="size-3.5" /> {submitting?"Booking…":"Confirm credit booking"}</button> : <button type="submit" disabled={preparing||accountsLoading||!accounts.length} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90"><Check className="size-3.5" /> {preparing?"Getting quote…":"Review booking"}</button>}</div></form></section></div>;
}
