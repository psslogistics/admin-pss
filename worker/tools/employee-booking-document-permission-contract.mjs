import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const permissions = await readFile(new URL("../../lib/admin-permissions.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
const documentUpload = await readFile(new URL("../src/document-upload.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../../components/dashboard/operations-workspace.tsx", import.meta.url), "utf8");
const form = await readFile(new URL("../../components/dashboard/shipment-booking-form.tsx", import.meta.url), "utf8");
const payload = await readFile(new URL("../../lib/employee-booking-payload.ts", import.meta.url), "utf8");

const checks = [
  ["catalogue exposes booking document permission", /admin\.bookings\.documents\.manage/],
  ["worker maps booking document scope", /bookings\.documents\.manage[\s\S]*admin\.bookings\.documents\.manage/],
  ["staged invoice route requires booking document permission", /shipments\/documents\/stage[\s\S]*Booking document permission required/],
  ["document upload route requires booking document permission", /route === "\/documents"[\s\S]*Booking document permission required/],
  ["document upload remains client-scoped", /requireClient\(auth, payload\.client_id\)[\s\S]*canAccessClient\(auth, clientId\)/],
  ["document upload delegates exact key and payload fingerprint to its idempotent reservation", /route === "\/documents"[\s\S]*?uploadShipmentDocument\(env,\{clientId,shipmentId,name,contentType,bytes,key:idempotencyKey,requestHash/],

];

for (const [label, pattern] of checks) assert.match(`${permissions}\n${worker}\n${ui}`, pattern, label);
// The durable upload module supersedes the old post-write idempotency helper.
// Keep the original intent and strengthen the contract; actual HTTP concurrency
// and ambiguous storage/database commit cases are independently tested in CI.
assert.match(documentUpload,/const endpoint="POST \/v1\/documents"/,"reservation is scoped to document endpoint");
assert.match(documentUpload,/request_hash[\s\S]*?ON CONFLICT\(idempotency_key,client_id,endpoint\)/,"exact key/tenant/endpoint unique reservation");
assert.match(documentUpload,/If-None-Match[\s\S]*?env\.DB\.batch/,"conditional storage write and atomic metadata/response batch");
assert.match(documentUpload,/row\.response_status===201[\s\S]*?serialized:row\.response_body/,"original completed response replayed verbatim");
// Staff booking uses validated inline documents before the authenticated create call,
 // not the retired after-booking document upload loop.
assert.match(form,/const input: EmployeeBookingInput[\s\S]*?invoices/,"booking form collects invoices");
assert.match(payload,/invoice_documents=await Promise\.all\(b\.invoices\.map\(encodeDocument\)\)/,"payload encodes invoice documents");
assert.match(ui,/JSON\.stringify\(await buildEmployeeBookingPayload\(bookingClientId,booking\)\)[\s\S]*?pssApi[\s\S]*?["']\/v1\/shipments["'][\s\S]*?method:"POST"/,"validated documents are attached before create");
assert.doesNotMatch(ui,/pssApi[^(]*\(["']\/v1\/documents["']/,"booking does not attempt after-create document uploads");
console.log(`employee-booking-document-permission-contract: ${checks.length+8}/${checks.length+8} passed`);
