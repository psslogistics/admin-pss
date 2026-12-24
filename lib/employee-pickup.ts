export type PickupAccount = { id: string; provider: string; account_name?: string; enabled?: boolean; status?: string; eligible_for_pickup?: boolean };
export type PickupWarehouse = { id: string; client_id: string; name?: string; label?: string; address?: string; city?: string; state?: string; pincode?: string; contact_name?: string; contact?: string; phone?: string; provider?: string | null; provider_account_id?: string | null; provider_status?: string | null };
export type PickupCandidate = { id: string; client_id?: string; provider?: string; provider_account_id?: string; awb?: string | null; pss_reference?: string; order_id?: string; total_weight_kg?: number; pieces?: number; origin?: string; origin_address?: Record<string,unknown> };
export type PickupSlot = {date: string; slots: string[]};
export type PickupFormState = { providerAccountId: string; warehouseId: string; contactName: string; contactPhone: string; contactEmail: string; date: string; window: string; notes: string; shipmentIds: string[] };
export function pickupAccounts(rows: PickupAccount[]) { return rows.filter(row => row.id && row.provider === "delhivery" && row.enabled === true && row.status !== "inactive" && row.status !== "disabled" && row.eligible_for_pickup === true); }
export function pickupWarehouses(rows: PickupWarehouse[], clientId: string, accountId: string) { return rows.filter(row => row.client_id === clientId && row.id && (!row.provider || row.provider === "delhivery") && (!row.provider_account_id || row.provider_account_id === accountId)); }
export function pickupCandidates(rows: PickupCandidate[],clientId:string,accountId:string) { return rows.filter(row => Boolean(row.id && String(row.awb ?? "").trim()) && (!row.client_id || row.client_id === clientId) && (!row.provider || row.provider === "delhivery") && (!row.provider_account_id || row.provider_account_id === accountId)); }
export function normalizePickupPhone(value: string) { const digits=value.trim().replace(/[\s()+-]/g, ""); return /^(?:91)?\d{10}$/.test(digits) ? digits.slice(-10) : ""; }
export function pickupQuery(clientId:string,accountId:string,warehouse:PickupWarehouse) { return new URLSearchParams({client_id:clientId,provider:"delhivery",provider_account_id:accountId,warehouse_id:warehouse.id,pincode:warehouse.pincode ?? "",pickup_line:warehouse.address ?? "",city:warehouse.city ?? "",state:warehouse.state ?? ""}); }
export function buildEmployeePickupPayload(clientId:string, form:PickupFormState, accounts:PickupAccount[], warehouses:PickupWarehouse[], candidates:PickupCandidate[], slots:PickupSlot[]) {
  const account=pickupAccounts(accounts).find(row=>row.id===form.providerAccountId); if(!account)throw Error("Choose an active courier assigned to this client.");
  const warehouse=pickupWarehouses(warehouses,clientId,account.id).find(row=>row.id===form.warehouseId); if(!warehouse||!warehouse.address?.trim()||!warehouse.city?.trim()||!warehouse.state?.trim()||!/^\d{6}$/.test(warehouse.pincode??""))throw Error("Choose a saved pickup warehouse with a valid address and PIN code.");
  const selected=Array.from(new Set(form.shipmentIds));if(!selected.length||selected.length>100||selected.some(id=>!pickupCandidates(candidates,clientId,account.id).some(row=>row.id===id)))throw Error("Select 1–100 eligible manifested shipments for this pickup location.");
  if (!slots.some(row=>row.date===form.date&&row.slots.includes(form.window))) throw Error("Select a valid request date and time window.");
  const phone=normalizePickupPhone(form.contactPhone);if(!form.contactName.trim()||!phone)throw Error("Enter a pickup contact name and valid ten-digit phone number.");
  const email=form.contactEmail.trim();if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error("Enter a valid contact email.");
  return {client_id:clientId,provider:"delhivery",provider_account_id:account.id,warehouse_id:warehouse.id,selection_mode:"manifested",shipment_ids:selected,requested_date:form.date,requested_time_slot:form.window,pickup_address:[warehouse.address,warehouse.city,warehouse.state,warehouse.pincode,"India"].join(", "),pickup_line:warehouse.address,city:warehouse.city,state:warehouse.state,pincode:warehouse.pincode,country:"India",contact_name:form.contactName.trim(),contact_phone:phone,contact_email:email||undefined,notes:form.notes.trim().slice(0,2000)};
}

/** The current Worker returns candidate identities from its verified warehouse/client query.
 * Older responses omit client/provider/account columns; when supplied, they must match the request.
 * Never treat a malformed response as successful "no availability".
 */
export function validateEmployeePickupAvailability(
  slotResponse: { data?: { dates?: PickupSlot[] } },
  candidateResponse: { data?: PickupCandidate[] },
  clientId: string,
  accountId: string,
) {
  const dates = slotResponse?.data?.dates;
  const candidates = candidateResponse?.data;
  const bad = () => Object.assign(new Error("Pickup availability could not be verified. Reload availability before scheduling."), { status: 400 });
  if (!Array.isArray(dates) || !Array.isArray(candidates)) throw bad();
  const datesSeen = new Set<string>();
  for (const row of dates) {
    if (!row || typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
      !Number.isFinite(Date.parse(row.date + "T00:00:00Z")) ||
      new Date(row.date + "T00:00:00Z").toISOString().slice(0, 10) !== row.date ||
      datesSeen.has(row.date) || !Array.isArray(row.slots) ||
      new Set(row.slots).size !== row.slots.length || row.slots.some(slot => typeof slot !== "string" || !slot.trim())) throw bad();
    datesSeen.add(row.date);
  }
  const ids = new Set<string>();
  for (const row of candidates) {
    if (!row || typeof row.id !== "string" || !row.id.trim() || ids.has(row.id) ||
      typeof row.awb !== "string" || !row.awb.trim() ||
      ("client_id" in row && row.client_id !== clientId) ||
      ("provider" in row && row.provider !== "delhivery") ||
      ("provider_account_id" in row && row.provider_account_id !== accountId) ||
      (row.pss_reference != null && typeof row.pss_reference !== "string")) throw bad();
    ids.add(row.id);
  }
  return { dates: dates.filter(row => row.slots.length), candidates };
}
