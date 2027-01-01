export type Dimension = { length: string; width: string; height: string };
export type DimensionMode = "same" | "individual";
export type PartyAddress = { address: string; city: string; state: string; pincode: string; phone: string };
export type EmployeePickupWarehouse = {
  id: string; client_id: string; name: string; address: string; city: string; state: string; pincode: string;
  contact: string; contact_name: string; provider: string; provider_account_id?: string | null;
  provider_status: string; provider_reference: string; provider_name: string;
};
export function availablePickupWarehouses(rows: EmployeePickupWarehouse[], clientId: string, accountId: string, pin: string) {
  return rows.filter(w => w.id && w.client_id === clientId && w.provider === "delhivery" &&
    w.pincode?.trim() === pin.trim() && Boolean(accountId) && (!w.provider_account_id || w.provider_account_id === accountId) &&
    w.provider_status?.toLowerCase() === "active" && w.provider_reference?.trim() && w.provider_name?.trim() &&
    w.address?.trim() && w.city?.trim() && w.state?.trim() && w.contact_name?.trim() && w.contact?.trim());
}

export type EmployeeBookingInput = {
  warehouseId?: string;
  clientName: string; providerAccountId: string; invoiceReference: string;
  consignor: string; consignorAddress: PartyAddress; consignee: string; consigneeAddress: PartyAddress;
  origin: string; destination: string; description: string; weight: string; pieces: string; value: string;
  invoices: File[]; dimensionMode: DimensionMode; dimensions: Dimension[];
  riskType: "owner" | "carrier"; paymentMode: "prepaid" | "cod" | "to_pay";
  appointmentDelivery: boolean; csdArmyMall: boolean;
  ewayNumber: string; ewayDocument: File | null;
};
export type EmployeeBookingQuote = { quote_id: string; client_id: string; provider_account_id: string; total: number; chargeableWeightKg: number };
export type ShipmentBooking = EmployeeBookingInput & { quote: EmployeeBookingQuote; attemptId: string };
export class EmployeeBookingValidationError extends Error { readonly status = 400; }
export const MAX_BOOKING_PIECES = 10000;
export const validPieceCount = (value: string) => { const count = Number(value); return Number.isInteger(count) && count >= 1 && count <= MAX_BOOKING_PIECES ? count : 0; };
const maxFile = 10 * 1024 * 1024;
export const bookingDocumentType = (file: File) => {
  if (["application/pdf", "image/jpeg", "image/png"].includes(file.type)) return file.type;
  const name = file.name.toLowerCase();
  return name.endsWith(".pdf") ? "application/pdf" : /\.jpe?g$/.test(name) ? "image/jpeg" : name.endsWith(".png") ? "image/png" : null;
};
const positive = (value: string) => Number.isFinite(Number(value)) && Number(value) > 0;
export function normalizeEmployeeBookingPhone(value: string) {
  const raw = value.trim();
  // Accept a local ten-digit number or explicitly Indian country prefix.
  // For other countries or extensions, do not silently route the last ten digits.
  if (!/^\+?[0-9() -]+$/.test(raw)) return "";
  const digits = raw.replace(/[() +\-]/g, "");
  if (raw.startsWith("+")) return /^91\d{10}$/.test(digits) ? digits.slice(2) : "";
  return /^\d{10}$/.test(digits) ? digits : /^91\d{10}$/.test(digits) ? digits.slice(2) : "";
}
const addressComplete = (party: PartyAddress) => Boolean(party.address.trim() && party.city.trim() && party.state.trim() && /^\d{6}$/.test(party.pincode.trim()) && normalizeEmployeeBookingPhone(party.phone));

export function validateEmployeeBooking(b: EmployeeBookingInput): string | null {
  if (!b.providerAccountId) return "Select a booking-ready courier account.";
  if (!b.invoiceReference.trim() || b.invoiceReference.trim().length > 80) return "Enter the invoice reference (up to 80 characters).";
  if (!b.consignor.trim() || !b.consignee.trim() || !addressComplete(b.consignorAddress) || !addressComplete(b.consigneeAddress) || !b.origin.trim() || b.origin.length > 500 || !b.destination.trim() || b.destination.length > 500 || !b.description.trim() || b.description.length > 500) return "Complete both addresses, names, route and description, including valid ten-digit Indian contact numbers.";
  const count = validPieceCount(b.pieces);
  if (!count || !positive(b.weight) || Number(b.weight) > 100000 || !positive(b.value)) return "Enter valid shipment weight, value and 1–10,000 whole boxes.";
  const required = b.dimensionMode === "same" ? 1 : count;
  if (b.dimensions.length !== required || b.dimensions.some(d => !positive(d.length) || !positive(d.width) || !positive(d.height))) return "Enter positive dimensions for every box.";
  if (!b.invoices.length || b.invoices.length > 20 || b.invoices.some(f => !bookingDocumentType(f) || !f.size || f.size > maxFile || f.name.length > 200) || b.invoices.reduce((n,f)=>n+f.size,0) > 2 * maxFile) return "Upload 1–20 valid PDF, JPG or PNG invoices, up to 10 MB each and 20 MB total.";
  if (Number(b.value) >= 50000 && (!/^\d{12}$/.test(b.ewayNumber.trim()) || !b.ewayDocument || !bookingDocumentType(b.ewayDocument) || !b.ewayDocument.size || b.ewayDocument.size > maxFile || b.ewayDocument.name.length > 200)) return "Shipments valued ₹50,000 or more require a 12-digit E-Way Bill number and valid document.";
  if (b.invoices.reduce((total,file)=>total+file.size,0) + (Number(b.value)>=50000 ? b.ewayDocument?.size??0 : 0)>23*1024*1024) return "Reduce invoice and E-Way Bill files to 23 MB combined to fit the authenticated shipment request.";
  return null;
}
const dimensionsOf = (b: EmployeeBookingInput) => b.dimensions.map(d=>({length:Number(d.length),width:Number(d.width),height:Number(d.height),quantity:b.dimensionMode==="same"?Number(b.pieces):1}));
const commercial = (b: EmployeeBookingInput) => ({ risk_type:b.riskType, payment_mode:b.paymentMode, appointment_delivery:b.appointmentDelivery, csd_army_mall:b.csdArmyMall });
export function buildEmployeeQuotePayload(clientId: string, b: EmployeeBookingInput) {
  const error=validateEmployeeBooking(b); if(error) throw new EmployeeBookingValidationError(error);
  return {client_id:clientId,...(b.warehouseId ? {warehouse_id:b.warehouseId} : {}),provider_account_id:b.providerAccountId,origin_pincode:b.consignorAddress.pincode,destination_pincode:b.consigneeAddress.pincode,origin_city:b.consignorAddress.city,destination_city:b.consigneeAddress.city,origin_state:b.consignorAddress.state,destination_state:b.consigneeAddress.state,actual_weight_kg:Number(b.weight),dimensions:dimensionsOf(b),invoice_value:Number(b.value),...commercial(b)};
}
async function encodeDocument(file: File) {
  const type=bookingDocumentType(file); if(!type) throw new EmployeeBookingValidationError("Unsupported document: "+file.name);
  const bytes=new Uint8Array(await file.arrayBuffer());
  const valid=type==="application/pdf" ? bytes[0]===37&&bytes[1]===80&&bytes[2]===68&&bytes[3]===70&&bytes[4]===45 : type==="image/jpeg" ? bytes[0]===255&&bytes[1]===216&&bytes[2]===255 : bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71&&bytes[4]===13&&bytes[5]===10&&bytes[6]===26&&bytes[7]===10;
  if(!valid) throw new EmployeeBookingValidationError("Invalid document content: "+file.name);
  let binary=""; for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {name:file.name,content_type:type,body_base64:btoa(binary)};
}
export async function buildEmployeeBookingPayload(clientId: string,b: ShipmentBooking) {
  const error=validateEmployeeBooking(b); if(error) throw new EmployeeBookingValidationError(error);
  const q=b.quote;
  if(!q.quote_id || q.client_id!==clientId || q.provider_account_id!==b.providerAccountId || !Number.isFinite(q.total) || q.total<=0 || !Number.isFinite(q.chargeableWeightKg) || q.chargeableWeightKg<=0) throw new EmployeeBookingValidationError("The reviewed quote does not match this client and courier. Request a fresh quote.");
  const invoice_documents=await Promise.all(b.invoices.map(encodeDocument));
  const eway=Number(b.value)>=50000 ? {e_waybill_no:b.ewayNumber.trim(),eway_document:await encodeDocument(b.ewayDocument!)} : {};
  return {client_id:clientId,...(b.warehouseId ? {warehouse_id:b.warehouseId} : {}),provider:"delhivery",provider_account_id:b.providerAccountId,order_id:b.invoiceReference.trim(),invoice_reference:b.invoiceReference.trim(),description:b.description.trim(),total_weight_kg:Number(b.weight),dimensions:dimensionsOf(b),declared_value:Number(b.value),pieces:Number(b.pieces),origin:b.origin.trim(),destination:b.destination.trim(),origin_address:{line:b.consignorAddress.address,city:b.consignorAddress.city,state:b.consignorAddress.state,pincode:b.consignorAddress.pincode,name:b.consignor,phone:normalizeEmployeeBookingPhone(b.consignorAddress.phone)},destination_address:{line:b.consigneeAddress.address,city:b.consigneeAddress.city,state:b.consigneeAddress.state,pincode:b.consigneeAddress.pincode,name:b.consignee,phone:normalizeEmployeeBookingPhone(b.consigneeAddress.phone)},consignor:b.consignor,consignee:b.consignee,invoice_documents,pricing_quote_id:q.quote_id,...commercial(b),...eway};
}
