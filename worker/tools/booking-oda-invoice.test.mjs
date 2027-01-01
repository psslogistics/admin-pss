import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildEmployeeBookingPayload, buildEmployeeQuotePayload, validPieceCount, validateEmployeeBooking } from "../../lib/employee-booking-payload.ts";

// Exercise the booking-pricing and confirmed-billing implementations with ephemeral local SQL.
const syntheticServiceKey="synthetic-booking-service-key";
const syntheticPublishableKey="synthetic-booking-publishable-key";
const actualKycReads=[];
globalThis.fetch = async (input,init) => {
  const url=new URL(String(input));const headers=new Headers(init?.headers);
  const token=headers.get("authorization")?.replace(/^Bearer /i,"");
  if(url.origin==="https://isolated-kyc.invalid" && url.pathname==="/rest/v1/client_kyc_profiles"){
    assert.equal(url.searchParams.get("client_id"),"eq.mock");
    const expected=token===syntheticServiceKey?syntheticServiceKey:syntheticPublishableKey;
    assert.equal(headers.get("apikey"),expected);
    assert.ok([syntheticServiceKey,"synthetic-panel-token","synthetic-master-token"].includes(token),"staff raw lookup must use service credential, not employee JWT");
    actualKycReads.push(token);
    return Response.json([{status:"approved",gst_number:"MOCK-GSTIN",pan_number:"MOCK-PAN",aadhaar_number:"MOCK-AADHAAR",kyc_version:1}]);
  }
  throw new Error("Unexpected external HTTP request in isolated test");
};
const source = new URL("../src/index.ts", import.meta.url);
// Replace only external account, KYC, and carrier adapters inside this in-memory bundle.
const adapters = `
const realAuthenticate = authenticate;
authenticate = async (request, env) => request.headers.get("Authorization") === "Bearer synthetic-panel-user"
  ? { kind: "user", userId: "synthetic-panel", accessToken: "synthetic-panel-token", clientIds: new Set(["mock"]), roles: new Set(["client"]), system: false, audience: "client", scopes: new Set(), permissions: new Set(["quotes.create","shipments.create","shipments.read","billing.read"]) }
  : request.headers.get("Authorization") === "Bearer synthetic-employee-user"
    ? { kind: "user", userId: "synthetic-employee", accessToken: "synthetic-employee-token", clientIds: new Set(["mock"]), roles: new Set(["employee"]), system: false, audience: "employee", scopes: new Set(), permissions: new Set(["admin.booking.create","admin.shipments.view"]) }
    : request.headers.get("Authorization") === "Bearer synthetic-master-user"
      ? { kind: "user", userId: "synthetic-master", accessToken: "synthetic-master-token", clientIds: new Set(["mock"]), roles: new Set(["super_admin"]), system: true, audience: "system", scopes: new Set(), permissions: new Set() }
      : request.headers.get("Authorization") === "Bearer synthetic-finance-user"
        ? { kind: "user", userId: "synthetic-finance", accessToken: "synthetic-finance-token", clientIds: new Set(["mock"]), roles: new Set(["employee"]), system: false, audience: "employee", scopes: new Set(), permissions: new Set(["admin.billing.credit_receipt.reconcile"]) }
        : request.headers.get("Authorization") === "Bearer synthetic-other-finance-user"
          ? { kind: "user", userId: "synthetic-other-finance", accessToken: "synthetic-other-finance-token", clientIds: new Set(["other"]), roles: new Set(["employee"]), system: false, audience: "employee", scopes: new Set(), permissions: new Set(["admin.billing.credit_receipt.reconcile"]) }
          : realAuthenticate(request, env);
resolveDelhiveryProviderAccountId = async (_env, _client, requested) => requested ?? "fixture-account";
bookingProviderAccountDiagnostics = async (env, _client, requested) => ({ eligible: [await env.DB.prepare("SELECT id, account_name FROM provider_accounts WHERE id = ?").bind(requested ?? "fixture-account").first()].filter(Boolean), accounts: [] });
verifyDelhiveryServiceability = async (_env, _from, to) => ({ ok: true, provenance: "live_provider", origin: {}, destination: { oda: to === "000001" } });
let providerShipmentCalls = 0;
const getProviderShipmentCalls = () => providerShipmentCalls;
let legacyCarrierHold = null;
const setLegacyCarrierHold = (hold)=>{legacyCarrierHold=hold;};
safeProviderRequest = async (env, _provider, action, payload) => {
  if (action === "shipments") {
    providerShipmentCalls++;
    if(legacyCarrierHold){legacyCarrierHold.enter();await legacyCarrierHold.gate;}
  }
  if (action === "shipments" && payload.test_scenario==="managed_ambiguous_carrier") throw Error("synthetic carrier outcome unknown");
  const result=providerTestDouble(action,payload);
  if (action==="shipments" && result?.status==="accepted" && result.lr_number && payload.shipment_id) {
    const current=await env.DB.prepare("SELECT status FROM shipments WHERE id=?").bind(payload.shipment_id).first();
    // The manual retry endpoint relies on safeProviderRequest's persistence.
    if(current?.status==="exception") await env.DB.prepare("UPDATE shipments SET lr_number=?, master_awb=?, tracking_number=?, provider_reference=?, provider_sync_status='confirmed' WHERE id=?").bind(result.lr_number,result.master_awb,result.tracking_number,result.providerReference,payload.shipment_id).run();
  }
  return result;
};
// The real KYC lookup runs in the isolated bundle; only its network response is simulated.
`;
const bundled = await build({
  stdin: { contents: await readFile(source, "utf8") + adapters + "\nexport { createShipmentPricingQuote, completeShipmentBilling, reconcileDeferredShipmentBilling, getProviderShipmentCalls, setLegacyCarrierHold, persistProviderWeight, cleanupExpiredInvoiceStages, retryPendingDelhiveryBookings };",
    resolveDir: fileURLToPath(new URL(".", source)), loader: "ts" },
  write: false, bundle: true, platform: "node", format: "esm",
});
const { default: worker, createShipmentPricingQuote, completeShipmentBilling, reconcileDeferredShipmentBilling, getProviderShipmentCalls, setLegacyCarrierHold, persistProviderWeight, cleanupExpiredInvoiceStages, retryPendingDelhiveryBookings } = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64")
);
// Standalone Worker CI has no sibling Client checkout. Full local pilot still requires it.
const clientRoot = fileURLToPath(new URL("../../../client-pss/", import.meta.url));
const { createRequire } = await import("node:module");
const { join } = await import("node:path");
const workerOnly = process.env.PSS_WORKER_ONLY === "1";
if (workerOnly) console.log("Worker-only CI: HTTP billing and Employee rendering covered; Client PDF and bulk UI covered by the full pilot.");
let createInvoicePdf;
if (!workerOnly) {
  const pdfBundle = await build({ absWorkingDir: clientRoot, entryPoints: ["lib/invoice-pdf.ts"],
    write: false, bundle: true, platform: "node", format: "cjs", packages: "external", alias: { "@": clientRoot } });
  const pdfModule = { exports: {} };
  new Function("require", "module", "exports", pdfBundle.outputFiles[0].text)(
    createRequire(join(clientRoot, "package.json")), pdfModule, pdfModule.exports);
  ({ createInvoicePdf } = pdfModule.exports);
}
async function loadViewExports(root, relativePath, exports) {
  const filename = join(root, relativePath);
  const bundle = await build({ absWorkingDir: root, stdin: {
    contents: (await readFile(filename, "utf8")).replace("export default function", "function") + "\nexport { " + exports + " };",
    resolveDir: root, loader: "tsx" }, write: false, bundle: true, platform: "node", jsx: "automatic", format: "cjs",
    packages: "external", alias: { "@": root }, treeShaking: true, ignoreAnnotations: false });
  const result = { exports: {} };
  new Function("require","module","exports",bundle.outputFiles[0].text)(createRequire(join(root,"package.json")),result,result.exports);
  return result.exports;
}
let makeBulkRows, bulkPackageFields, bulkCommercialFields;
const packageFixture = { pieces: 3, dimensions: [{ length: 50, width: 40, height: 30, quantity: 3 }], volumetric_weight_kg: 36 };
if (!workerOnly) {
  ({ makeBulkRows, bulkPackageFields, bulkCommercialFields } = await loadViewExports(clientRoot,"components/block/shipmentBooking.tsx","makeBulkRows, bulkPackageFields, bulkCommercialFields"));
  const columns = ["pieces","box_length_cm","box_width_cm","box_height_cm"];
  assert.deepEqual(bulkPackageFields(makeBulkRows([columns,["3","50","40","30"]])[0]), packageFixture);
  assert.deepEqual(bulkPackageFields(makeBulkRows([["pieces"],["3"]])[0]).dimensions, []);
  assert.ok(makeBulkRows([columns,["3","50","","30"]])[0].errors.some(message => message.includes("dimensions")));
}
const packages = packageFixture;
const adminRoot = fileURLToPath(new URL("../../", import.meta.url));
const { BillingBreakdown } = await loadViewExports(adminRoot,"components/dashboard/employee-billing.tsx","");
const { renderToStaticMarkup } = createRequire(join(adminRoot,"package.json"))("react-dom/server");
const sql = new DatabaseSync(":memory:");
sql.exec(`
CREATE TABLE pricing_versions(id, client_id, provider, service_level, status, effective_at, minimum_weight_kg, gst_percent, source_rate_card_id, source_rate_card_ids_json, volumetric_divisor);
INSERT INTO pricing_versions VALUES ('mock','mock','delhivery','b2b','active','2000-01-01',20,18,NULL,NULL,5000);
CREATE TABLE pricing_charge_rules(version_id,code,label,calculation_type,value,basis,minimum_value,maximum_value,enabled,marker,condition,display_order);
INSERT INTO pricing_charge_rules VALUES
('mock','docket','Docket','fixed',50,'freight',NULL,NULL,1,NULL,NULL,10),
('mock','fuel','Fuel','percent',10,'freight',NULL,NULL,1,NULL,NULL,20),
('mock','oda','ODA','per_kg',3,'chargeable_weight',750,NULL,1,NULL,'oda_or_opa',40),
('mock','minimum_freight','Minimum','minimum',500,'subtotal',NULL,NULL,1,NULL,NULL,60);
CREATE TABLE pricing_rate_matrix(version_id, account_scope, origin_zone, destination_zone, rate_per_kg);
INSERT INTO pricing_rate_matrix VALUES ('mock','other','N1','N1',6.5);
CREATE TABLE delhivery_b2b_pincode_zones(pincode,facility_city,facility_state,oda);
CREATE TABLE pricing_quotes(id,client_id,version_id,account_scope,origin_zone,destination_zone,chargeable_weight_kg,client_breakdown_json,expires_at,created_by_user_id);
CREATE TABLE shipments(id PRIMARY KEY, client_id, lr_number,master_awb,tracking_number,provider_reference,provider_sync_status,provider_last_error,updated_at);
CREATE TABLE pricing_shipment_snapshots(shipment_id,client_id,client_breakdown_json);
CREATE TABLE billing_records(id PRIMARY KEY,client_id,shipment_id,invoice_number,amount,status,paid_at);
CREATE TABLE wallet_transactions(id PRIMARY KEY,client_id,type,amount,reference,status,balance_after,created_at DEFAULT CURRENT_TIMESTAMP);
INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('seed','mock','credit',10000,'posted');
CREATE TABLE wallet_transaction_shipment_links(wallet_transaction_id,shipment_id,client_id);
CREATE TABLE billing_line_items(id,billing_id,shipment_id,client_id,code,label,amount,marker,display_order);
`);
const preparedQueries = [];
const DB = {
  prepare(query) {
    preparedQueries.push(query);
    const statement = sql.prepare(query);
    return { all: () => ({ results: statement.all() }), first: () => statement.get(), run: () => statement.run(), bind(...args) {
      return { first: () => statement.get(...args), all: () => ({ results: statement.all(...args) }), run: () => statement.run(...args) };
    } };
  },
  async batch(queries) { sql.exec("BEGIN"); try { const results=queries.map(q => q.run()); sql.exec("COMMIT"); return results; } catch (e) { sql.exec("ROLLBACK"); throw e; } },
};
sql.exec(`
CREATE TABLE tracking_events(id,shipment_id,status,description,created_by_user_id,event_time,created_at);
CREATE TABLE provider_accounts(id,provider,account_name);
INSERT INTO provider_accounts VALUES ('fixture-account','delhivery',''),('fixture-six','delhivery','PSSCHANDIGARHCARGO6 B2BC'),('fixture-ten','delhivery','PSSLOGISTICS10 B2BC'),('fixture-custom','delhivery','PSS CUSTOM B2BC'),('fixture-inherited','delhivery','PSS GENERIC B2BC'),('fixture-books','delhivery','PSSBOOKSCFT10 B2BC');
CREATE TABLE shipment_documents(id,shipment_id,client_id,object_key,original_filename,content_type,file_size_bytes,uploaded_by_user_id,created_at DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE idempotency_keys(idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at,PRIMARY KEY(idempotency_key,client_id,endpoint));
CREATE TABLE activity_events(id,actor_user_id,client_id,shipment_id,action,entity_type,entity_id,details_json,created_at);
CREATE TABLE pricing_provider_costs(id,shipment_id,client_id,provider,provider_account_id,provider_amount,provider_status);
CREATE TABLE api_keys(id,client_id,key_hash,status,expires_at,last_used_at);
CREATE TABLE api_key_scopes(api_key_id,scope);
CREATE TABLE api_key_usage(id,api_key_id,client_id,endpoint,method,status_code,bytes_in,bytes_out,request_id);
CREATE TABLE request_rate_limits(rate_key PRIMARY KEY,window_start,request_count);
CREATE TABLE pricing_overrides(billing_id,id,client_id,shipment_id,component_code,previous_amount,new_amount,reason,actor_user_id,created_at);
CREATE TABLE billing_amendments(billing_id,client_id,id,shipment_id,amendment_type,previous_amount NOT NULL,new_amount,reason,weight_received_at,ticket_deadline_at,actor_user_id,created_at);
CREATE TABLE weight_reconciliations(courier_billed_weight_kg,provider_dispute_status,updated_at,id,client_id,declared_weight_kg,declared_volumetric_weight_kg,initial_billable_weight_kg,measured_weight_kg,billable_weight_kg,status TEXT NOT NULL DEFAULT 'pending',shipment_id,provider_weight_received_at,client_dispute_deadline_at);
ALTER TABLE weight_reconciliations ADD COLUMN provider_recovery_amount;
ALTER TABLE weight_reconciliations ADD COLUMN retained_recovery_amount;
ALTER TABLE weight_reconciliations ADD COLUMN provider_weight_last_attempt_at;
ALTER TABLE weight_reconciliations ADD COLUMN created_at;
CREATE TABLE weight_reconciliation_tickets(id PRIMARY KEY,reconciliation_id UNIQUE,shipment_id,client_id,status TEXT DEFAULT 'open',resolved_by_user_id,resolution_reason,client_credit_amount,updated_at);
ALTER TABLE weight_reconciliation_tickets ADD COLUMN reason;
ALTER TABLE weight_reconciliation_tickets ADD COLUMN deadline_at;
ALTER TABLE weight_reconciliation_tickets ADD COLUMN created_by_user_id;
CREATE TABLE pricing_provider_recoveries(id PRIMARY KEY,shipment_id,client_id,reconciliation_id,provider,recovered_amount,client_credit_amount,retained_amount,reason,actor_user_id);
ALTER TABLE billing_line_items ADD COLUMN created_at;
ALTER TABLE billing_records ADD COLUMN created_at;
ALTER TABLE billing_records ADD COLUMN updated_at;
`);
for (const field of ["weight_source","weight_override_kg","weight_updated_at","order_id","provider_booking_id","provider_retry_at","provider_booking_payload_json","provider_retry_count","status","provider","created_by_user_id","client_pan_number","kyc_version","provider_account_id","pss_reference","origin","destination","origin_address_json","destination_address_json","consignee","description","total_weight_kg","declared_value","pieces","edd","dimensions_json","client_gst_number","created_at","is_test"]) {
  sql.exec("ALTER TABLE shipments ADD COLUMN " + field);
}
for (const field of ["id","quote_id","version_id","original_client_breakdown_json","account_scope","origin_zone","destination_zone","chargeable_weight_kg"]) {
  sql.exec("ALTER TABLE pricing_shipment_snapshots ADD COLUMN " + field);
}
sql.exec(await readFile(new URL("../migrations/202612220003_credit_invoice_receipts.sql",import.meta.url),"utf8"));
sql.exec(await readFile(new URL("../migrations/202612230002_staged_invoice_uploads.sql",import.meta.url),"utf8"));
sql.exec(await readFile(new URL("../migrations/202612230003_staged_invoice_booking_reservations.sql",import.meta.url),"utf8"));
let receiptEnabled = false;
const { createHash } = await import("node:crypto");
const key = crypto.randomUUID();
sql.prepare("INSERT INTO api_keys VALUES ('fixture','mock',?,'active',NULL,NULL)").run(createHash("sha256").update(key).digest("hex"));
sql.exec("INSERT INTO api_key_scopes VALUES ('fixture','billing.read'),('fixture','quotes.create'),('fixture','shipments.create'),('fixture','wallet.read')");
const operatorKey = crypto.randomUUID();
sql.prepare("INSERT INTO api_keys VALUES ('operator','mock',?,'active',NULL,NULL)").run(createHash("sha256").update(operatorKey).digest("hex"));
sql.exec("INSERT INTO api_key_scopes VALUES ('operator','weight.manage'),('operator','weight_dispute.resolve')");
async function request(path, body, authorized = true, credential = key, method = body ? "POST" : "GET", keyOverride = null) {
  const pending = [];
  const response = await worker.fetch(new Request("https://local.invalid/v1/" + path, {
    method,
    headers: { ...(authorized ? { Authorization: credential === "panel-fixture" ? "Bearer synthetic-panel-user" : credential === "employee-fixture" ? "Bearer synthetic-employee-user" : credential === "master-fixture" ? "Bearer synthetic-master-user" : credential === "finance-fixture" ? "Bearer synthetic-finance-user" : credential === "other-finance-fixture" ? "Bearer synthetic-other-finance-user" : "ApiKey " + credential } : {}), "Content-Type": "application/json", "Idempotency-Key": keyOverride ?? body?.order_id ?? "mock" },
    body: body ? JSON.stringify(body) : undefined,
  }), { DB, SUPABASE_URL:"https://isolated-kyc.invalid", SUPABASE_PUBLISHABLE_KEY:syntheticPublishableKey, SUPABASE_SERVICE_ROLE_KEY:syntheticServiceKey, CREDIT_RECEIPT_RECONCILIATION_ENABLED: receiptEnabled ? "true" : undefined, FILES: fixtureFiles }, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  return { status: response.status, body: await response.json() };
}
const objects = new Map();
const objectMetadata=new Map();
let stagedPuts=0, ambiguousPut=false, failDelete=false, failPermanent=false, ambiguousPermanentAfter=-1, failPermanentDelete=false;
let deferStagePut=null, deferPermanentPut=null;
const fixtureFiles={
  put:async(k,v,options)=>{
    const managed=k.includes("/v2/");
    if(managed&&deferStagePut){const gate=deferStagePut;deferStagePut=null;await gate();}
    if(managed&&options?.onlyIf?.etagDoesNotMatch==="*"&&objects.has(k)) return null;
    if(!managed&&deferPermanentPut){const gate=deferPermanentPut;deferPermanentPut=null;await gate();}
    if(!managed&&failPermanent){failPermanent=false;throw Error("synthetic permanent write failure");}
    objects.set(k,v);objectMetadata.set(k,options?.customMetadata??{});
    if(!managed&&ambiguousPermanentAfter===0){ambiguousPermanentAfter=-1;throw Error("synthetic permanent commit response lost");}
    if(!managed&&ambiguousPermanentAfter>0)ambiguousPermanentAfter--;
    if(managed){stagedPuts++;if(ambiguousPut){ambiguousPut=false;throw Error("synthetic response lost after successful R2 commit");}}
    return {size:v.byteLength,customMetadata:objectMetadata.get(k)};
  },
  head:async k=>objects.has(k)?{size:objects.get(k).byteLength,customMetadata:objectMetadata.get(k)}:null,
  delete:async k=>{if(failPermanentDelete&&k.startsWith("clients/")){failPermanentDelete=false;throw Error("synthetic permanent cleanup failure");}if(failDelete&&k.includes("/v2/")){failDelete=false;throw Error("synthetic delete failure");}objects.delete(k);objectMetadata.delete(k);},
  get:async k=>objects.has(k)?{arrayBuffer:async()=>new Uint8Array(objects.get(k)).buffer,customMetadata:objectMetadata.get(k)}:null,
};
const address = { name: "Mock", line: "Mock", city: "Delhi", state: "Delhi", phone: "0000000000", pincode: "000000" };
const payload = { origin_address: address, destination_address: address, total_weight_kg: 10, risk_type: "carrier",
  declared_value: 1000, dimensions: packages.dimensions };
for (const oda of [true,false]) {
  const shipment = oda ? "mock-oda" : "mock-control";
  const quote = await createShipmentPricingQuote({ DB }, "mock", payload, "mock", undefined, oda);
  assert.equal(quote.chargeable_weight_kg, 36);
  const expected = [["freight",234],["docket",50],["fuel",23.4],["minimum_freight",42.6],...(oda ? [["oda",750]] : []),["carrier_risk",80],["gst",oda ? 212.40 : 77.40]];
  const breakdown = JSON.parse(quote.client_breakdown_json);
  assert.deepEqual(breakdown.lines.map(l => [l.code,l.amount]), expected);
  // Fixture boundary: simulate carrier confirmation and the booking snapshot handoff.
  sql.prepare("INSERT INTO shipments(id,client_id,lr_number,provider_sync_status) VALUES (?,'mock',?,'confirmed')").run(shipment,shipment);
  sql.prepare("INSERT INTO pricing_shipment_snapshots(shipment_id,client_id,client_breakdown_json) SELECT ?,client_id,client_breakdown_json FROM pricing_quotes WHERE id=?").run(shipment,quote.id);
  assert.equal((await completeShipmentBilling({ DB }, "mock", shipment)).amount, oda ? 1392.4 : 507.40);
  assert.deepEqual(sql.prepare("SELECT code,amount FROM billing_line_items WHERE shipment_id=? ORDER BY display_order").all(shipment).map(l => [l.code,l.amount]), expected);
}
for (const [weight, adjustment] of [[20,157],[20.01,156.92]]) {
  const quote = await createShipmentPricingQuote({ DB }, "mock", { ...payload, dimensions: [], total_weight_kg: weight }, "mock");
  const lines = JSON.parse(quote.client_breakdown_json).lines;
  assert.equal(lines.find(l => l.code === "minimum_freight")?.amount ?? 0, adjustment);
}
assert.equal((await request("billing", undefined, false)).status, 401);
const billing = await request("billing");
assert.equal(billing.status, 200, JSON.stringify(billing.body));
assert.equal(billing.body.data.length, 2);
for (const record of billing.body.data) {
  assert.equal(record.amount, record.pricing.total);
  assert.deepEqual(record.line_items.map(l => l.amount), record.pricing.lines.map(l => l.amount));
  assert.equal((await completeShipmentBilling({ DB }, "mock", record.shipment_id)).alreadyCompleted, true);
}
for (const oda of [true, false]) {
  const destination = { ...address, pincode: oda ? "000001" : "000002" };
  const quote = await request("pricing/quotes", { origin_pincode: address.pincode, destination_pincode: destination.pincode,
    actual_weight_kg: 10, volumetric_weight_kg: 36, invoice_value: 1000, risk_type: "carrier",
    origin_city: address.city, destination_city: address.city, origin_state: address.state, destination_state: address.state });
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const input = { ...payload, provider: "delhivery", pieces: 3, description: "Synthetic goods",
    origin: "Mock origin", destination: "Mock destination", destination_address: destination, order_id: "fixture-" + destination.pincode,
    invoice_reference: "mock-invoice", pricing_quote_id: quote.body.data.quote_id,
    invoice_documents: [{ name: "fixture.pdf", content_type: "application/pdf", body_base64: "JVBERi0xLjQKJSVFT0Y=" }] };
  const stale = await request("shipments", { ...input, total_weight_kg: 75 });
  assert.equal(stale.body.error.code, "PRICING_QUOTE_STALE");
  // Hold the original carrier request open: otherwise synchronous fixture
  // adapters can finish before concurrent callers actually reach the booking gate.
  const carrierCallsBefore=getProviderShipmentCalls();
  const balanceBefore=sql.prepare("SELECT SUM(CASE WHEN type='debit' THEN -ABS(amount) ELSE ABS(amount) END) AS balance FROM wallet_transactions WHERE client_id='mock' AND status IN ('posted','approved')").get().balance;
  let entered,releaseCarrier;
  const firstEntered=new Promise(resolve=>entered=resolve), carrierGate=new Promise(resolve=>releaseCarrier=resolve);
  setLegacyCarrierHold({enter:entered,gate:carrierGate});
  const firstBooking=request("shipments",input);
  let competing;
  try {
    await Promise.race([firstEntered,new Promise((_,reject)=>setTimeout(()=>reject(new Error("first legacy booking did not reach carrier")),3000))]);
    assert.equal(sql.prepare("SELECT status FROM shipments WHERE order_id=?").get(input.order_id).status,"created");
    const claim=sql.prepare("SELECT expires_at,response_status FROM idempotency_keys WHERE idempotency_key=? AND endpoint='POST /v1/shipments'").get(input.order_id);
    assert.deepEqual({...claim},{expires_at:"9999-12-31 23:59:59",response_status:409});
    const otherRequests=Promise.all(Array.from({length:7},()=>request("shipments",input)));
    const changedRequest=request("shipments",{...input,description:"Changed while original carrier request is in flight"});
    competing=await Promise.race([Promise.all([otherRequests,changedRequest]),new Promise((_,reject)=>setTimeout(()=>reject(new Error("concurrent legacy requests failed to stop at claim")),3000))]);
    assert.ok(competing[0].every(r=>r.status===409&&r.body.error.code==="BOOKING_IN_PROGRESS"));
    assert.equal(competing[1].status,409);
    assert.equal(competing[1].body.error.code,"IDEMPOTENCY_KEY_REUSED");
    assert.equal(getProviderShipmentCalls()-carrierCallsBefore,1);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM shipments WHERE order_id=?").get(input.order_id).n,1);
  } finally {releaseCarrier();setLegacyCarrierHold(null);}
  const booked=await firstBooking;
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  assert.ok(competing[0].every(r=>r.body.data.id===booked.body.data.id));
  assert.equal(getProviderShipmentCalls()-carrierCallsBefore,1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM shipments WHERE order_id=?").get(input.order_id).n,1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id=?").get(booked.body.data.id).n,1);
  const balanceAfter=sql.prepare("SELECT SUM(CASE WHEN type='debit' THEN -ABS(amount) ELSE ABS(amount) END) AS balance FROM wallet_transactions WHERE client_id='mock' AND status IN ('posted','approved')").get().balance;
  assert.equal(Math.round((balanceBefore-balanceAfter)*100),Math.round(quote.body.data.total*100));
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM tracking_events WHERE shipment_id=? AND status='booked'").get(booked.body.data.id).n,1);
  assert.notEqual(sql.prepare("SELECT expires_at FROM idempotency_keys WHERE idempotency_key=? AND endpoint='POST /v1/shipments'").get(input.order_id).expires_at,"9999-12-31 23:59:59");
  console.log("Legacy delayed carrier race (",oda?"ODA":"non-ODA","): one confirmed shipment, one invoice, one carrier submission; 7 pending retries and changed payload rejected.");
  const replay = await request("shipments", input);
  assert.equal(replay.body.data.id, booked.body.data.id);
  const conflict = await request("shipments", { ...input, description: "Different payload" });
  assert.equal(conflict.body.error.code, "IDEMPOTENCY_KEY_REUSED");
  const records = await request("billing");
  const record = records.body.data.find(r => r.shipment_id === booked.body.data.id);
  assert.equal(record.pieces, 3);
  assert.deepEqual(record.dimensions, input.dimensions);
  assert.equal(record.chargeable_weight_kg, 36);
  assert.equal(record.client_gstin, "MOCK-GSTIN");
  assert.equal(record.amount, quote.body.data.total);
  assert.equal(record.pricing.standard_freight_floor_includes_fuel, true);
  assert.deepEqual(record.line_items.map(l => [l.code,l.amount]), quote.body.data.lines.map(l => [l.code,l.amount]));
  const markup = renderToStaticMarkup(BillingBreakdown({ record }));
  for (const text of ["36 kg charged","3 boxes","MOCK-GSTIN", oda ? "750.00" : "77.40"]) assert.ok(markup.includes(text), text);
  if (!workerOnly) {
    const pdf = createInvoicePdf(record).doc.output();
    for (const text of ["MOCK-GSTIN", oda ? "1,392.40" : "507.40", oda ? "212.40" : "77.40", "50 x 40 x 30", "Recorded chargeable weight: 36 kg", "Forty Paise"]) assert.ok(pdf.includes(text), text);
    assert.ok(!pdf.includes("(Round off)"));
    const explicitSplit = createInvoicePdf({ ...record, seller_gstin: "MOCK-SUPPLIER", amount: 118,
      line_items: [{ code: "freight", label: "Freight", amount: 100 }, { code: "cgst", label: "CGST", amount: 9 }, { code: "sgst", label: "SGST", amount: 9 }] }).doc.output();
    for (const text of ["MOCK-SUPPLIER","(CGST)","(SGST)","Rs. 100.00","Rs. 118.00"]) assert.ok(explicitSplit.includes(text), text);
    assert.ok(!pdf.includes("(CGST)"));
  }
  const reconciliation = sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(record.shipment_id);
  const endpoint = "weight-reconciliation/" + reconciliation.id + "/provider-update";
  const correction = { measured_weight_kg: 60, reason: "Synthetic reweigh" };
  assert.equal((await request(endpoint, correction)).status, 403);
  const adjusted = await request(endpoint, correction, true, operatorKey);
  assert.equal(adjusted.status, 200, JSON.stringify(adjusted.body));
  const updated = (await request("billing")).body.data.find(r => r.id === record.id);
  assert.equal(updated.chargeable_weight_kg, 60);
  if (!workerOnly) {
    const repricedPdf = createInvoicePdf(updated).doc.output();
    assert.ok(repricedPdf.includes("Recorded chargeable weight: 60 kg"), "the current invoice must show the recorded revised billable weight");
    assert.ok(!repricedPdf.includes("Recorded chargeable weight: 36 kg"), "do not label old booked weight as current");
  }
  assert.equal(updated.pricing.oda, oda);
  assert.equal(updated.line_items.find(l => l.code === "carrier_risk").amount, 80);
  assert.equal(updated.amount, oda ? 1544.62 : 659.62);
  assert.equal(updated.amendments.length, 1);
  const firstWindow=sql.prepare("SELECT provider_weight_received_at, client_dispute_deadline_at FROM weight_reconciliations WHERE id=?").get(reconciliation.id);
  const toIso=(value)=>new Date(value.replace(" ","T")+"Z").toISOString();
  assert.equal(adjusted.body.data.provider_weight_received_at,toIso(firstWindow.provider_weight_received_at));
  assert.equal(adjusted.body.data.client_dispute_deadline_at,toIso(firstWindow.client_dispute_deadline_at));
  // A historic repeat must not move the first receipt or create a new window.
  sql.prepare("UPDATE weight_reconciliations SET provider_weight_received_at=?, client_dispute_deadline_at=? WHERE id=?").run("2026-11-02 12:00:00","2026-11-03 12:00:00",reconciliation.id);
  const repeated=await request(endpoint, correction, true, operatorKey);
  assert.equal(repeated.status,200,JSON.stringify(repeated.body));
  assert.equal(repeated.body.data.invoice_adjustment_amount,0);
  assert.equal(repeated.body.data.provider_weight_received_at,"2026-11-02T12:00:00.000Z");
  assert.equal(repeated.body.data.client_dispute_deadline_at,"2026-11-03T12:00:00.000Z");
  assert.equal(sql.prepare("SELECT provider_weight_received_at FROM weight_reconciliations WHERE id=?").get(reconciliation.id).provider_weight_received_at,"2026-11-02 12:00:00");
  assert.equal((await request("billing")).body.data.find(r => r.id === record.id).amendments.length, 1);
}
sql.exec("UPDATE provider_accounts SET account_name='PSSBOOKSCFT10 B2BC' WHERE id='fixture-account'");
const booksDestination = { ...address, pincode: "000001" };
const booksQuote = await request("pricing/quotes", { provider_account_id: "fixture-account",
  origin_pincode: address.pincode, destination_pincode: booksDestination.pincode,
  actual_weight_kg: 10, volumetric_weight_kg: 36, invoice_value: 1000, risk_type: "carrier",
  origin_city: address.city, destination_city: address.city, origin_state: address.state, destination_state: address.state });
assert.equal(booksQuote.status, 200, JSON.stringify(booksQuote.body));
assert.equal(booksQuote.body.data.lines.find((line) => line.code === "oda")?.amount, 500);
const booksBooking = await request("shipments", { ...payload, provider: "delhivery", provider_account_id: "fixture-account", pieces: 3,
  description: "Synthetic BooksCFT10 ODA", origin: "Mock origin", destination: "Mock destination",
  destination_address: booksDestination, order_id: "fixture-books-oda", invoice_reference: "mock-books-oda",
  pricing_quote_id: booksQuote.body.data.quote_id,
  invoice_documents: [{ name: "fixture.pdf", content_type: "application/pdf", body_base64: "JVBERi0xLjQKJSVFT0Y=" }] });
assert.equal(booksBooking.status, 201, JSON.stringify(booksBooking.body));
const booksInvoice = (await request("billing")).body.data.find((row) => row.shipment_id === booksBooking.body.data.id);
assert.equal(booksInvoice.line_items.find((line) => line.code === "oda").amount, 500);
if (!workerOnly) assert.ok(createInvoicePdf(booksInvoice).doc.output().includes("500.00"));
const historicalBooks = await createShipmentPricingQuote({ DB }, "mock", { ...payload, provider_account_id: "fixture-account" }, "legacy-reweigh", "mock", true);
assert.equal(JSON.parse(historicalBooks.client_breakdown_json).lines.find((line) => line.code === "oda").amount, 750, "pre-policy invoice retains its original ODA minimum");
const historicalBreakdown = JSON.parse(historicalBooks.client_breakdown_json);
assert.equal(historicalBreakdown.standard_freight_floor_includes_fuel, undefined);
assert.equal(historicalBreakdown.lines.filter((line) => ["freight","docket","minimum_freight"].includes(line.code)).reduce((sum, line) => sum + line.amount, 0), 350, "Historical reweigh uses original freight floor");
const reconciledBooks = sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(booksBooking.body.data.id);
const booksReweigh = await request("weight-reconciliation/" + reconciledBooks.id + "/provider-update", { measured_weight_kg: 60 }, true, operatorKey);
assert.equal(booksReweigh.status, 200, JSON.stringify(booksReweigh.body));
const amendedBooks = (await request("billing")).body.data.find((row) => row.id === booksInvoice.id);
assert.equal(amendedBooks.pricing.chargeableWeightKg, 60);
assert.equal(amendedBooks.line_items.find((line) => line.code === "oda").amount, 500);
sql.exec("UPDATE provider_accounts SET account_name='' WHERE id='fixture-account'");
const boundaryInput = { origin_pincode: address.pincode, destination_pincode: "000002", origin_city: "Delhi",
  origin_state: "Delhi", destination_city: "Delhi", destination_state: "Delhi", preview_only: true, include_insurance: false };
for (const [weight, expected] of [[20, 157], [20.01,156.92]]) {
  const result = await request("pricing/quotes", { ...boundaryInput, actual_weight_kg: weight });
  assert.equal(result.status,200);
  assert.equal(result.body.data.lines.find(l => l.code === "minimum_freight")?.amount ?? 0, expected);
}
sql.exec("UPDATE pricing_charge_rules SET value=0 WHERE code='minimum_freight'; UPDATE pricing_charge_rules SET basis='freight_plus_docket' WHERE code IN ('fuel','docket')");
const legacy = await request("pricing/quotes", { ...boundaryInput, actual_weight_kg: 20 });
assert.equal(legacy.status, 200);
assert.equal(legacy.body.data.lines.find(l => l.code === "minimum_freight")?.amount, 152);
assert.equal(legacy.body.data.lines.find(l => l.code === "fuel")?.amount, 18);
const assigned = await request("pricing/assigned");
assert.equal(assigned.status, 200);
assert.equal(assigned.body.data.charge_rules.find(l => l.code === "minimum_freight").includes_fuel, true);
const legacyBooking = await createShipmentPricingQuote({ DB }, "mock", { ...payload, dimensions: [], total_weight_kg: 20 }, "mock");
assert.equal(JSON.parse(legacyBooking.client_breakdown_json).lines.find(l => l.code === "minimum_freight")?.amount, 152);
sql.exec("UPDATE pricing_versions SET source_rate_card_id='imported'");
const imported = await request("pricing/quotes", { ...boundaryInput, actual_weight_kg: 20 });
assert.equal(imported.status, 200);
assert.equal(imported.body.data.lines.find(l => l.code === "minimum_freight"), undefined);
sql.exec("UPDATE pricing_versions SET source_rate_card_id=NULL");
sql.exec("UPDATE pricing_charge_rules SET value=450 WHERE code='minimum_freight'");
const special = await request("pricing/quotes", { ...boundaryInput, actual_weight_kg: 20 });
assert.equal(special.body.data.subtotal,450);
sql.exec(`INSERT INTO pricing_charge_rules VALUES
('mock','manual_client_charge:04:docket','Client docket','fixed',60,'freight',NULL,NULL,1,NULL,NULL,10),
('mock','manual_client_charge:04:fuel','Client fuel','percent',20,'freight_plus_docket',NULL,NULL,1,NULL,NULL,20),
('mock','manual_client_charge:04:minimum_freight','Client floor','minimum',400,'freight_plus_docket',NULL,NULL,1,NULL,NULL,60),
('mock','manual_client_charge:04:carrier_risk','Client risk','fixed',21,'invoice_value',NULL,NULL,1,NULL,NULL,80),
('mock','manual_client_charge:04:packing','Packing','fixed',10,'freight',NULL,NULL,1,NULL,NULL,100);\nINSERT INTO pricing_rate_matrix VALUES ('mock','04','N1','N1',6.5)`);
sql.exec("UPDATE provider_accounts SET account_name='PSS 04' WHERE id='fixture-account'");
const editedQuote = await request("pricing/quotes", { ...boundaryInput, provider_account_id: "fixture-account", preview_only: false, include_insurance: true, risk_type: "carrier", actual_weight_kg: 20 });
assert.equal(editedQuote.status, 200, JSON.stringify(editedQuote.body));
const manualDestination = { ...address, pincode: "000002" };
const editedShipment = await request("shipments", {
  ...payload, provider_account_id: "fixture-account", risk_type: "carrier", total_weight_kg: 20, dimensions: [], provider: "delhivery", pieces: 1,
  description: "Synthetic manual charges", origin: "Mock origin", destination: "Mock destination",
  destination_address: manualDestination, order_id: "fixture-client-charges", invoice_reference: "fixture-client-charges",
  pricing_quote_id: editedQuote.body.data.quote_id,
  invoice_documents: [{ name: "fixture.pdf", content_type: "application/pdf", body_base64: "JVBERi0xLjQKJSVFT0Y=" }],
});
assert.equal(editedShipment.status, 201, JSON.stringify(editedShipment.body));
const editedInvoice = (await request("billing")).body.data.find(row => row.shipment_id === editedShipment.body.data.id);
assert.deepEqual(editedInvoice.line_items.map(line => [line.code, line.amount]), [["freight",130],["docket",60],["fuel",38],["minimum_freight",172],["carrier_risk",21],["packing",10],["gst",77.58]]);
assert.equal(editedInvoice.amount, 508.58);
// A correctly mapped pickup adds FM across quote, booking, invoice and reweigh.
sql.exec(`
CREATE TABLE warehouses(id, client_id, provider, pincode);
INSERT INTO warehouses VALUES ('verified-coloader','mock','delhivery','000000'),('normal-pickup','mock','delhivery','000000'),('foreign-pickup','other-client','delhivery','000000');
INSERT INTO pricing_charge_rules VALUES
('mock','manual_client_charge:04:fm','First mile','per_kg',1,'chargeable_weight',50,NULL,1,NULL,'coloader_pickup',30),
('mock','manual_client_charge:04:coloader_warehouse:verified-coloader','Coloader pickup warehouse','fixed',0,'freight',NULL,NULL,0,NULL,NULL,101);
`);
const coloaderInput = {...boundaryInput, provider_account_id:"fixture-account", preview_only:false,
  include_insurance:true, risk_type:"carrier", actual_weight_kg:20, warehouse_id:"verified-coloader"};
const coloaderQuote = await request("pricing/quotes", coloaderInput);
assert.equal(coloaderQuote.status,200,JSON.stringify(coloaderQuote.body));
assert.equal(coloaderQuote.body.data.lines.find(l=>l.code==="fm").amount,50);
for (const warehouse_id of [undefined,"normal-pickup","foreign-pickup"]) {
  const normal = await request("pricing/quotes",{...coloaderInput,warehouse_id,coloader_pickup:true});
  assert.equal(normal.status,200,JSON.stringify(normal.body));
  assert.equal(normal.body.data.lines.some(l=>l.code==="fm"),false);
}
sql.exec("UPDATE pricing_charge_rules SET condition='all_coloader_pickups' WHERE version_id='mock' AND code='manual_client_charge:04:fm'");
for(const warehouse_id of [undefined,"normal-pickup","verified-coloader"]){
  const all=await request("pricing/quotes",{...coloaderInput,warehouse_id,coloader_pickup:false});
  assert.equal(all.status,200,JSON.stringify(all.body));
  assert.deepEqual(all.body.data.lines.filter(l=>l.code==="fm").map(l=>l.amount),[50]);
}
sql.exec("UPDATE pricing_charge_rules SET condition='coloader_pickup' WHERE version_id='mock' AND code='manual_client_charge:04:fm'");
const coloaderBooking = {...payload, provider_account_id:"fixture-account", risk_type:"carrier", total_weight_kg:20, dimensions:[],
  provider:"delhivery", pieces:1, description:"Synthetic coloader pickup",origin:"Mock origin",destination:"Mock destination",
  destination_address:manualDestination, order_id:"fixture-coloader", invoice_reference:"fixture-coloader", warehouse_id:"verified-coloader",
  pricing_quote_id:coloaderQuote.body.data.quote_id,
  invoice_documents:[{name:"fixture.pdf",content_type:"application/pdf",body_base64:"JVBERi0xLjQKJSVFT0Y="}]};
const wrongPickup = await request("shipments",{...coloaderBooking,warehouse_id:"normal-pickup"});
assert.equal(wrongPickup.body.error.code,"PRICING_QUOTE_STALE");
const coloaderBooked = await request("shipments",coloaderBooking);
assert.equal(coloaderBooked.status,201,JSON.stringify(coloaderBooked.body));
const coloaderInvoice = (await request("billing")).body.data.find(row=>row.shipment_id===coloaderBooked.body.data.id);
assert.equal(coloaderInvoice.amount,coloaderQuote.body.data.total);
assert.equal(coloaderInvoice.line_items.find(l=>l.code==="fm").amount,50);
if (!workerOnly) assert.ok(createInvoicePdf(coloaderInvoice).doc.output().includes("First mile"));
sql.exec("DELETE FROM warehouses WHERE id='verified-coloader'");
const coloaderRecon = sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(coloaderBooked.body.data.id);
const coloaderReweigh = await request("weight-reconciliation/"+coloaderRecon.id+"/provider-update",
  {measured_weight_kg:60,reason:"Synthetic coloader reweigh"},true,operatorKey);
assert.equal(coloaderReweigh.status,200,JSON.stringify(coloaderReweigh.body));
const adjustedColoaderInvoice = (await request("billing")).body.data.find(row=>row.id===coloaderInvoice.id);
assert.equal(adjustedColoaderInvoice.line_items.find(l=>l.code==="fm").amount,60);
// A destination-only tariff must not charge pickup ODA and must preserve
// the original side classification when a confirmed booking is reweighed.
sql.exec(`
INSERT INTO delhivery_b2b_pincode_zones VALUES ('000000','Delhi','Delhi',1);
INSERT INTO pricing_charge_rules VALUES
('mock','manual_client_charge:04:oda','Destination ODA','per_kg',3,'chargeable_weight',750,NULL,1,'*','oda_destination_only',40),
('mock','manual_client_charge:04:to_pay_fee','To Pay','fixed',100,'freight',NULL,NULL,1,NULL,'to_pay_only',100),
('mock','manual_client_charge:04:cod_fee','COD','fixed',80,'freight',NULL,NULL,1,NULL,'cod_only',101),
('mock','manual_client_charge:04:csd_army_delivery','CSD / Army','fixed',750,'freight',NULL,NULL,1,NULL,'csd_army_only',102),
('mock','manual_client_charge:04:mall_delivery','Mall not billed','fixed',0,'freight',NULL,NULL,0,NULL,'mall_only',103);
`);
const scopedBase={...boundaryInput,provider_account_id:"fixture-account",preview_only:false,include_insurance:true,risk_type:"carrier",actual_weight_kg:20};
const pickupOnly = await request("pricing/quotes",{...scopedBase,payment_mode:"to_pay",delivery_service:"mall"});
assert.equal(pickupOnly.status,200,JSON.stringify(pickupOnly.body));
assert.equal(pickupOnly.body.data.lines.find(l=>l.code==="to_pay_fee").amount,100);
assert.equal(pickupOnly.body.data.lines.some(l=>["oda","cod_fee","csd_army_delivery","mall_delivery"].includes(l.code)),false);
const scopedDestination={...address,pincode:"000001"};
const destinationOnly = await request("pricing/quotes",{...scopedBase,destination_pincode:scopedDestination.pincode,delivery_service:"csd_army"});
assert.equal(destinationOnly.status,200,JSON.stringify(destinationOnly.body));
assert.equal(destinationOnly.body.data.lines.find(l=>l.code==="oda").amount,750);
assert.equal(destinationOnly.body.data.lines.find(l=>l.code==="csd_army_delivery").amount,750);
const scopedBooked = await request("shipments",{...coloaderBooking,warehouse_id:undefined,destination_address:scopedDestination,
  order_id:"fixture-destination-oda",invoice_reference:"fixture-destination-oda",delivery_service:"csd_army",pricing_quote_id:destinationOnly.body.data.quote_id});
assert.equal(scopedBooked.status,201,JSON.stringify(scopedBooked.body));
const scopedInvoice=(await request("billing")).body.data.find(row=>row.shipment_id===scopedBooked.body.data.id);
assert.equal(scopedInvoice.amount,destinationOnly.body.data.total);
assert.equal(scopedInvoice.line_items.find(l=>l.code==="oda").amount,750);
const scopedReconciliation = sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(scopedBooked.body.data.id);
const scopedReweigh=await request("weight-reconciliation/"+scopedReconciliation.id+"/provider-update",{measured_weight_kg:60,reason:"Synthetic destination ODA reweigh"},true,operatorKey);
assert.equal(scopedReweigh.status,200,JSON.stringify(scopedReweigh.body));
const scopedAdjusted=(await request("billing")).body.data.find(row=>row.id===scopedInvoice.id);
assert.equal(scopedAdjusted.line_items.find(l=>l.code==="oda").amount,750);
assert.equal(scopedAdjusted.line_items.find(l=>l.code==="csd_army_delivery").amount,750);
// The real bulk form's shared fields must drive both quote and booking.
sql.exec("INSERT INTO wallet_transactions (id,client_id,type,amount,status) VALUES ('bulk-fixture-funds','mock','credit',10000,'posted')");
for (const mode of ["COD", "Prepaid"]) {
  // Bulk rows own their consignor address; a single-form warehouse must never be
  // inherited into their commercial fields or quote/booking. The Worker resolves
  // pickup from the row's exact address; a prior coloader fixture is irrelevant.
  const commercial = workerOnly
    ? { payment_mode: mode, cod_amount: mode === "COD" ? 72.5 : undefined }
    : bulkCommercialFields(makeBulkRows([["payment_mode","cod_amount"],[mode,"72.50"]])[0]);
  assert.equal(commercial.payment_mode, mode);
  assert.equal(Object.hasOwn(commercial,"warehouse_id"),false,"bulk adapter must omit unrelated warehouse");
  assert.equal(commercial.cod_amount, mode === "COD" ? 72.5 : undefined);
  const quote = await request("pricing/quotes", {...scopedBase, ...commercial});
  assert.equal(quote.status,200,JSON.stringify(quote.body));
  assert.equal(quote.body.data.lines.find(l=>l.code==="cod_fee")?.amount, mode === "COD" ? 80 : undefined);
  assert.equal(quote.body.data.lines.some(l=>l.code==="fm"),false);
  const order = "bulk-fixture-" + mode;
  const {warehouse_id:priorWarehouse,...bulkBooking}=coloaderBooking;
  assert.equal(priorWarehouse,"verified-coloader");
  const booking = await request("shipments",{...bulkBooking,...commercial, order_id:order,invoice_reference:order,pricing_quote_id:quote.body.data.quote_id});
  assert.equal(booking.status,201,JSON.stringify(booking.body));
  const bill=(await request("billing")).body.data.find(row=>row.shipment_id===booking.body.data.id);
  assert.equal(bill.amount,quote.body.data.total);
  assert.equal(bill.line_items.find(l=>l.code==="cod_fee")?.amount,mode === "COD" ? 80 : undefined);
  assert.equal(bill.line_items.some(l=>l.code==="fm"),false);
}
const creditTarget = sql.prepare("SELECT id, shipment_id FROM weight_reconciliations WHERE shipment_id=?").get(editedInvoice.shipment_id);
sql.prepare("INSERT INTO weight_reconciliation_tickets (id,reconciliation_id,shipment_id,client_id,status) VALUES (?,?,?,'mock','open')").run("credit-ticket",creditTarget.id,creditTarget.shipment_id);
const resolveUrl = "weight-reconciliation/" + creditTarget.id + "/resolve";
const resolveCredit = (amount) => request(resolveUrl,{measured_weight_kg:20,client_credit_amount:amount,reason:"Synthetic approved credit"},true,operatorKey);
for (const credit of [editedInvoice.amount + 0.01, 1.001]) {
  const rejected = await resolveCredit(credit);
  assert.equal(rejected.status,400,JSON.stringify(rejected.body));
}
assert.equal(sql.prepare("SELECT amount FROM billing_records WHERE id=?").get(editedInvoice.id).amount,editedInvoice.amount);
assert.equal(sql.prepare("SELECT status FROM weight_reconciliation_tickets WHERE id='credit-ticket'").get().status,"open");
const attempts = await Promise.all([resolveCredit(editedInvoice.amount),resolveCredit(editedInvoice.amount)]);
assert.deepEqual(attempts.map(item=>item.status).sort(),[200,409],JSON.stringify(attempts));
const adjusted = (await request("billing")).body.data.find(row=>row.id===editedInvoice.id);
assert.equal(adjusted.amount,0);
assert.equal(adjusted.pricing.subtotal,editedInvoice.pricing.subtotal);
assert.equal(adjusted.line_items.reduce((total,line)=>total+Math.round(line.amount*100),0),0);
assert.equal(adjusted.line_items.find(line=>line.code==="gst").amount,77.58);
const credits=sql.prepare("SELECT amount FROM wallet_transactions WHERE reference=?").all("WEIGHT-CREDIT-"+creditTarget.shipment_id);
assert.deepEqual(credits.map(tx=>tx.amount),[editedInvoice.amount]);
assert.equal((await request("weight-reconciliation/"+creditTarget.id+"/provider-update",{measured_weight_kg:60},true,operatorKey)).status,409);
sql.exec(`INSERT INTO wallet_transactions (id,client_id,type,amount,balance_after,status,created_at)
  VALUES ('tie-a','mock','credit',100,100,'posted','2099-01-01'),('tie-z','mock','debit',30,70,'posted','2099-01-01')`);
const wallet = await request("wallet");
assert.equal(wallet.status,200,JSON.stringify(wallet.body));
assert.deepEqual(wallet.body.data.slice(0,2).map(tx=>tx.id),["tie-z","tie-a"]);
assert.equal(wallet.body.data[0].balance_after,70);
// An isolate may run a bootstrap hundreds of times per day. Booking and
// wallet reads must not scan all historical wallet rows to rebuild links.
assert.equal(preparedQueries.filter(query =>
  /INSERT OR IGNORE INTO wallet_transaction_shipment_links[\s\S]*FROM wallet_transactions w/.test(query)
).length, 0, "normal Worker requests must not replay the historical link migration");
const historicalShipment = sql.prepare("SELECT id,lr_number FROM shipments WHERE id=?").get(editedInvoice.shipment_id);
assert.ok(historicalShipment?.lr_number);
sql.prepare("INSERT INTO wallet_transactions (id,client_id,type,amount,reference,balance_after,status,created_at) VALUES ('legacy-wallet-fixture','mock','debit',10,?,60,'posted','2099-01-02')").run("SHIPMENT-" + historicalShipment.id);
const olderLink = (await request("wallet")).body.data.find(tx => tx.id === "legacy-wallet-fixture");
assert.equal(olderLink.reference, "Shipment · " + historicalShipment.lr_number);
assert.equal(sql.prepare("SELECT COUNT(*) AS total FROM wallet_transaction_shipment_links WHERE wallet_transaction_id='legacy-wallet-fixture'").get().total, 0);
assert.ok(sql.prepare("SELECT shipment_id FROM wallet_transaction_shipment_links WHERE wallet_transaction_id=?").get("wallet-" + historicalShipment.id));
// IST December 10 starts on December 9 at 18:30 UTC. Exercise
// both stored timestamp formats and ensure next-day midnight is excluded.
const insertBillingDate = sql.prepare("INSERT INTO billing_records (id,client_id,invoice_number,amount,status,created_at) VALUES (?,'mock',?,20,'paid',?)");
for (const [name, timestamp] of [
  ["before", "2098-12-09 18:29:59"],
  ["start", "2098-12-09 18:30:00"],
  ["last", "2098-12-10T18:29:59.999Z"],
  ["after", "2098-12-10T18:30:00.000Z"],
]) insertBillingDate.run("range-" + name, "FIXTURE-" + name, timestamp);
const exactBounds = { start_at: "2098-12-09T18:30:00.000Z", end_before: "2098-12-10T18:30:00.000Z" };
const exact = await request("billing?" + new URLSearchParams(exactBounds));
assert.equal(exact.status, 200, JSON.stringify(exact.body));
assert.deepEqual(exact.body.data.map(row => row.id), ["range-last", "range-start"]);
assert.deepEqual(exact.body.applied_range, exactBounds);
const page = await request("billing?" + new URLSearchParams({ ...exactBounds, limit: "1" }));
assert.equal(page.body.pagination.total, 2);
assert.equal(page.body.pagination.has_more, true);
assert.deepEqual(page.body.applied_range, exactBounds);
assert.equal((await request("billing?start_at=invalid")).status, 400);
assert.equal((await request("billing?" + new URLSearchParams({ start_at: exactBounds.end_before, end_before: exactBounds.start_at }))).status, 400);
const legacyDate = await request("billing?start_date=2098-12-10&end_date=2098-12-10");
assert.deepEqual(legacyDate.body.data.map(row => row.id), ["range-after", "range-last"]);
const invalid = await request("pricing/quotes", { origin_pincode: "bad" });
assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
console.log("Synthetic HTTP quote, booking, billing, weight correction and retry checks passed." + (workerOnly ? "" : " Client PDF checks passed."));


sql.exec("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('volumetric-fixture-funds','mock','credit',50000,'posted')");
sql.exec("UPDATE pricing_versions SET volumetric_divisor=4200");
sql.exec("INSERT INTO pricing_charge_rules VALUES ('mock','manual_client_charge:PSS%20CUSTOM%20B2BC:volumetric_divisor','Reviewed divisor','fixed',3600,'freight',NULL,NULL,0,NULL,NULL,0)");
sql.exec("INSERT INTO pricing_charge_rules VALUES ('mock','manual_client_charge:PSSBOOKSCFT10%20B2BC:volumetric_divisor','Reviewed divisor','fixed',2832,'freight',NULL,NULL,0,NULL,NULL,0)");
const panelRequest=(path,body)=>request(path,body,true,"panel-fixture");
const apiWeight=await request("pricing/quotes",{...scopedBase,provider_account_id:"fixture-ten",actual_weight_kg:20,dimensions:[{length:100,width:50,height:50,quantity:1}],volumetric_weight_kg:50,preview_only:true});
assert.equal(apiWeight.status,200,JSON.stringify(apiWeight.body));
assert.equal(apiWeight.body.data.chargeableWeightKg,50);
assert.equal(apiWeight.body.data.volumetric_divisor,undefined);
for (const [providerAccount, divisor] of [["fixture-six",4500],["fixture-ten",2832],["fixture-custom",3600],["fixture-inherited",4200],["fixture-books",2832]]) {
  const groups = [{length:100,width:50,height:50,quantity:2}, {length:20,breadth:30,height:40,box_count:1}];
  const volume = 524000/divisor;
  for (const [mode, actual, dimensions, suppliedWeight, expectedVolume] of [
    ["volume-wins",20,groups,104.8,volume],
    ["actual-wins",200,groups,104.8,volume],
    ["small",5,[{length:30,width:30,height:30,quantity:1}],99,27000/divisor],
  ].filter(([mode])=>providerAccount==="fixture-six" || providerAccount==="fixture-ten" || providerAccount==="fixture-books" || mode==="volume-wins")) {
    const upstream = { ...scopedBase, provider_account_id:providerAccount, actual_weight_kg:actual,
      dimensions, volumetric_weight_kg:suppliedWeight, risk_type:"carrier" };
    const preview=await panelRequest("pricing/quotes",{...upstream,preview_only:true});
    const quote=await panelRequest("pricing/quotes",upstream);
    for (const result of [preview,quote]) {
      assert.equal(result.status,200,JSON.stringify(result.body));
      const rate=result.body.data;
      assert.equal(rate.volumetric_divisor,divisor);
      assert.ok(Math.abs(rate.volumetric_weight_kg-expectedVolume)<1e-9);
      assert.ok(Math.abs(rate.chargeableWeightKg-Math.max(20,actual,expectedVolume))<1e-9);
    }
    assert.equal(preview.body.data.total,quote.body.data.total);
    const id="volumetric-"+providerAccount+"-"+mode;
    const booked=await panelRequest("shipments",{...coloaderBooking,
      order_id:id, invoice_reference:id, provider_account_id:providerAccount, warehouse_id:undefined,
      total_weight_kg:actual, dimensions, pieces:dimensions.length?3:1, length:undefined,width:undefined,height:undefined,
      volumetric_weight_kg:suppliedWeight, risk_type:"carrier", pricing_quote_id:quote.body.data.quote_id});
    assert.equal(booked.status,201,JSON.stringify(booked.body));
    const snapshot=sql.prepare("SELECT chargeable_weight_kg, client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(booked.body.data.id);
    assert.ok(Math.abs(snapshot.chargeable_weight_kg-quote.body.data.chargeableWeightKg)<1e-9);
    assert.equal(JSON.parse(snapshot.client_breakdown_json).total,quote.body.data.total);
    if(mode==="small") assert.equal(snapshot.chargeable_weight_kg,20);
    const reconciliationRow = sql.prepare("SELECT declared_volumetric_weight_kg, initial_billable_weight_kg FROM weight_reconciliations WHERE shipment_id=?").get(booked.body.data.id);
    assert.ok(Math.abs(reconciliationRow.declared_volumetric_weight_kg-expectedVolume)<1e-9,
      `Booked reconciliation must use ${providerAccount} divisor ${divisor}, not the supplied weight ${suppliedWeight}; actual ${reconciliationRow.declared_volumetric_weight_kg}`);
    assert.ok(Math.abs(reconciliationRow.initial_billable_weight_kg-Math.max(20,actual,expectedVolume))<1e-9);
    // Simulate a historical record created before the fix, retaining the original pricing snapshot.
    sql.prepare("UPDATE weight_reconciliations SET declared_volumetric_weight_kg=? WHERE shipment_id=?").run(suppliedWeight,booked.body.data.id);
    const report=await panelRequest("weight-reconciliation");
    assert.equal(report.status,200,JSON.stringify(report.body));
    const reported=report.body.data.find(row=>row.shipment_id===booked.body.data.id);
    assert.ok(Math.abs(reported.declared_volumetric_weight_kg-expectedVolume)<1e-9);
    assert.equal(reported.original_client_breakdown_json,undefined);
    assert.equal(sql.prepare("SELECT declared_volumetric_weight_kg FROM weight_reconciliations WHERE shipment_id=?").get(booked.body.data.id).declared_volumetric_weight_kg,suppliedWeight);

    if(mode==="small"){
      const recon=sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(booked.body.data.id);
      const verified=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:4,courier_billed_weight_kg:4,reason:"Lighter carrier report for contracted 20kg"},true,operatorKey);
      assert.equal(verified.status,200,JSON.stringify(verified.body));
      assert.equal(verified.body.data.billable_weight_kg,20);
      assert.equal(verified.body.data.invoice_adjustment_amount,0);
      assert.equal(sql.prepare("SELECT weight_override_kg FROM shipments WHERE id=?").get(booked.body.data.id).weight_override_kg,20);
      assert.equal(sql.prepare("SELECT chargeable_weight_kg FROM pricing_shipment_snapshots WHERE shipment_id=?").get(booked.body.data.id).chargeable_weight_kg,20);
    }
    if (mode==="volume-wins" && (providerAccount==="fixture-six" || providerAccount==="fixture-ten" || providerAccount==="fixture-books")) {
      const recon=sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(booked.body.data.id);
      const adjusted=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:40,reason:"Synthetic volumetric reweigh"},true,operatorKey);
      assert.equal(adjusted.status,200,JSON.stringify(adjusted.body));
      const invoice=(await request("billing")).body.data.find(row=>row.shipment_id===booked.body.data.id);
      assert.equal(invoice.amount,quote.body.data.total);
      assert.ok(Math.abs(adjusted.body.data.billable_weight_kg-quote.body.data.chargeableWeightKg)<1e-9);
      assert.ok(Math.abs(sql.prepare("SELECT weight_override_kg FROM shipments WHERE id=?").get(booked.body.data.id).weight_override_kg-quote.body.data.chargeableWeightKg)<1e-9);
    }
  }
}
console.log("Verified signed-in B2B rate/booking parity across named, scoped, and inherited divisors; API-key behavior unchanged.");
{
  // Use the exact shared Employee form request builder at the Worker HTTP boundary.
  const employeeRequest=(path,body)=>request(path,body,true,"employee-fixture");
  const doc=new File(["%PDF-1.4\n%%EOF"],"invoice.pdf",{type:"application/pdf"});
  const party={address:"Synthetic address",city:"Delhi",state:"Delhi",pincode:"000000",phone:"0000000000"};
  const input={clientName:"Synthetic client",providerAccountId:"fixture-ten",invoiceReference:"EMP-ORDER-01",
    consignor:"Mock",consignee:"Mock",consignorAddress:party,consigneeAddress:{...party,pincode:"000002"},
    origin:"Mock origin",destination:"Mock destination",description:"Synthetic goods",weight:"20",pieces:"2",value:"1500",
    invoices:[doc],dimensionMode:"individual",dimensions:[{length:"100",width:"50",height:"50"},{length:"20",width:"30",height:"40"}],
    riskType:"owner",paymentMode:"prepaid",appointmentDelivery:false,csdArmyMall:false,ewayNumber:"",ewayDocument:null};
  for(const bad of ["", "0","1.5","1e309","10001","-1"]) assert.equal(validPieceCount(bad),0);
  assert.equal(validPieceCount("10000"),10000);
  assert.match(validateEmployeeBooking({...input,invoiceReference:""}),/invoice reference/);
  assert.match(validateEmployeeBooking({...input,invoices:[]}),/invoice/);
  assert.match(validateEmployeeBooking({...input,value:"50000"}),/E-Way Bill/);
  assert.match(validateEmployeeBooking({...input,pieces:"3"}),/dimensions/);
  const quote=await employeeRequest("pricing/quotes",buildEmployeeQuotePayload("mock",input));
  assert.equal(quote.status,200,JSON.stringify(quote.body));
  const review={...input,quote:quote.body.data,attemptId:"test-employee-booking"};
  const payload=await buildEmployeeBookingPayload("mock",review);
  assert.equal(payload.description,input.description);
  assert.equal(payload.provider_account_id,"fixture-ten");
  assert.equal(payload.invoice_documents.length,1);
  await assert.rejects(buildEmployeeBookingPayload("unassigned-client",review),/quote does not match/);
  await assert.rejects(buildEmployeeBookingPayload("mock",{...review,invoices:[new File(["not PDF"],"invoice.pdf",{type:"application/pdf"})]}),/Invalid document content/);
  const missingRef=await employeeRequest("shipments",{...payload,order_id:undefined,invoice_reference:undefined});
  assert.equal(missingRef.body.error.code,"ORDER_ID_REQUIRED");
  const missingDoc=await employeeRequest("shipments",{...payload,invoice_documents:undefined});
  assert.equal(missingDoc.body.error.code,"INVOICE_DOCUMENT_REQUIRED");
  assert.equal((await employeeRequest("pricing/quotes",{...buildEmployeeQuotePayload("mock",input),client_id:"unassigned-client"})).status,403);
  assert.equal((await employeeRequest("shipments",{...payload,client_id:"unassigned-client"})).status,403);
  // Empty out only the synthetic test wallet. No provider call is allowed
  // for a client/API request, even if it asks to book on credit.
  const creditBalance=()=>Number(sql.prepare("SELECT COALESCE(SUM(CASE WHEN type='debit' THEN -ABS(amount) ELSE ABS(amount) END),0) AS balance FROM wallet_transactions WHERE client_id='mock' AND status IN ('posted','approved')").get().balance.toFixed(2));
  const openingBalance=creditBalance();
  sql.prepare("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('synthetic-credit-drain','mock','debit',?,'posted')").run(openingBalance);
  assert.ok(Math.abs(creditBalance())<0.001);
  const ledgerCount=()=>sql.prepare("SELECT COUNT(*) AS n FROM wallet_transactions").get().n;
  const ledgerBefore=ledgerCount();
  const callsBefore=getProviderShipmentCalls();
  const forged={...payload,pricing_quote_id:undefined,order_id:"CLIENT-CREDIT-FORGE",invoice_reference:"CLIENT-CREDIT-FORGE",billing_settlement_mode:"credit",is_credit:true};
  for (const credential of ["panel-fixture",key]) {
    const denied=await request("shipments",forged,true,credential);
    assert.equal(denied.status,409,JSON.stringify(denied.body));assert.equal(denied.body.error.code,"INSUFFICIENT_WALLET_BALANCE");
  }
  assert.equal(getProviderShipmentCalls(),callsBefore);
  const booked=await employeeRequest("shipments",payload);
  assert.equal(booked.status,201,JSON.stringify(booked.body));
  assert.equal(sql.prepare("SELECT COUNT(*) AS count FROM shipment_documents WHERE shipment_id=?").get(booked.body.data.id).count,1);
  assert.equal((await employeeRequest("shipments",payload)).body.data.id,booked.body.data.id);
  assert.equal(getProviderShipmentCalls(),callsBefore+1);
  const high={...input,invoiceReference:"EMP-ORDER-02",value:"50000",ewayNumber:"123456789012",ewayDocument:new File(["%PDF-1.4\n%%EOF"],"eway.pdf",{type:"application/pdf"})};
  const highQuote=await employeeRequest("pricing/quotes",buildEmployeeQuotePayload("mock",high));
  assert.equal(highQuote.status,200,JSON.stringify(highQuote.body));
  const highPayload=await buildEmployeeBookingPayload("mock",{...high,quote:highQuote.body.data,attemptId:"test-employee-high"});
  const highBooked=await request("shipments",highPayload,true,"master-fixture");
  assert.equal(highBooked.status,201,JSON.stringify(highBooked.body));
  assert.equal(sql.prepare("SELECT COUNT(*) AS count FROM shipment_documents WHERE shipment_id=?").get(highBooked.body.data.id).count,2);
  const invoiceFor=(shipment)=>sql.prepare("SELECT * FROM billing_records WHERE shipment_id=?").get(shipment);
  const sumItems=(shipment)=>Number(sql.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM billing_line_items WHERE shipment_id=?").get(shipment).total.toFixed(2));
  for(const result of [booked,highBooked]){
    const ship=result.body.data.id;
    assert.equal(result.body.data.billing_settlement_mode,"credit");
    const invoice=invoiceFor(ship);
    assert.equal(invoice.status,"pending");assert.equal(invoice.paid_at,null);assert.ok(invoice.amount>0);
    assert.equal(sumItems(ship),invoice.amount);
    const saved=sql.prepare("SELECT original_client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(ship);
    assert.equal(JSON.parse(saved.original_client_breakdown_json).billing_settlement_mode,"credit");
    assert.equal((await completeShipmentBilling({DB},"mock",ship)).alreadyCompleted,true);
  }
  assert.equal(ledgerCount(),ledgerBefore);assert.ok(Math.abs(creditBalance())<0.001);
  const ship=booked.body.data.id;
  const recon=sql.prepare("SELECT * FROM weight_reconciliations WHERE shipment_id=?").get(ship);
  const oldAmount=invoiceFor(ship).amount;
  const reweigh=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:400, reason:"Synthetic credit reweigh"},true,operatorKey);
  assert.equal(reweigh.status,200,JSON.stringify(reweigh.body));assert.ok(invoiceFor(ship).amount>oldAmount);assert.equal(sumItems(ship),invoiceFor(ship).amount);
  assert.equal(ledgerCount(),ledgerBefore);assert.ok(Math.abs(creditBalance())<0.001);
  sql.prepare("INSERT INTO weight_reconciliation_tickets(id,reconciliation_id,shipment_id,client_id,status) VALUES ('synthetic-credit-invoice-ticket',?,?,'mock','open')").run(recon.id,ship);
  const increased=invoiceFor(ship).amount;
  const credited=await request("weight-reconciliation/"+recon.id+"/resolve",{measured_weight_kg:400,client_credit_amount:50,reason:"Synthetic invoice credit"},true,operatorKey);
  assert.equal(credited.status,200,JSON.stringify(credited.body));assert.equal(invoiceFor(ship).amount,Number((increased-50).toFixed(2)));assert.equal(sumItems(ship),invoiceFor(ship).amount);
  assert.equal(ledgerCount(),ledgerBefore);assert.ok(Math.abs(creditBalance())<0.001);
  // Existing billing route exposes real pending invoices, not fabricated paid receipts.
  const visible=await request("billing",undefined,true,"panel-fixture");
  assert.equal(visible.status,200,JSON.stringify(visible.body));
  const visibleCredit=visible.body.data.find(row=>row.shipment_id===ship);
  assert.ok(visibleCredit);assert.equal(visibleCredit.status,"pending");
  const masterShipment=highBooked.body.data.id;
  const snapshot=JSON.parse(sql.prepare("SELECT client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(masterShipment).client_breakdown_json);
  const previousFreight=snapshot.lines.find(row=>row.code==="freight").amount;
  const previousTotal=invoiceFor(masterShipment).amount;
  const override=await request("pricing/overrides",{shipment_id:masterShipment,component_code:"freight",new_amount:previousFreight+25,reason:"Synthetic credit invoice override",order_id:"credit-override-1"},true,"master-fixture");
  assert.equal(override.status,200,JSON.stringify(override.body));assert.ok(invoiceFor(masterShipment).amount>previousTotal,JSON.stringify({previousTotal,previousFreight,subtotal:snapshot.subtotal,gst:snapshot.gst,newAmount:invoiceFor(masterShipment).amount,result:override.body}));
  assert.equal(sumItems(masterShipment),invoiceFor(masterShipment).amount);assert.equal(ledgerCount(),ledgerBefore);
  const overriddenAmount=invoiceFor(masterShipment).amount;
  const overriddenBreakdown=sql.prepare("SELECT client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(masterShipment).client_breakdown_json;
  const overriddenRecon=sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(masterShipment);
  const overriddenWeight=await request("weight-reconciliation/"+overriddenRecon.id+"/provider-update",{measured_weight_kg:1000,courier_billed_weight_kg:1000,reason:"Weight report after manual component override"},true,operatorKey);
  assert.equal(overriddenWeight.status,200,JSON.stringify(overriddenWeight.body));
  assert.equal(overriddenWeight.body.data.invoice_adjustment_amount,0);
  assert.equal(overriddenWeight.body.data.invoice_review_required,true);
  assert.equal(invoiceFor(masterShipment).amount,overriddenAmount);
  assert.equal(sql.prepare("SELECT client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(masterShipment).client_breakdown_json,overriddenBreakdown);
  assert.equal(ledgerCount(),ledgerBefore);
  const blockedVoid=await request("billing/"+invoiceFor(masterShipment).id,{status:"void"},true,"master-fixture","PATCH");
  assert.equal(blockedVoid.status,409,JSON.stringify(blockedVoid.body));
  assert.equal(invoiceFor(masterShipment).status,"pending");
  const blockedApproval=await request("billing/"+invoiceFor(masterShipment).id,{status:"approved",order_id:"credit-approval-test"},true,"master-fixture","PATCH");
  assert.equal(blockedApproval.status,409,JSON.stringify(blockedApproval.body));
  assert.equal(invoiceFor(masterShipment).status,"pending");
  assert.equal(ledgerCount(),ledgerBefore);
  // Cleared receipts are explicit, restricted, immutable, and not wallet funding.
  const settlementInvoice=invoiceFor(ship);
  const settlePath="billing/"+settlementInvoice.id+"/credit-receipt";
  const receipt={client_id:"mock",invoice_number:settlementInvoice.invoice_number,amount_paise:Math.round(settlementInvoice.amount*100),payment_reference:"QA-SYNTHETIC-112233",received_on:"2025-01-01",evidence_locator:"QA bank statement line 1",independently_verified:true,order_id:"settle-fixture-1"};
  assert.equal((await request(settlePath,receipt,true,"finance-fixture")).status,503);
  assert.equal((await request(settlePath,undefined,true,"finance-fixture")).body.data.enabled,false);
  receiptEnabled=true;
  for(const actor of ["panel-fixture","employee-fixture",operatorKey]) assert.equal((await request(settlePath,receipt,true,actor)).status,403);
  assert.equal((await request(settlePath,receipt,true,"other-finance-fixture")).status,404);
  assert.equal((await request(settlePath,{...receipt,client_id:"other"},true,"finance-fixture")).status,400);
  assert.equal((await request(settlePath,{...receipt,invoice_number:"WRONG"},true,"finance-fixture")).status,400);
  assert.equal((await request(settlePath,{...receipt,independently_verified:false},true,"finance-fixture")).status,400);
  for(const amount of [receipt.amount_paise-1,receipt.amount_paise+1]) assert.equal((await request(settlePath,{...receipt,amount_paise:amount},true,"finance-fixture")).status,409);
  assert.equal((await request("billing/"+settlementInvoice.id,{status:"paid"},true,"master-fixture","PATCH")).status,409);
  const clears=await Promise.all([request(settlePath,receipt,true,"finance-fixture"),request(settlePath,receipt,true,"finance-fixture")]);
  assert.deepEqual(clears.map(x=>x.status).sort(),[200,201],JSON.stringify(clears));
  assert.equal(clears[0].body.data.id,clears[1].body.data.id);
  assert.equal(invoiceFor(ship).status,"paid");
  assert.equal(invoiceFor(ship).paid_at,receipt.received_on);
  assert.equal((await request(settlePath,undefined,true,"finance-fixture")).body.data.receipt.reference,receipt.payment_reference);
  assert.equal(sql.prepare("SELECT count(*) AS count FROM credit_invoice_receipts").get().count,1);
  assert.equal((await request(settlePath,{...receipt,evidence_locator:"changed statement"},true,"finance-fixture")).status,409);
  const dupTarget=invoiceFor(masterShipment);
  const dup=await request("billing/"+dupTarget.id+"/credit-receipt",{...receipt,invoice_number:dupTarget.invoice_number,amount_paise:Math.round(dupTarget.amount*100),order_id:"settle-fixture-2"},true,"finance-fixture");
  assert.equal(dup.status,409,JSON.stringify(dup.body));assert.equal(invoiceFor(masterShipment).status,"pending");
  assert.throws(()=>sql.prepare("UPDATE credit_invoice_receipts SET reference='TAMPERED'").run(),/CREDIT_RECEIPT_IMMUTABLE/);
  assert.throws(()=>sql.prepare("DELETE FROM credit_invoice_receipts").run(),/CREDIT_RECEIPT_IMMUTABLE/);
  assert.throws(()=>sql.prepare("UPDATE billing_records SET amount=amount+1 WHERE id=?").run(settlementInvoice.id),/CREDIT_RECEIPT_FINANCE_REVIEW_REQUIRED/);
  assert.equal((await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:450,reason:"Synthetic settled reweigh"},true,operatorKey)).status,409);
  const paidOverride=await request("pricing/overrides",{shipment_id:ship,component_code:"freight",new_amount:300,reason:"Synthetic settled override",order_id:"settled-credit-override"},true,"master-fixture");
  assert.equal(paidOverride.status,409,JSON.stringify(paidOverride.body));
  assert.equal(ledgerCount(),ledgerBefore);
  assert.ok(Math.abs(creditBalance())<0.001);
  receiptEnabled=false;
  console.log("Credit receipt evidence, permission, disabled gate, replay race, duplicate reference, immutable and no-wallet checks passed.");

  // A pre-existing historical void record still must not be repriced.
  sql.prepare("UPDATE billing_records SET status='void' WHERE id=?").run(invoiceFor(masterShipment).id);
  const voidAmount=invoiceFor(masterShipment).amount;
  const disallowed=await request("pricing/overrides",{shipment_id:masterShipment,component_code:"freight",new_amount:previousFreight+10,reason:"Synthetic override after void",order_id:"credit-override-void"},true,"master-fixture");
  assert.equal(disallowed.status,409,JSON.stringify(disallowed.body));assert.equal(invoiceFor(masterShipment).amount,voidAmount);assert.equal(ledgerCount(),ledgerBefore);
  // Simulate an invoice line write failure after carrier confirmation. The
  // credit invoice and lines roll back together; scheduled recovery is exactly once.
  const deferredId="synthetic-credit-billing-deferred";
  const deferredJson=JSON.stringify({...snapshot,billing_settlement_mode:"credit"});
  sql.prepare("INSERT INTO shipments(id,client_id,lr_number,provider_sync_status,provider) VALUES (?,'mock',?,'confirmed','delhivery')").run(deferredId,deferredId);
  sql.prepare("INSERT INTO pricing_shipment_snapshots(shipment_id,client_id,client_breakdown_json,original_client_breakdown_json) VALUES (?,'mock',?,?)").run(deferredId,deferredJson,deferredJson);
  sql.exec("CREATE TRIGGER fail_credit_line BEFORE INSERT ON billing_line_items WHEN NEW.shipment_id='synthetic-credit-billing-deferred' BEGIN SELECT RAISE(ABORT,'synthetic credit invoice line failure'); END");
  await assert.rejects(completeShipmentBilling({DB},"mock",deferredId),/synthetic credit invoice line failure/);
  assert.equal(invoiceFor(deferredId),undefined);assert.equal(ledgerCount(),ledgerBefore);
  sql.exec("DROP TRIGGER fail_credit_line");
  await reconcileDeferredShipmentBilling({DB},"synthetic-credit");await reconcileDeferredShipmentBilling({DB},"synthetic-credit");
  assert.equal(invoiceFor(deferredId).status,"pending");assert.equal(sumItems(deferredId),invoiceFor(deferredId).amount);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id=?").get(deferredId).n,1);
  assert.equal(ledgerCount(),ledgerBefore);assert.ok(Math.abs(creditBalance())<0.001);
  // A rejected carrier booking has neither an invoice nor a wallet debit.
  const rejectInput={...payload,pricing_quote_id:undefined,order_id:"CREDIT-RETRY-01",invoice_reference:"CREDIT-RETRY-01",test_scenario:"rejected"};
  const failed=await employeeRequest("shipments",rejectInput);
  assert.equal(failed.status,502,JSON.stringify(failed.body));
  const failedId=failed.body.data.id;assert.equal(invoiceFor(failedId),undefined);
  assert.equal((await request("shipments/"+failedId+"/retry-booking",{order_id:"credit-retry-key"},true,"panel-fixture")).status,403);
  const beforeRetry=getProviderShipmentCalls();
  const retried=await employeeRequest("shipments/"+failedId+"/retry-booking",{order_id:"credit-retry-key"});
  assert.equal(retried.status,200,JSON.stringify(retried.body));assert.equal(invoiceFor(failedId).status,"pending");
  assert.equal((await employeeRequest("shipments/"+failedId+"/retry-booking",{order_id:"credit-retry-key"})).status,200);
  assert.equal(getProviderShipmentCalls(),beforeRetry+1);assert.equal(ledgerCount(),ledgerBefore);
  // Local cancellation does not invent a wallet refund; the financial record
  // remains traceable until Finance confirms carrier cancellation charges.
  const cancelled=await request("shipments/"+ship,{status:"cancelled"},true,"panel-fixture","PATCH");
  assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));assert.equal(ledgerCount(),ledgerBefore);assert.equal(invoiceFor(ship).status,"paid");
  const unpaidCancellation=await request("shipments/"+failedId,{status:"cancelled"},true,"panel-fixture","PATCH");
  assert.equal(unpaidCancellation.status,200,JSON.stringify(unpaidCancellation.body));assert.equal(invoiceFor(failedId).status,"pending");assert.equal(ledgerCount(),ledgerBefore);
  sql.prepare("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('synthetic-credit-restore','mock','credit',?,'posted')").run(openingBalance);
  console.log("Employee and Master zero-wallet credit booking, forgery rejection, credit adjustments, retry, cancellation and replay passed.");
}

{
  // No original panel-weight marker: legacy recorded measurements remain untouched.
  const legacy = sql.prepare("SELECT w.shipment_id, w.declared_volumetric_weight_kg FROM weight_reconciliations w JOIN pricing_shipment_snapshots ps ON ps.shipment_id=w.shipment_id WHERE json_extract(ps.original_client_breakdown_json,'$.billing_weight_basis') IS NULL LIMIT 1").get();
  assert.ok(legacy);
  const before = await panelRequest("weight-reconciliation");
  assert.equal(before.status,200,JSON.stringify(before.body));
  assert.equal(before.body.data.find(row=>row.shipment_id===legacy.shipment_id).declared_volumetric_weight_kg,legacy.declared_volumetric_weight_kg);
  sql.prepare("UPDATE pricing_shipment_snapshots SET original_client_breakdown_json=? WHERE shipment_id=?").run("not-json",legacy.shipment_id);
  const malformed=await panelRequest("weight-reconciliation");
  assert.equal(malformed.status,200,JSON.stringify(malformed.body));
  assert.equal(malformed.body.data.find(row=>row.shipment_id===legacy.shipment_id).declared_volumetric_weight_kg,legacy.declared_volumetric_weight_kg);
  sql.prepare("INSERT INTO weight_reconciliations(id,client_id,shipment_id,declared_volumetric_weight_kg) VALUES ('other-tenant-weight','unassigned-client','outside',99)").run();
  const scoped=await panelRequest("weight-reconciliation");
  assert.equal(scoped.status,200);
  assert.ok(!scoped.body.data.some(row=>row.id==="other-tenant-weight"));
}


{
  // More than 200 newer rows used to make this invoice impossible to find in Employee Billing.
  const insert = sql.prepare("INSERT INTO billing_records (id, client_id, shipment_id, invoice_number, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (let index = 0; index < 210; index++) insert.run(`new-history-${index}`, "mock", null, "Recent invoice", 100, "paid", "2099-02-01");
  sql.prepare("INSERT INTO shipments (id, client_id, master_awb) VALUES (?, ?, ?)").run("history-shipment", "mock", "Older_AWB%123");
  insert.run("older-history-bill", "mock", "history-shipment", "Archived invoice", 300, "paid", "2000-01-02");
  insert.run("other-history-bill", "unassigned-client", null, "Archived invoice", 300, "paid", "2000-01-02");

  const pageOne = await request("billing?limit=50");
  const pageTwo = await request("billing?limit=50&offset=50");
  assert.equal(pageOne.status, 200);
  assert.equal(pageOne.body.pagination.next_offset, 50);
  assert.equal(pageOne.body.pagination.has_more, true);
  assert.equal(pageTwo.body.pagination.offset, 50);
  assert.ok(pageTwo.body.data.every((row) => !pageOne.body.data.some((first) => first.id === row.id)));
  assert.ok(!pageOne.body.data.some((row) => row.id === "older-history-bill"));
  const find = (filters) => request("billing?" + new URLSearchParams({ limit: "50", ...filters }));
  const byAwb = await find({ billing_search: "  OLDER_AWB%123  ", billing_client: "mock" });
  assert.equal(byAwb.status, 200);
  assert.equal(byAwb.body.applied_billing_filters, true);
  assert.equal(pageOne.body.applied_billing_filters, undefined);
  assert.equal(byAwb.body.pagination.total, 1);
  assert.deepEqual(byAwb.body.data.map((row) => row.id), ["older-history-bill"]);
  assert.equal((await find({ billing_search: "older_awb_" })).body.pagination.total, 0);
  const byInvoice = await find({ billing_search: "archived invoice" });
  assert.deepEqual(byInvoice.body.data.map((row) => row.id), ["older-history-bill"]);
  const unassigned = await find({ billing_search: "archived invoice", billing_client: "unassigned-client" });
  assert.equal(unassigned.body.pagination.total, 0);
  assert.deepEqual(unassigned.body.data, []);
  assert.equal((await find({ billing_search: "x".repeat(129) })).status, 400);
  console.log("Employee billing search reaches older invoices and preserves scoped pagination.");
}
const walletBalance = () => sql.prepare("SELECT SUM(CASE WHEN type = 'debit' THEN -ABS(amount) ELSE ABS(amount) END) AS balance FROM wallet_transactions WHERE client_id='mock' AND status IN ('posted','approved')").get().balance;
{
  const shipment = "atomic-billing-fixture";
  const before = walletBalance();
  sql.prepare("INSERT INTO shipments(id,client_id,lr_number,provider_sync_status,provider) VALUES (?,'mock',?,'confirmed','delhivery')").run(shipment,shipment);
  sql.prepare("INSERT INTO pricing_shipment_snapshots(shipment_id,client_id,client_breakdown_json) VALUES (?,'mock',?)").run(shipment, JSON.stringify({total:125}));
  sql.exec("CREATE TRIGGER fail_balance BEFORE UPDATE OF balance_after ON wallet_transactions BEGIN SELECT RAISE(ABORT, 'synthetic balance failure'); END");
  await assert.rejects(completeShipmentBilling({ DB }, "mock", shipment), /synthetic balance failure/);
  sql.exec("DROP TRIGGER fail_balance");
  assert.equal(walletBalance(),before);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id=?").get(shipment).n,0);
  assert.match(sql.prepare("SELECT provider_last_error FROM shipments WHERE id=?").get(shipment).provider_last_error,/^Shipment billing deferred:/);
  await reconcileDeferredShipmentBilling({ DB },"synthetic");
  await reconcileDeferredShipmentBilling({ DB },"synthetic");
  assert.equal(walletBalance(),before-125);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id=?").get(shipment).n,1);
}
{
  const order = "concurrent-wallet-fixture";
  const before = walletBalance();
  const providerCalls = getProviderShipmentCalls();
  // Model a concurrent wallet spend after the carrier call has committed.
  sql.exec(`CREATE TRIGGER concurrent_spend AFTER UPDATE OF provider_last_error ON shipments WHEN NEW.order_id = '${order}' AND NEW.provider_last_error LIKE 'Shipment billing deferred:%' BEGIN
    INSERT OR IGNORE INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('concurrent-spend','mock','debit',${before},'posted');
  END`);
  const input = {...coloaderBooking,warehouse_id:undefined,pricing_quote_id:undefined,order_id:order,invoice_reference:order};
  const response = await request("shipments",input);
  sql.exec("DROP TRIGGER concurrent_spend");
  assert.equal(response.status,409,JSON.stringify(response.body));
  assert.equal(response.body.error.code,"BILLING_FAILED");
  const shipment = response.body.data.id;
  assert.match(sql.prepare("SELECT provider_last_error FROM shipments WHERE id=?").get(shipment).provider_last_error,/^Shipment billing deferred:/);
  await reconcileDeferredShipmentBilling({ DB },"synthetic");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id=?").get(shipment).n,0);
  sql.exec("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('concurrent-topup','mock','credit',10000,'posted')");
  await reconcileDeferredShipmentBilling({ DB },"synthetic");
  await reconcileDeferredShipmentBilling({ DB },"synthetic");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id=?").get(shipment).n,1);
  assert.equal((await request("shipments",input)).status,409);
  assert.equal(getProviderShipmentCalls(),providerCalls+1);
}

{
  // Existing invoice conflicts and simultaneous completions are protected
  // under the same transaction, regardless of settlement mode.
  for (const credit of [false,true]){
    const reference="COLLISION-"+credit;
    const client="invoice-collision-client-"+credit;
    sql.prepare("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES (?,?,'credit',1000,'posted')").run("credit-"+credit,client);
    const populate=(id,reference,owner=client)=>{
      sql.prepare("INSERT INTO shipments(id,client_id,lr_number,provider_sync_status,provider) VALUES (?,?,?,'confirmed','delhivery')").run(id,owner,reference);
      const json=JSON.stringify({total:125,billing_settlement_mode:credit?"credit":"wallet",lines:[{code:"freight",label:"Freight",amount:125}]});
      sql.prepare("INSERT INTO pricing_shipment_snapshots(shipment_id,client_id,client_breakdown_json,original_client_breakdown_json) VALUES (?,?,?,?)").run(id,owner,json,json);
    };
    const one=reference+"-1", two=reference+"-2";
    populate(one,reference);populate(two,reference.toLowerCase());
    const race=await Promise.all([completeShipmentBilling({DB},client,one),completeShipmentBilling({DB},client,two)]);
    assert.equal(race.filter(r=>r.ok).length,1);
    const winner=race[0].ok?one:two, loser=winner===one?two:one;
    assert.equal(sql.prepare("SELECT COUNT(*) n FROM billing_records WHERE client_id=?").get(client).n,1);
    assert.equal(sql.prepare("SELECT COUNT(*) n FROM wallet_transactions WHERE client_id=? AND type='debit'").get(client).n,credit?0:1);
    assert.match(sql.prepare("SELECT provider_last_error FROM shipments WHERE id=?").get(loser).provider_last_error,/Finance review needed/);
    assert.equal((await completeShipmentBilling({DB},client,winner)).ok,true);
    assert.equal((await completeShipmentBilling({DB},client,loser)).ok,false);
    populate(reference+"-3",reference);
    assert.equal((await completeShipmentBilling({DB},client,reference+"-3")).ok,false);
    populate(reference+"-4","   ");
    assert.equal((await completeShipmentBilling({DB},client,reference+"-4")).ok,false);
    assert.equal(sql.prepare("SELECT COUNT(*) n FROM billing_records WHERE client_id=?").get(client).n,1);
  }
  console.log("Invoice collisions: single invoice, single wallet debit (or credit invoice only), explicit deferred review; blank reference rejected.");
}
console.log("Atomic wallet rollback and deferred booking recovery passed.");

// Real route: status-only edits cannot reverse paid invoices or posted wallet entries.
{
  const paid=sql.prepare("SELECT id FROM billing_records WHERE status='paid' LIMIT 1").get();
  assert.ok(paid);
  const denied=await request("billing/"+paid.id,{status:"approved",order_id:"paid-approval"},true,"master-fixture","PATCH");
  assert.equal(denied.status,409,JSON.stringify(denied.body));
  assert.equal(sql.prepare("SELECT status FROM billing_records WHERE id=?").get(paid.id).status,"paid");
  const before=walletBalance();
  for(const target of ["pending","rejected","void","approved"]){
    const result=await request("wallet/seed",{status:target,order_id:"protected-"+target},true,"master-fixture","PATCH");
    assert.equal(result.status,409,JSON.stringify(result.body));
  }
  assert.equal(sql.prepare("SELECT status FROM wallet_transactions WHERE id='seed'").get().status,"posted");
  assert.equal(walletBalance(),before);
  sql.prepare("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('manual-pending-qa','mock','credit',37,'pending')").run();
  const approval=await request("wallet/manual-pending-qa",{status:"approved",order_id:"manual-approved-qa"},true,"master-fixture","PATCH");
  assert.equal(approval.status,200,JSON.stringify(approval.body));
  assert.equal(walletBalance(),before+37);
  const replay=await request("wallet/manual-pending-qa",{status:"approved",order_id:"manual-approved-qa"},true,"master-fixture","PATCH");
  assert.equal(replay.status,200);assert.equal(walletBalance(),before+37);
  const back=await request("wallet/manual-pending-qa",{status:"pending",order_id:"manual-back-qa"},true,"master-fixture","PATCH");
  assert.equal(back.status,409);assert.equal(walletBalance(),before+37);
  const posted=await request("wallet/manual-pending-qa",{status:"posted",order_id:"manual-posted-qa"},true,"master-fixture","PATCH");
  assert.equal(posted.status,200,JSON.stringify(posted.body));assert.equal(walletBalance(),before+37);
  sql.prepare("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('pending-atomic-qa','mock','credit',15,'pending')").run();
  sql.exec("CREATE TRIGGER reject_atomic_balance BEFORE UPDATE OF balance_after ON wallet_transactions WHEN NEW.id='pending-atomic-qa' BEGIN SELECT RAISE(ABORT,'synthetic balance failure'); END");
  const failed=await request("wallet/pending-atomic-qa",{status:"approved",order_id:"atomic-approval-qa"},true,"master-fixture","PATCH");
  assert.equal(failed.status,500,JSON.stringify(failed.body));
  assert.equal(sql.prepare("SELECT status FROM wallet_transactions WHERE id='pending-atomic-qa'").get().status,"pending");
  assert.equal(walletBalance(),before+37);
  sql.exec("DROP TRIGGER reject_atomic_balance");
  const recovered=await request("wallet/pending-atomic-qa",{status:"approved",order_id:"atomic-approval-qa"},true,"master-fixture","PATCH");
  assert.equal(recovered.status,200,JSON.stringify(recovered.body));
  assert.equal(walletBalance(),before+52);
  sql.prepare("INSERT INTO billing_records(id,client_id,amount,status) VALUES ('manual-invoice-qa','mock',37,'pending')").run();
  const manual=await request("billing/manual-invoice-qa",{status:"approved",order_id:"manual-invoice-approval"},true,"master-fixture","PATCH");
  assert.equal(manual.status,200,JSON.stringify(manual.body));
  assert.equal(sql.prepare("SELECT status,paid_at FROM billing_records WHERE id='manual-invoice-qa'").get().status,"approved");
  assert.equal(sql.prepare("SELECT paid_at FROM billing_records WHERE id='manual-invoice-qa'").get().paid_at,null);
  console.log("Finance status transitions protect settled invoices and ledger while retaining manual adjustment approvals.");
}

// Small/unpriced shipments have no evidence of a 20kg tariff. Exercise the
// real provider tracking persistence path using only the synthetic local DB.
{
 const before=walletBalance();
 sql.prepare("INSERT INTO shipments(id,client_id,provider,total_weight_kg,weight_source) VALUES ('small-unpriced-b2c','mock','trackon',3,'booking')").run();
 assert.equal(await persistProviderWeight({DB},"small-unpriced-b2c","mock",{measuredKg:3,chargeableKg:3}),true);
 assert.equal(sql.prepare("SELECT weight_override_kg FROM shipments WHERE id='small-unpriced-b2c'").get().weight_override_kg,3);
 assert.equal(await persistProviderWeight({DB},"small-unpriced-b2c","unassigned-client",{measuredKg:50,chargeableKg:50}),false);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_records WHERE shipment_id='small-unpriced-b2c'").get().n,0);
 assert.equal(walletBalance(),before);
 // Immutable scoped tariff minimum below 20 with a rate high enough to
 // distinguish an erroneous 20kg charge even after freight-floor adjustment.
 sql.exec("INSERT INTO pricing_charge_rules VALUES ('mock','manual_client_charge:PSS%20CUSTOM%20B2BC:minimum_weight','Reviewed minimum','fixed',1,'freight',NULL,NULL,0,NULL,NULL,0)");
 sql.exec("INSERT INTO pricing_rate_matrix VALUES ('mock','pss custom b2bc','N1','N1',100)");
 const dims=[{length:10,width:10,height:10,quantity:1}];
 const quote=await panelRequest("pricing/quotes",{...scopedBase,provider_account_id:"fixture-custom",actual_weight_kg:3,volumetric_weight_kg:0,dimensions:dims});
 assert.equal(quote.status,200,JSON.stringify(quote.body));
 assert.equal(quote.body.data.chargeableWeightKg,3);
 const booked=await panelRequest("shipments",{...coloaderBooking,provider_account_id:"fixture-custom",warehouse_id:undefined,
   order_id:"tiny-quoted-shipment",invoice_reference:"tiny-quoted-shipment",total_weight_kg:3,pieces:1,dimensions:dims,
   length:undefined,width:undefined,height:undefined,volumetric_weight_kg:0,pricing_quote_id:quote.body.data.quote_id});
 assert.equal(booked.status,201,JSON.stringify(booked.body));
 const ship=booked.body.data.id;
 const recon=sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(ship);
 const billed=sql.prepare("SELECT id,amount FROM billing_records WHERE shipment_id=?").get(ship);
 const balance=walletBalance();
 const prior=sql.prepare("SELECT original_client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(ship).original_client_breakdown_json;
 const unchanged=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:3,courier_billed_weight_kg:3,reason:"Confirmed 3kg"},true,operatorKey);
 assert.equal(unchanged.status,200,JSON.stringify(unchanged.body));
 assert.equal(unchanged.body.data.billable_weight_kg,3);
 assert.equal(unchanged.body.data.invoice_adjustment_amount,0);
 assert.equal(walletBalance(),balance);
 assert.equal(sql.prepare("SELECT amount FROM billing_records WHERE id=?").get(billed.id).amount,billed.amount);
 const increased=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:8,courier_billed_weight_kg:8,reason:"Confirmed 8kg"},true,operatorKey);
 assert.equal(increased.status,200,JSON.stringify(increased.body));
 assert.equal(increased.body.data.billable_weight_kg,8);
 assert.ok(increased.body.data.invoice_adjustment_amount>0);
 assert.equal(sql.prepare("SELECT chargeable_weight_kg FROM pricing_shipment_snapshots WHERE shipment_id=?").get(ship).chargeable_weight_kg,8);
 assert.equal(sql.prepare("SELECT original_client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(ship).original_client_breakdown_json,prior);
 const updatedBalance=walletBalance();
 await persistProviderWeight({DB},ship,"mock",{measuredKg:4,chargeableKg:null});
 assert.equal(sql.prepare("SELECT weight_override_kg FROM shipments WHERE id=?").get(ship).weight_override_kg,8);
 assert.equal(sql.prepare("SELECT courier_billed_weight_kg FROM weight_reconciliations WHERE id=?").get(recon.id).courier_billed_weight_kg,8);
 assert.equal(walletBalance(),updatedBalance);
 // A later carrier poll must keep the manually corrected shipment override
 // and provenance intact, while recording the explicit measured/billed facts.
 sql.prepare("UPDATE shipments SET weight_source='manual',weight_override_kg=9 WHERE id=?").run(ship);
 await persistProviderWeight({DB},ship,"mock",{measuredKg:11,chargeableKg:11});
 assert.deepEqual({...sql.prepare("SELECT weight_source,weight_override_kg FROM shipments WHERE id=?").get(ship)},{weight_source:"manual",weight_override_kg:9});
 assert.equal(sql.prepare("SELECT billable_weight_kg FROM weight_reconciliations WHERE id=?").get(recon.id).billable_weight_kg,9);
 assert.equal(sql.prepare("SELECT courier_billed_weight_kg FROM weight_reconciliations WHERE id=?").get(recon.id).courier_billed_weight_kg,11);
 assert.equal(walletBalance(),updatedBalance);
 sql.prepare("UPDATE shipments SET weight_source='reconciled' WHERE id=?").run(ship);
 // A 3kg Employee credit booking reweigh is invoice-only, even after a
 // real weight increase. The wallet must not be charged.
 const staffQuote=await request("pricing/quotes",{...scopedBase,provider_account_id:"fixture-custom",actual_weight_kg:3,volumetric_weight_kg:0,dimensions:dims},true,"master-fixture");
 assert.equal(staffQuote.status,200,JSON.stringify(staffQuote.body));
 const staffBooked=await request("shipments",{...coloaderBooking,provider_account_id:"fixture-custom",warehouse_id:undefined,
   order_id:"tiny-credit-shipment",invoice_reference:"tiny-credit-shipment",total_weight_kg:3,pieces:1,dimensions:dims,
   length:undefined,width:undefined,height:undefined,volumetric_weight_kg:0,pricing_quote_id:staffQuote.body.data.quote_id},true,"master-fixture");
 assert.equal(staffBooked.status,201,JSON.stringify(staffBooked.body));
 const creditShip=staffBooked.body.data.id;
 const creditRecon=sql.prepare("SELECT id FROM weight_reconciliations WHERE shipment_id=?").get(creditShip);
 const creditBill=sql.prepare("SELECT amount,status FROM billing_records WHERE shipment_id=?").get(creditShip);
 assert.equal(creditBill.status,"pending");
 assert.equal(walletBalance(),updatedBalance);
 const staffSame=await request("weight-reconciliation/"+creditRecon.id+"/provider-update",{measured_weight_kg:3,courier_billed_weight_kg:3,reason:"Credit confirmed 3kg"},true,operatorKey);
 assert.equal(staffSame.status,200,JSON.stringify(staffSame.body));
 assert.equal(staffSame.body.data.billable_weight_kg,3);assert.equal(staffSame.body.data.invoice_adjustment_amount,0);
 const staffMore=await request("weight-reconciliation/"+creditRecon.id+"/provider-update",{measured_weight_kg:9,courier_billed_weight_kg:9,reason:"Credit confirmed 9kg"},true,operatorKey);
 assert.equal(staffMore.status,200,JSON.stringify(staffMore.body));assert.ok(staffMore.body.data.invoice_adjustment_amount>0);
 assert.equal(sql.prepare("SELECT chargeable_weight_kg FROM pricing_shipment_snapshots WHERE shipment_id=?").get(creditShip).chargeable_weight_kg,9);
 assert.equal(sql.prepare("SELECT status FROM billing_records WHERE shipment_id=?").get(creditShip).status,"pending");
 assert.equal(walletBalance(),updatedBalance);
 // A missing historical tariff must not silently reprice using a default
 // (even when a valid original weight is available).
 // A late provider report cannot amend a voided wallet invoice or debit a
 // wallet after the carrier cancellation/Finance void state has been recorded.
 const invoiceBeforeVoid=sql.prepare("SELECT amount FROM billing_records WHERE shipment_id=?").get(ship).amount;
 const lineCount=sql.prepare("SELECT COUNT(*) AS n FROM billing_line_items WHERE shipment_id=?").get(ship).n;
 sql.prepare("UPDATE shipments SET status='cancelled' WHERE id=?").run(ship);
 sql.prepare("UPDATE billing_records SET status='void' WHERE shipment_id=?").run(ship);
 const lateVoid=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:50,courier_billed_weight_kg:50,reason:"Late carrier weight after cancellation"},true,operatorKey);
 assert.equal(lateVoid.status,409,JSON.stringify(lateVoid.body));
 assert.equal(sql.prepare("SELECT amount FROM billing_records WHERE shipment_id=?").get(ship).amount,invoiceBeforeVoid);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_line_items WHERE shipment_id=?").get(ship).n,lineCount);
 assert.equal(walletBalance(),updatedBalance);
 // Test both guards independently: a void invoice can exist on a non-cancelled
 // exception, while a local cancellation may leave the invoice paid.
 sql.prepare("UPDATE shipments SET status='booked' WHERE id=?").run(ship);
 const voidOnly=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:50,courier_billed_weight_kg:50,reason:"Late weight on void-only invoice"},true,operatorKey);
 assert.equal(voidOnly.status,409);
 sql.prepare("UPDATE shipments SET status='cancelled' WHERE id=?").run(ship);
 sql.prepare("UPDATE billing_records SET status='paid' WHERE shipment_id=?").run(ship);
 const cancelledOnly=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:50,courier_billed_weight_kg:50,reason:"Late weight on local cancellation"},true,operatorKey);
 assert.equal(cancelledOnly.status,409);
 assert.equal(sql.prepare("SELECT amount FROM billing_records WHERE shipment_id=?").get(ship).amount,invoiceBeforeVoid);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM billing_line_items WHERE shipment_id=?").get(ship).n,lineCount);
 assert.equal(walletBalance(),updatedBalance);
 // Restore only the synthetic fixture to continue independent tariff checks.
 sql.prepare("UPDATE shipments SET status='booked' WHERE id=?").run(ship);
 sql.prepare("UPDATE billing_records SET status='paid' WHERE shipment_id=?").run(ship);
 const priorVersion=sql.prepare("SELECT version_id FROM pricing_shipment_snapshots WHERE shipment_id=?").get(ship).version_id;
 sql.prepare("UPDATE pricing_shipment_snapshots SET version_id='' WHERE shipment_id=?").run(ship);
 const emptyVersion=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:13,courier_billed_weight_kg:13,reason:"Missing immutable version ID"},true,operatorKey);
 assert.equal(emptyVersion.status,200,JSON.stringify(emptyVersion.body));
 assert.equal(emptyVersion.body.data.invoice_adjustment_amount,0);
 assert.equal(emptyVersion.body.data.invoice_review_required,true);
 assert.equal(walletBalance(),updatedBalance);
 sql.prepare("UPDATE pricing_shipment_snapshots SET version_id=? WHERE shipment_id=?").run(priorVersion,ship);
 sql.prepare("UPDATE pricing_versions SET status='draft' WHERE id=?").run(priorVersion);
 const draftVersion=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:13,courier_billed_weight_kg:13,reason:"Version no longer published"},true,operatorKey);
 assert.equal(draftVersion.status,200,JSON.stringify(draftVersion.body));
 assert.equal(draftVersion.body.data.invoice_adjustment_amount,0);
 assert.equal(draftVersion.body.data.invoice_review_required,true);
 assert.equal(walletBalance(),updatedBalance);
 sql.prepare("UPDATE pricing_versions SET status='active' WHERE id=?").run(priorVersion);

 sql.prepare("UPDATE pricing_shipment_snapshots SET version_id='missing-archived-tariff' WHERE shipment_id=?").run(ship);
 const missingVersion=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:13,courier_billed_weight_kg:13,reason:"Missing reviewed tariff"},true,operatorKey);
 assert.equal(missingVersion.status,200,JSON.stringify(missingVersion.body));
 assert.equal(missingVersion.body.data.invoice_adjustment_amount,0);
 assert.equal(missingVersion.body.data.invoice_review_required,true);
 assert.equal(walletBalance(),updatedBalance);
 sql.prepare("UPDATE pricing_shipment_snapshots SET version_id=? WHERE shipment_id=?").run(priorVersion,ship);
 // Missing historical evidence cannot generate a speculative new debit.
 sql.prepare("UPDATE weight_reconciliations SET initial_billable_weight_kg=NULL WHERE id=?").run(recon.id);
 sql.prepare("UPDATE pricing_shipment_snapshots SET original_client_breakdown_json=NULL WHERE shipment_id=?").run(ship);
 const unknown=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:12,courier_billed_weight_kg:12,reason:"No confirmed original weight"},true,operatorKey);
 assert.equal(unknown.status,200,JSON.stringify(unknown.body));
 assert.equal(unknown.body.data.invoice_adjustment_amount,0);
 assert.equal(unknown.body.data.invoice_review_required,true);
 assert.equal(walletBalance(),updatedBalance);
 const partial=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:16,reason:"Measured weight only, no chargeable weight supplied"},true,operatorKey);
 assert.equal(partial.status,200,JSON.stringify(partial.body));
 assert.equal(partial.body.data.courier_billed_weight_kg,12);
 assert.equal(sql.prepare("SELECT courier_billed_weight_kg FROM weight_reconciliations WHERE id=?").get(recon.id).courier_billed_weight_kg,12);
 assert.equal(partial.body.data.billable_weight_kg,16);
 assert.equal(partial.body.data.invoice_adjustment_amount,0);
 assert.equal(walletBalance(),updatedBalance);
 sql.prepare("UPDATE weight_reconciliations SET courier_billed_weight_kg=NULL WHERE id=?").run(recon.id);
 const measuredOnly=await request("weight-reconciliation/"+recon.id+"/provider-update",{measured_weight_kg:17,reason:"Measured weight with no prior carrier billed value"},true,operatorKey);
 assert.equal(measuredOnly.status,200,JSON.stringify(measuredOnly.body));
 assert.equal(measuredOnly.body.data.courier_billed_weight_kg,null);
 assert.equal(sql.prepare("SELECT courier_billed_weight_kg FROM weight_reconciliations WHERE id=?").get(recon.id).courier_billed_weight_kg,null);
 assert.equal(measuredOnly.body.data.billable_weight_kg,17);
 assert.equal(walletBalance(),updatedBalance);
 const disputePath="weight-reconciliation/"+recon.id;
 const mismatched=await request(disputePath+"/provider-update",{measured_weight_kg:18,courier_billed_weight_kg:12,reason:"Different carrier weights"},true,operatorKey);
 assert.equal(mismatched.body.data.billable_weight_kg,18);
 assert.equal(mismatched.body.data.courier_billed_weight_kg,12);
 const recover=()=>request(disputePath+"/resolve",{measured_weight_kg:12,provider_recovery_amount:50,reason:"Synthetic provider recovery"},true,operatorKey);
 // Schedule the first write after both operators have read the same old state.
 const originalBatch=DB.batch;
 DB.batch=async queries=>{await new Promise(resolve=>setTimeout(resolve,40));return originalBatch(queries);};
 const recoveries=await Promise.all([recover(),recover()]);
 assert.deepEqual(recoveries.map(r=>r.status).sort(),[200,409],JSON.stringify(recoveries));
 assert.equal(sql.prepare("SELECT SUM(recovered_amount) AS n FROM pricing_provider_recoveries WHERE reconciliation_id=?").get(recon.id).n,50);
 sql.exec("INSERT INTO api_key_scopes VALUES ('fixture','tickets.create')");
 const dispute=()=>request(disputePath+"/ticket",{reason:"Please verify shipment weight"});
 const opened=await Promise.all([dispute(),dispute()]);
 assert.ok(opened.every(r=>[200,201].includes(r.status)),JSON.stringify(opened));
 assert.equal(opened[0].body.data.id,opened[1].body.data.id);
 sql.prepare("UPDATE weight_reconciliations SET initial_billable_weight_kg=21.75 WHERE id=?").run(recon.id);
 const resolve=()=>request(disputePath+"/resolve",{measured_weight_kg:12,provider_recovery_amount:50,reason:"Synthetic dispute decision"},true,operatorKey);
 const resolutions=await Promise.all([resolve(),resolve()]);
 DB.batch=originalBatch;
 assert.deepEqual(resolutions.map(r=>r.status).sort(),[200,409],JSON.stringify(resolutions));
 assert.equal((await request(disputePath+"/provider-update",{measured_weight_kg:30},true,operatorKey)).status,409);
 await persistProviderWeight({DB},ship,"mock",{measuredKg:50,chargeableKg:50});
 assert.equal(sql.prepare("SELECT billable_weight_kg FROM weight_reconciliations WHERE id=?").get(recon.id).billable_weight_kg,21.75);
 assert.equal(sql.prepare("SELECT weight_override_kg FROM shipments WHERE id=?").get(ship).weight_override_kg,21.75);
 assert.equal(sql.prepare("SELECT SUM(recovered_amount) AS n FROM pricing_provider_recoveries WHERE reconciliation_id=?").get(recon.id).n,50);
 assert.equal(walletBalance(),updatedBalance);
 // A paid credit shipment with lost settlement markers cannot debit a wallet:
 // a staff booking did not create a posted SHIPMENT debit.
 const creditSnapshot=sql.prepare("SELECT client_breakdown_json,original_client_breakdown_json FROM pricing_shipment_snapshots WHERE shipment_id=?").get(creditShip);
 const markerless=raw=>{const copy=JSON.parse(raw);delete copy.billing_settlement_mode;return JSON.stringify(copy)};
 sql.prepare("UPDATE pricing_shipment_snapshots SET client_breakdown_json=?, original_client_breakdown_json=? WHERE shipment_id=?").run(markerless(creditSnapshot.client_breakdown_json),markerless(creditSnapshot.original_client_breakdown_json),creditShip);
 sql.prepare("UPDATE billing_records SET status='paid',paid_at=CURRENT_TIMESTAMP WHERE shipment_id=?").run(creditShip);
 const markerLost=await request("weight-reconciliation/"+creditRecon.id+"/provider-update",{measured_weight_kg:20,courier_billed_weight_kg:20,reason:"Legacy missing credit markers"},true,operatorKey);
 assert.equal(markerLost.status,200,JSON.stringify(markerLost.body));
 assert.equal(markerLost.body.data.invoice_review_required,true);
 assert.equal(markerLost.body.data.invoice_adjustment_amount,0);
 assert.equal(walletBalance(),updatedBalance);
 console.log("Void, historical version, measured-only and unidentified settlement guard passed.");
 console.log("Verified unpriced small shipment persistence, 3kg quoted tariff, legitimate 8kg reweigh, partial carrier update, immutable history and fail-closed unknown historical adjustment.");
}

// Real Worker HTTP staged upload: tenant scope, same-key races, ambiguous R2
// response, expired/abandoned cleanup and permanent document handoff.
{
  const stage=(order_id,documents,extra={},credential=key)=>request("shipments/documents/stage",{order_id,documents,...extra},true,credential);
  const doc={name:"qa-stage.pdf",content_type:"application/pdf",body_base64:"JVBERi0xLjQKJSVFT0Y="};
  const stageCount=()=>[...objects.keys()].filter(k=>k.includes("/v2/")).length;
  const base=stageCount(), writes=stagedPuts;
  assert.equal((await stage("stage-invalid",[doc,{...doc,body_base64:"bad"}])).status,400);
  assert.equal(stageCount(),base);assert.equal(stagedPuts,writes);
  assert.equal((await stage("stage-foreign",[doc],{client_id:"other"})).status,403);
  let entered,release;
  const started=new Promise(resolve=>entered=resolve), gate=new Promise(resolve=>release=resolve);
  deferStagePut=async()=>{entered();await gate;};
  const first=stage("stage-race",[doc]);
  await started;
  const parallel=await stage("stage-race",[doc]);assert.equal(parallel.status,409,JSON.stringify(parallel.body));
  release();
  const done=await first;assert.equal(done.status,201,JSON.stringify(done.body));
  const ref=done.body.data.documents[0].object_key;
  assert.equal(stageCount(),base+1);assert.equal(stagedPuts,writes+1);
  const replay=await stage("stage-race",[doc]);assert.equal(replay.status,201);assert.equal(replay.body.data.documents[0].object_key,ref);assert.equal(stagedPuts,writes+1);
  assert.equal((await stage("stage-race",[{...doc,name:"changed.pdf"}])).status,409);
  ambiguousPut=true;
  const failed=await stage("stage-ambiguous",[doc]);assert.equal(failed.status,503,JSON.stringify(failed.body));
  assert.equal(stageCount(),base+2);const ambiguousWrites=stagedPuts;
  const resumed=await stage("stage-ambiguous",[doc]);assert.equal(resumed.status,201,JSON.stringify(resumed.body));assert.equal(stagedPuts,ambiguousWrites);
  assert.equal(stageCount(),base+2);
  // A D1 finalization failure after all R2 writes leaves the same reserved
  // files for a retry, rather than an untracked random key.
  sql.exec("CREATE TRIGGER fail_stage_finalize BEFORE UPDATE OF stage_status ON staged_invoice_uploads WHEN NEW.stage_status='ready' BEGIN SELECT RAISE(ABORT,'synthetic finalization failure'); END");
  const d1failed=await stage("stage-d1-failure",[doc]);assert.equal(d1failed.status,503,JSON.stringify(d1failed.body));
  sql.exec("DROP TRIGGER fail_stage_finalize");
  const beforeFinalizeRetry=stagedPuts;
  assert.equal((await stage("stage-d1-failure",[doc])).status,201);assert.equal(stagedPuts,beforeFinalizeRetry);
  sql.exec("INSERT INTO wallet_transactions(id,client_id,type,amount,status) VALUES ('stage-fixture-funds','mock','credit',80000,'posted')");
  const input={...payload,provider:"delhivery",pieces:3,description:"Synthetic staged goods",origin:"Mock origin",destination:"Mock destination",destination_address:{...address,pincode:"000002"},order_id:"stage-booking",invoice_reference:"STAGE-QA",invoice_document_refs:[{object_key:ref}]};
  const beforeProvider=getProviderShipmentCalls();
  const wrong=await request("shipments",{...input,order_id:"stage-forged-reference",invoice_document_refs:[{object_key:ref.replace("/mock/","/other/")}]});assert.equal(wrong.body.error.code,"INVOICE_DOCUMENT_INVALID");
  assert.equal(getProviderShipmentCalls(),beforeProvider);
  // Permanent-copy failure never deletes the temporary invoice.
  failPermanent=true;
  const copyFailure=await request("shipments",{...input,order_id:"stage-copy-failure"});assert.equal(copyFailure.status,503,JSON.stringify(copyFailure.body));assert.ok(objects.has(ref));
  assert.equal(sql.prepare("SELECT status FROM shipments WHERE order_id='stage-copy-failure'").get().status,"exception");assert.equal(getProviderShipmentCalls(),beforeProvider);
  failDelete=true; // after permanent copy, tracked consumption prevents reuse even if delete fails
  let permanentStarted,permanentRelease;
  const permanentEntered=new Promise(resolve=>permanentStarted=resolve),permanentGate=new Promise(resolve=>permanentRelease=resolve);
  deferPermanentPut=async()=>{permanentStarted();await permanentGate;};
  const firstBooking=request("shipments",input);
  await permanentEntered;
  const duplicateBooking=await request("shipments",input);assert.equal(duplicateBooking.status,409,JSON.stringify(duplicateBooking.body));
  const differentKey=await request("shipments",{...input,order_id:"stage-different-key"});
  assert.equal(differentKey.status,409,JSON.stringify(differentKey.body));
  assert.equal(differentKey.body.error.code,"STAGED_INVOICE_BOOKING_CONFLICT");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM shipments WHERE order_id='stage-different-key'").get().n,0);
  assert.equal(getProviderShipmentCalls(),beforeProvider);

  permanentRelease();
  const booked=await firstBooking;assert.equal(booked.status,201,JSON.stringify(booked.body));assert.equal(getProviderShipmentCalls(),beforeProvider+1);
  const permanent=sql.prepare("SELECT object_key FROM shipment_documents WHERE shipment_id=? AND client_id='mock'").get(booked.body.data.id);
  assert.ok(permanent&&objects.has(permanent.object_key));assert.ok(objects.has(ref));
  assert.equal((await stage("stage-race",[doc])).body.error.code,"STAGED_INVOICE_CONSUMED");
  assert.equal((await request("shipments",input)).body.data.id,booked.body.data.id);
  const consumed=await request("shipments",{...input,order_id:"stage-consumed-reuse"});assert.equal(consumed.body.error.code,"INVOICE_DOCUMENT_INVALID");
  const abandoned=resumed.body.data.documents[0].object_key;
  const expiredStage=sql.prepare("SELECT stage_id FROM staged_invoice_uploads WHERE response_body LIKE ?").get("%"+abandoned+"%");
  sql.prepare("UPDATE staged_invoice_uploads SET expires_at=?,lease_until=0 WHERE stage_id=?").run(Date.now()-7200000,expiredStage.stage_id);
  assert.equal((await stage("stage-ambiguous",[doc])).status,410);
  // Conservatively retain any temporary-looking object with a permanent DB reference.
  const guarded=await stage("stage-guarded",[doc]);assert.equal(guarded.status,201);
  const guardedKey=guarded.body.data.documents[0].object_key;
  sql.prepare("INSERT INTO shipment_documents(id,shipment_id,client_id,object_key,original_filename,content_type,file_size_bytes,uploaded_by_user_id) VALUES('stage-guarded','mock-book','mock',?,'qa.pdf','application/pdf',1,'fixture')").run(guardedKey);
  sql.prepare("UPDATE staged_invoice_uploads SET expires_at=?,lease_until=0 WHERE response_body LIKE ? OR response_body LIKE ?").run(Date.now()-7200000,"%"+guardedKey+"%","%"+ref+"%");
  await cleanupExpiredInvoiceStages({DB,FILES:fixtureFiles});
  assert.equal(objects.has(abandoned),false);assert.equal(objects.has(ref),false);assert.ok(objects.has(permanent.object_key));assert.ok(objects.has(guardedKey));
  assert.equal(sql.prepare("SELECT stage_status FROM staged_invoice_uploads WHERE stage_id=?").get(expiredStage.stage_id).stage_status,"cleaned");
  assert.equal((await stage("stage-ambiguous",[doc])).status,410);
  // A partially overlapping reservation rolls back the entire loser set,
  // including a non-overlapping first object in the INSERT batch.
  const triple=await stage("stage-overlap",[doc,{...doc,name:"second.pdf"},{...doc,name:"third.pdf"}]);assert.equal(triple.status,201);
  const [a,b,c]=triple.body.data.documents.map(item=>({object_key:item.object_key}));
  let overlapReady,overlapRelease;
  const overlapEntered=new Promise(resolve=>overlapReady=resolve),overlapGate=new Promise(resolve=>overlapRelease=resolve);
  deferPermanentPut=async()=>{overlapReady();await overlapGate;};
  const beforeOverlap=getProviderShipmentCalls(),balanceBeforeOverlap=walletBalance();
  const overlapBooking=request("shipments",{...input,order_id:"stage-overlap-winner",invoice_document_refs:[a,b]});
  await overlapEntered;
  const loser=await request("shipments",{...input,order_id:"stage-overlap-loser",invoice_document_refs:[c,b]});
  assert.equal(loser.status,409,JSON.stringify(loser.body));assert.equal(loser.body.error.code,"STAGED_INVOICE_BOOKING_CONFLICT");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM staged_invoice_booking_claims WHERE object_key=?").get(c.object_key).n,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM shipments WHERE order_id='stage-overlap-loser'").get().n,0);
  assert.equal(getProviderShipmentCalls(),beforeOverlap);assert.equal(walletBalance(),balanceBeforeOverlap);
  // Simulate expiry while a confirmed reservation is copying. Cron must
  // leave the protected temporary refs intact; a new booking is rejected.
  const overlapStage=sql.prepare("SELECT stage_id,expires_at FROM staged_invoice_uploads WHERE response_body LIKE ?").get("%"+a.object_key+"%");
  sql.prepare("UPDATE staged_invoice_uploads SET expires_at=? WHERE stage_id=?").run(Date.now()-7200000,overlapStage.stage_id);
  await cleanupExpiredInvoiceStages({DB,FILES:fixtureFiles});
  assert.ok([a,b,c].every(ref=>objects.has(ref.object_key)));
  assert.equal((await request("shipments",{...input,order_id:"stage-expired-ref",invoice_document_refs:[c]})).body.error.code,"INVOICE_DOCUMENT_INVALID");
  sql.prepare("UPDATE staged_invoice_uploads SET expires_at=? WHERE stage_id=?").run(overlapStage.expires_at,overlapStage.stage_id);
  overlapRelease();
  const winner=await overlapBooking;assert.equal(winner.status,201,JSON.stringify(winner.body));
  assert.equal(getProviderShipmentCalls(),beforeOverlap+1);
  const cBooking=await request("shipments",{...input,order_id:"stage-overlap-third",invoice_document_refs:[c]});
  assert.equal(cBooking.status,201,JSON.stringify(cBooking.body));
  assert.equal(getProviderShipmentCalls(),beforeOverlap+2);

  // An ambiguous permanent put with failed compensation must keep a known
  // durable exact object path and block both fresh booking and retry endpoint.
  const riskyStage=await stage("stage-permanent-ambiguous",[doc]);assert.equal(riskyStage.status,201);
  const riskyRef=riskyStage.body.data.documents[0].object_key;
  ambiguousPermanentAfter=0;failPermanentDelete=true;
  const beforeRisk=getProviderShipmentCalls(),walletBeforeRisk=walletBalance();
  const riskyBody={...input,order_id:"stage-permanent-ambiguous-booking",invoice_document_refs:[{object_key:riskyRef}]};
  const risky=await request("shipments",riskyBody);assert.equal(risky.status,503,JSON.stringify(risky.body));
  const riskyShipment=sql.prepare("SELECT id,status FROM shipments WHERE order_id=?").get(riskyBody.order_id);
  assert.equal(riskyShipment.status,"exception");
  const intent=sql.prepare("SELECT object_key FROM staged_invoice_copy_reservations WHERE shipment_id=? AND client_id='mock'").get(riskyShipment.id);
  assert.ok(intent&&objects.has(intent.object_key));
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM staged_invoice_booking_claims WHERE object_key=?").get(riskyRef).n,1);
  assert.equal((await request("shipments",riskyBody)).status,503);
  assert.equal((await request("shipments",{...riskyBody,order_id:"stage-permanent-ambiguous-retry"})).body.error.code,"STAGED_INVOICE_BOOKING_CONFLICT");
  assert.equal((await request("shipments/"+riskyShipment.id+"/retry-booking",{order_id:"stage-risky-old-retry"})).body.error.code,"STAGED_INVOICE_BOOKING_REVIEW");
  sql.prepare("UPDATE staged_invoice_uploads SET expires_at=? WHERE response_body LIKE ?").run(Date.now()-7200000,"%"+riskyRef+"%");
  await cleanupExpiredInvoiceStages({DB,FILES:fixtureFiles});
  assert.ok(objects.has(riskyRef)&&objects.has(intent.object_key));
  assert.equal(getProviderShipmentCalls(),beforeRisk);assert.equal(walletBalance(),walletBeforeRisk);

  // Two permanent copies; response lost on second, compensation succeeds.
  // First copy is a durable document on the inert exception row, second is
  // deleted; only then the stage may be booked with a fresh key, never the old draft.
  const partialStage=await stage("stage-partial",[doc,{...doc,name:"partial-second.pdf"}]);
  assert.equal(partialStage.status,201);
  const partialRefs=partialStage.body.data.documents.map(item=>({object_key:item.object_key}));
  ambiguousPermanentAfter=1;
  const partialBody={...input,order_id:"stage-partial-booking",invoice_document_refs:partialRefs};
  const priorCalls=getProviderShipmentCalls(),priorWallet=walletBalance();
  const partial=await request("shipments",partialBody);assert.equal(partial.status,503,JSON.stringify(partial.body));
  const partialShipment=sql.prepare("SELECT id,status FROM shipments WHERE order_id=?").get(partialBody.order_id);
  assert.equal(partialShipment.status,"exception");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM staged_invoice_copy_reservations WHERE shipment_id=?").get(partialShipment.id).n,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM shipment_documents WHERE shipment_id=?").get(partialShipment.id).n,1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM staged_invoice_booking_claims WHERE shipment_id=?").get(partialShipment.id).n,0);
  assert.equal((await request("shipments/"+partialShipment.id+"/retry-booking",{order_id:"stage-partial-old-key"})).body.error.code,"STAGED_INVOICE_BOOKING_REVIEW");
  assert.equal(getProviderShipmentCalls(),priorCalls);assert.equal(walletBalance(),priorWallet);
  const safeFresh=await request("shipments",{...partialBody,order_id:"stage-partial-fresh-key"});assert.equal(safeFresh.status,201,JSON.stringify(safeFresh.body));
  assert.equal(getProviderShipmentCalls(),priorCalls+1);
  assert.equal(sql.prepare("SELECT status FROM shipments WHERE id=?").get(safeFresh.body.data.id).status,"booked");
  console.log("Verified cross-key and overlapping atomic reservation, expiry during in-flight copying, unresolved permanent intent, safe fresh-key retry after compensated partial write, and no old-draft retry/extra carrier call.");

  // Once a managed carrier attempt starts, an unknown outcome remains
  // reserved even if the request dies. Neither new keys nor automatic or
  // manual fresh manifest retries may submit a second carrier request.
  const carrierStage=await stage("stage-carrier-ambiguous",[doc]);assert.equal(carrierStage.status,201);
  const carrierRef=carrierStage.body.data.documents[0].object_key;
  const carrierBody={...input,order_id:"stage-carrier-ambiguous-booking",invoice_document_refs:[{object_key:carrierRef}],test_scenario:"managed_ambiguous_carrier"};
  const beforeCarrierAmb=getProviderShipmentCalls(),walletBeforeCarrierAmb=walletBalance();
  const carrierUnknown=await request("shipments",carrierBody);assert.equal(carrierUnknown.status,500,JSON.stringify(carrierUnknown.body));
  const carrierShipment=sql.prepare("SELECT id,status FROM shipments WHERE order_id=?").get(carrierBody.order_id);
  assert.equal(carrierShipment.status,"created");
  assert.ok(sql.prepare("SELECT carrier_started_at FROM staged_invoice_booking_attempts WHERE shipment_id=?").get(carrierShipment.id).carrier_started_at);
  assert.equal(getProviderShipmentCalls(),beforeCarrierAmb+1);
  assert.equal((await request("shipments",carrierBody)).body.error.code,"BOOKING_IN_PROGRESS");
  assert.equal((await request("shipments",{...carrierBody,order_id:"stage-carrier-ambiguous-new-key"})).body.error.code,"INVOICE_DOCUMENT_INVALID");
  assert.equal((await request("shipments/"+carrierShipment.id+"/retry-booking",{order_id:"stage-carrier-ambiguous-old-retry"})).body.error.code,"STAGED_INVOICE_BOOKING_REVIEW");
  // Force the exact legacy retry-queue predicate to be true; managed
  // attempts must still be excluded from automatic fresh submissions.
  sql.prepare("UPDATE shipments SET status='exception',provider_sync_status='failed',provider_retry_at=NULL WHERE id=?").run(carrierShipment.id);
  await retryPendingDelhiveryBookings({DB,FILES:fixtureFiles},"synthetic-stage-ambiguity");
  assert.equal(getProviderShipmentCalls(),beforeCarrierAmb+1);
  assert.equal(walletBalance(),walletBeforeCarrierAmb);

  // Legacy stage objects remain consumable and old cached response remains intact.
  const oldKey="staged/clients/mock/legacy-fixture.pdf";
  await fixtureFiles.put(oldKey,Buffer.from(doc.body_base64,"base64"),{customMetadata:{client_id:"mock",original_filename:doc.name,content_type:doc.content_type}});
  sql.prepare("INSERT INTO idempotency_keys (idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at) VALUES('stage-legacy','mock','POST /v1/shipments/documents/stage','legacy',201,?,datetime('now','+24 hours'))").run(JSON.stringify({ok:true,data:{documents:[{object_key:oldKey,name:doc.name,content_type:doc.content_type,size:Buffer.from(doc.body_base64,"base64").length}]}}));
  const legacyReplay=await stage("stage-legacy",[doc]);assert.equal(legacyReplay.status,201);assert.equal(legacyReplay.body.data.documents[0].object_key,oldKey);
  const legacyBooked=await request("shipments",{...input,order_id:"stage-legacy-booking",invoice_document_refs:[{object_key:oldKey}]});
  assert.equal(legacyBooked.status,201,JSON.stringify(legacyBooked.body));assert.equal(objects.has(oldKey),false);
  const legacyCopy=sql.prepare("SELECT object_key FROM shipment_documents WHERE shipment_id=?").get(legacyBooked.body.data.id);
  assert.ok(legacyCopy&&objects.has(legacyCopy.object_key));
  // A long legacy API key was historically accepted; the new claim must
  // retain that caller's key and replay rather than silently bypass lookup.
  const inline={...input,invoice_document_refs:undefined,invoice_documents:[doc]};
  const longKey="legacy-".repeat(30);
  const longBody={...inline,order_id:"legacy-long-idempotency-key"};
  let carrierBefore=getProviderShipmentCalls();
  const longBooked=await request("shipments",longBody,true,key,"POST",longKey);
  assert.equal(longBooked.status,201,JSON.stringify(longBooked.body));
  assert.equal((await request("shipments",longBody,true,key,"POST",longKey)).body.data.id,longBooked.body.data.id);
  assert.equal(getProviderShipmentCalls(),carrierBefore+1);
  assert.equal((await request("shipments",{...longBody,description:"Different long-key request"},true,key,"POST",longKey)).body.error.code,"IDEMPOTENCY_KEY_REUSED");

  // Known pre-carrier storage failures must not leave a carrier submission
  // or wallet debit; they are cached as a safe, explicit failure.
  carrierBefore=getProviderShipmentCalls();let walletBefore=walletBalance();
  const storageBody={...inline,order_id:"legacy-inline-storage-failure"};
  failPermanent=true;
  const storageResult=await request("shipments",storageBody);
  assert.equal(storageResult.status,503,JSON.stringify(storageResult.body));
  assert.equal((await request("shipments",storageBody)).status,503);
  assert.equal(getProviderShipmentCalls(),carrierBefore);
  assert.equal(walletBalance(),walletBefore);

  // Unexpected interruption after entering the carrier adapter leaves a
  // new durable review claim. No same-key, manual retry or scheduled fresh
  // carrier request while its outcome remains genuinely unknown.
  const unknown={...inline,order_id:"legacy-ambiguous-carrier",test_scenario:"managed_ambiguous_carrier"};
  carrierBefore=getProviderShipmentCalls();walletBefore=walletBalance();
  const unknownResult=await request("shipments",unknown);
  assert.equal(unknownResult.status,500,JSON.stringify(unknownResult.body));
  const unknownRow=sql.prepare("SELECT id,status,provider_retry_at FROM shipments WHERE order_id=?").get(unknown.order_id);
  assert.equal(unknownRow.status,"created");
  assert.equal(unknownRow.provider_retry_at,"9999-12-31 23:59:59");
  assert.equal(sql.prepare("SELECT expires_at FROM idempotency_keys WHERE idempotency_key=? AND endpoint='POST /v1/shipments'").get(unknown.order_id).expires_at,"9999-12-31 23:59:59");
  assert.equal((await request("shipments",unknown)).body.error.code,"BOOKING_IN_PROGRESS");
  sql.prepare("UPDATE shipments SET status='exception',provider_sync_status='failed' WHERE id=?").run(unknownRow.id);
  assert.equal((await request("shipments/"+unknownRow.id+"/retry-booking",{order_id:"legacy-unknown-manual-retry"})).body.error.code,"BOOKING_IN_PROGRESS");
  await retryPendingDelhiveryBookings({DB,FILES:fixtureFiles},"synthetic-legacy-ambiguity");
  assert.equal(getProviderShipmentCalls(),carrierBefore+1);
  assert.equal(walletBalance(),walletBefore);
  console.log("Legacy long keys, explicit pre-carrier failure and durable unresolved booking guards passed.");
  console.log("Staging HTTP race, ambiguous R2/D1 recovery, tenant and permanent-copy/consumption/expired object checks passed.");
}

assert.ok(actualKycReads.includes(syntheticServiceKey),"API and employee bookings reached scoped server-side lookup");
assert.ok(actualKycReads.includes("synthetic-panel-token"),"client booking retains user token");
assert.ok(actualKycReads.includes("synthetic-master-token"),"Super Admin retains user token");
console.log("Actual scoped KYC lookup was exercised during full API, client, and internal credit booking fixture.");
