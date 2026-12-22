import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
const schema = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
const migration = await readFile(new URL("../migrations/20261012_pickup_scheduling_contract.sql", import.meta.url), "utf8");
const groupingMigration = await readFile(new URL("../migrations/20261015_manifest_pickup_grouping.sql", import.meta.url), "utf8");
const adminPickupPage = await readFile(new URL("../../app/dashboard/pickup/page.tsx", import.meta.url), "utf8");
const adminPickupForm = await readFile(new URL("../../components/dashboard/employee-pickup-form.tsx", import.meta.url), "utf8");
const adminPickupPayload = await readFile(new URL("../../lib/employee-pickup.ts", import.meta.url), "utf8");

const checks = [
  ["canonical pickup fields are selected", ["requested_date", "requested_time_slot", "pickup_address", "contact_name", "contact_phone"].every((field) => source.includes(field))],
  ["canonical lifecycle statuses are accepted", ["draft", "requested", "provider_pending", "scheduled", "driver_assigned", "en_route", "picked_up", "completed", "cancelled", "failed"].every((status) => source.includes(`\"${status}\"`))],
  ["provider account is required and scoped", source.includes("PROVIDER_ACCOUNT_UNAVAILABLE") && source.includes("pa.status = 'active'")],
  ["pickup candidates are scoped to the selected warehouse or canonical location", source.includes("pickupLocationsMatch") && source.includes("warehouse_id") && source.includes("pickup_line") && source.includes("PICKUP_LOCATION_REQUIRED")],
  ["pickup submission rejects a warehouse/location mismatch", source.includes("PICKUP_LOCATION_MISMATCH") && source.includes("savedWarehouse")],
  ["pickup idempotency is required", source.includes("IDEMPOTENCY_KEY_REQUIRED") && source.includes("POST /v1/pickups")],
  ["attempt history is recorded", source.includes("recordPickupAttempt") && schema.includes("CREATE TABLE IF NOT EXISTS pickup_request_attempts")],
  ["provider slot references are persisted", source.includes("providerSlotId") && source.includes("provider_slot_id = COALESCE")],
  ["standalone provider AWBs persist across retries", source.includes("provider_awb_numbers_json") && source.includes("normalizePickupAwbNumbers") && migration.includes("provider_awb_numbers_json")],
  ["phone/date/email validation exists", source.includes("normalizePickupPhone") && source.includes("validPickupDate") && source.includes("Pickup contact email is invalid")],
  ["Delhivery pickup selection uses request windows when availability is not published", source.includes("delhiveryRequestedPickupSlots") && source.includes("request_windows") && source.includes("does not publish a first-mile slot-availability route")],
  ["structured provider date and slot responses are preserved", source.includes("row.slots") && source.includes("hasEmbeddedSlots")],
  ["Delhivery pickup creation uses the historically working B2B pickup endpoint and payload", source.includes("/pickup_requests/") && source.includes("client_warehouse") && source.includes("pickup_date") && source.includes("start_time") && source.includes("expected_package_count")],
  ["Delhivery pickup windows preserve AM/PM start times", source.includes("normalizePickupStartTime") && source.includes("AM|PM") && source.includes("start_time: startTime")],
  ["B2B pickup booking resolves the active facility before submission", source.includes('["pickups", "pickup_slots"].includes(operation)') && source.includes("provider_facility_id") && source.includes("provider_facility_code")],
  ["verified pickup warehouses reuse the persisted provider identity without the console facility-list lookup", source.includes("persistedFacilityId") && source.includes("provider_status") && source.includes("facility list is not a")],
  ["provider warehouse reuse is tracked", source.includes("provider_status = 'active'") && source.includes("reused: true") && migration.includes("provider_status")],
  ["migration carries canonical fields", ["provider_account_id", "warehouse_id", "provider_slot_id", "idempotency_key"].every((field) => migration.includes(field))],
  ["admin does not post incomplete pickup payloads", adminPickupPage.includes("EmployeePickupDesk") && adminPickupForm.includes("/v1/pickup-candidates?") && adminPickupForm.includes("buildEmployeePickupPayload") && adminPickupPayload.includes('selection_mode:"manifested"') && adminPickupPayload.includes("client_id:clientId") && adminPickupPayload.includes("shipment_ids:selected") && !adminPickupPayload.includes("awb_number:")],
  ["provider webhook persists accepted pickup date and slot", source.includes("requested_date = COALESCE(?, requested_date)") && source.includes("requestedTimeSlot")],
  ["past linked pickups become provider-pending without a scan", source.includes("pastDateWithoutProviderScan") && source.includes("Pickup date passed; Delhivery has not reported a pickup scan") && source.includes("? 'provider_pending'")],
  ["manifested shipments are grouped by consignor pickup", source.includes("ensureManifestPickupGroup") && source.includes("pickup_request_shipments") && groupingMigration.includes("CREATE TABLE IF NOT EXISTS pickup_request_shipments")],
  ["accepted manifest pickups are not silently appended", source.includes("GROUPABLE_MANIFEST_PICKUP_STATUSES = [\"requested\", \"provider_pending\"]") && !source.includes("GROUPABLE_MANIFEST_PICKUP_STATUSES = [\"requested\", \"provider_pending\", \"scheduled\"]")],
  ["standalone pickup path remains distinct", source.includes("provider_managed === true") && source.includes("Provider-managed pickup requests must be linked to a shipment")],
    ["Delhivery standalone pickups require an AWB before persistence", source.includes("isDelhiveryStandalone") && source.includes("PROVIDER_REFERENCE_REQUIRED") && source.includes("Select at least one manifested shipment or enter a Delhivery AWB before scheduling this pickup")],
  ["HTTP-success provider rejection envelopes fail the pickup", source.includes("providerBodyRejected && provider === \"delhivery\" && operation === \"pickups\"") && source.includes("error_code: providerBodyCode")],
  ["HTTP-success pickup responses without a provider reference remain pending", source.includes("const providerPending = !pickupReference ||")],
  ["pickup list orders newest requests first", source.includes("ORDER BY created_at DESC, id DESC")],
  ["pickup reference only accepts PUR fields", source.includes("pickup_request_number") && source.includes("pickupRequestNumber") && !source.includes('"request_id", "request_no"]')],
  ["Delhivery pickup reference must be numeric PUR", source.includes("validDelhiveryPickupReference(rawPickupReference)") && source.includes("pickupRequestNumber") && source.includes("responseBody.match")],
];

const failed = checks.filter(([, passed]) => !passed).map(([name]) => name);
if (failed.length) throw new Error(`Pickup contract checks failed: ${failed.join(", ")}`);
console.log(`Pickup contract checks passed (${checks.length} checks).`);
