import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const permissions = await readFile(new URL("../../lib/admin-permissions.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../../components/dashboard/operations-workspace.tsx", import.meta.url), "utf8");
const form = await readFile(new URL("../../components/dashboard/shipment-booking-form.tsx", import.meta.url), "utf8");
const payload = await readFile(new URL("../../lib/employee-booking-payload.ts", import.meta.url), "utf8");

const checks = [
  ["catalogue exposes booking document permission", /admin\.bookings\.documents\.manage/],
  ["worker maps booking document scope", /bookings\.documents\.manage[\s\S]*admin\.bookings\.documents\.manage/],
  ["staged invoice route requires booking document permission", /shipments\/documents\/stage[\s\S]*Booking document permission required/],
  ["document upload route requires booking document permission", /route === "\/documents"[\s\S]*Booking document permission required/],
  ["document upload remains client-scoped", /requireClient\(auth, payload\.client_id\)[\s\S]*canAccessClient\(auth, clientId\)/],
  ["document upload remains idempotent", /POST \/v1\/documents[\s\S]*idempotentResponse/],

];

for (const [label, pattern] of checks) assert.match(`${permissions}\n${worker}\n${ui}`, pattern, label);
// Staff booking uses validated inline documents before the authenticated create call,
 // not the retired after-booking document upload loop.
assert.match(form,/const input: EmployeeBookingInput[\s\S]*?invoices/,"booking form collects invoices");
assert.match(payload,/invoice_documents=await Promise\.all\(b\.invoices\.map\(encodeDocument\)\)/,"payload encodes invoice documents");
assert.match(ui,/JSON\.stringify\(await buildEmployeeBookingPayload\(bookingClientId,booking\)\)[\s\S]*?pssApi[\s\S]*?["']\/v1\/shipments["'][\s\S]*?method:"POST"/,"validated documents are attached before create");
assert.doesNotMatch(ui,/pssApi[^(]*\(["']\/v1\/documents["']/,"booking does not attempt after-create document uploads");
console.log(`employee-booking-document-permission-contract: ${checks.length+4}/${checks.length+4} passed`);
