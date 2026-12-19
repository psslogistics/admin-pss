import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const workerSource = new URL("../src/index.ts", import.meta.url);
const mockAdapters = `
authenticate = async (request) => {
  const kind = request.headers.get("Authorization");
  const clientId = kind === "Bearer other" ? "other-client" : "test-client";
  return { kind:"user", audience:"client", clientId, clientIds:new Set([clientId]), roles:new Set(), scopes:new Set(), permissions:new Set(kind === "Bearer no-permission" ? [] : ["addresses.manage","shipments.create"]), system:false };
};
ensureShipmentInvoiceReferenceSchema = async () => {};
ensureWalletShipmentLinkSchema = async () => {};
rateLimited = async () => false;
audit = async () => {};
idempotentResponse = async () => null;
saveIdempotent = async () => {};
resolveDelhiveryProviderAccountId = async (_env, _client, requested) => requested === "test-account" ? "test-account" : null;
delhiveryWarehouseProviderContext = async () => ({ok:true, accountId:"test-account", accountName:"Fixture B2B", token:"synthetic-bearer", base:"https://carrier.test", warehouseApiToken:null});
verifyDelhiveryServiceability = async (env) => env.mockServiceability();
delhiveryWarehouseHasConfirmedBooking = async () => false;
export { ensureDelhiveryWarehouse };
`;
const { outputFiles } = await build({ stdin: { contents: (await readFile(workerSource,"utf8")) + mockAdapters, resolveDir:fileURLToPath(new URL(".",workerSource)), loader:"ts" }, write:false,bundle:true,platform:"node",format:"esm" });
const { default: worker, ensureDelhiveryWarehouse } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const warehouse = { provider_account_id:"test-account", name:"Test Hub", address:"Facility Lane", city:"Delhi", state:"Delhi", pincode:"110001", contact:"9999999999", contact_name:"Test contact" };

function fixture(t, status, result, { mockServiceability } = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE warehouses (
      id PRIMARY KEY, client_id, name, address, city, state, pincode, contact, contact_name,
      provider, provider_account_id, provider_status, provider_error, provider_reference, provider_name,
      provider_activated_at, status DEFAULT 'active', is_test DEFAULT 0, updated_at DEFAULT CURRENT_TIMESTAMP
    );`);
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (endpoint, init) => {
    assert.equal(endpoint, "https://carrier.test/client-warehouse/create/");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-bearer");
    assert.deepEqual(JSON.parse(init.body).address_details, {address:"Facility Lane", contact_person:"Test Hub", phone_number:"9999999999"});
    calls.push({ endpoint, name: JSON.parse(init.body).name });
    return Response.json(result, {status});
  };
  t.after(() => { globalThis.fetch = originalFetch; sql.close(); });
  const env = {
    mockServiceability: mockServiceability ?? (() => ({ok:true,provenance:"mock"})),
    DB: { prepare(query) { const stmt = sql.prepare(query); return { bind(...params) { return { first:async()=>stmt.get(...params), all:async()=>({results:stmt.all(...params)}),run:async()=>stmt.run(...params) }; } }; } },
  };
  const pending = [];
  const request = (path, options = {}) => worker.fetch(new Request("https://worker.test/v1" + path, {
    method: options.body ? "POST" : "GET",
    headers:{ Authorization:`Bearer ${options.key ?? "mine"}`, "Content-Type":"application/json", "Idempotency-Key":"fixture-key" },
    body: options.body ? JSON.stringify(options.body) : undefined,
  }), env, {waitUntil(promise) { pending.push(promise); }});
  return { request, sql, calls, env, flush: async () => Promise.all(pending) };
}

test("exact read returns requested same-address record for its own courier, independent of list aliases", async (t) => {
  const f = fixture(t);
  f.sql.exec("INSERT INTO warehouses (id,client_id,address,provider,provider_account_id,provider_status,provider_reference,provider_name) VALUES ('original','test-client','Facility Lane','delhivery','test-account','pending',NULL,NULL), ('alias','test-client','Facility Lane','delhivery','other-account','active','other-ref','Other Facility')");
  const response = await f.request("/warehouses/original");
  assert.match(response.headers.get("cache-control"), /\bno-store\b/);
  const record = await response.json();
  assert.equal(record.ok, true);
  assert.equal(record.data.id, "original");
  assert.equal(record.data.provider_account_id, "test-account");
  assert.equal(record.data.provider_status, "pending");
  assert.equal(record.data.provider_reference, null);
  assert.equal(record.data.provider_name, null);
  assert.deepEqual(f.calls, []);
});

test("exact read preserves tenant, permission, and hidden fixture visibility", async (t) => {
  const f = fixture(t);
  f.sql.exec("INSERT INTO warehouses(id,client_id,is_test) VALUES ('mine','test-client',0), ('secret','test-client',1), ('theirs','other-client',0)");
  assert.equal((await f.request("/warehouses/theirs")).status, 404);
  assert.equal((await f.request("/warehouses/mine", {key:"other"})).status, 404);
  assert.equal((await f.request("/warehouses/secret")).status, 404);
  assert.equal((await f.request("/warehouses/missing")).status, 404);
  assert.equal((await f.request("/warehouses/mine", {key:"no-permission"})).status, 403);
  assert.deepEqual(f.calls, []);
});

test("successful scoped registration after saving becomes ready for booking", async (t) => {
  const f = fixture(t, 201, {success:true, warehouse_id:"provider-test-id", warehouse_name:"Test Hub Delhi Delhi 110001"});
  const response = await f.request("/warehouses", {body:warehouse});
  assert.equal(response.status, 201);
  const {data} = await response.json();
  assert.equal(data.provider_status,"pending");
  await f.flush();
  const exact = await f.request("/warehouses/" + data.id);
  assert.equal(exact.status, 200);
  const record = (await exact.json()).data;
  assert.equal(f.calls.length, 1);
  assert.equal(record.provider_account_id, "test-account");
  assert.equal(record.provider_status, "active");
  assert.equal(record.provider_reference, "provider-test-id");
  assert.equal(record.provider_name, "Test Hub Delhi Delhi 110001");
  assert.ok(record.provider_activated_at);
});

const registration = { warehouse_id:"provider-test-id", warehouse_name:"Test Hub Delhi Delhi 110001" };
for (const [name, httpStatus, body, expectedStatus] of [
  ["HTTP accepted but not activated", 202, registration, "pending"],
  ["structured activation pending", 200, {status:"success", data:{...registration, activation_status:"pending"}}, "pending"],
  ["provider rejection", 200, {success:false, ...registration}, "failed"],
  ["provider returned a different warehouse", 200, {success:true, ...registration, warehouse_name:"Different warehouse"}, "failed"],
  ["no real provider reference", 200, {success:true, warehouse_name:registration.warehouse_name}, "pending"],
]) {
  test(name + " does not make a warehouse ready", async (t) => {
    const f = fixture(t, httpStatus, body);
    const {data} = await (await f.request("/warehouses", {body:warehouse})).json();
    await f.flush();
    const record = (await (await f.request("/warehouses/" + data.id)).json()).data;
    assert.equal(f.calls.length, 1);
    assert.equal(record.provider_status, expectedStatus);
    assert.equal(record.provider_activated_at, null);
    assert.equal(record.provider_reference, null);
  });
}

test("a stale background failure cannot downgrade a warehouse verified in parallel", async (t) => {
  let finishServiceability;
  const pendingServiceability = new Promise((resolve) => { finishServiceability = resolve; });
  const f = fixture(t, 201, {success:true,...registration}, {mockServiceability:()=>pendingServiceability});
  const {data} = await (await f.request("/warehouses", {body:warehouse})).json();
  f.sql.prepare("UPDATE warehouses SET provider_status='active', provider_reference=?, provider_name=?, provider_activated_at=CURRENT_TIMESTAMP WHERE id=?").run(registration.warehouse_id, registration.warehouse_name, data.id);
  finishServiceability({ok:false, reason:"Synthetic lookup timed out"});
  await f.flush();
  const record = (await (await f.request("/warehouses/" + data.id)).json()).data;
  assert.equal(record.provider_status, "active");
  assert.equal(record.provider_reference, registration.warehouse_id);
  assert.equal(record.provider_error, null);
  assert.deepEqual(f.calls, []);
});

for (const [name, httpStatus, body, expectedName] of [
  ["asynchronous registration", 202, registration, registration.warehouse_name],
  ["carrier-selected name", 201, {success:true, ...registration, warehouse_name:"Carrier alias"}, "Carrier alias"],
]) {
  test("implicit registration preserves the existing API booking behavior for " + name, async (t) => {
    const f = fixture(t, httpStatus, body);
    const result = await ensureDelhiveryWarehouse(f.env, "test-client", "synthetic-bearer", {
      name: warehouse.name, line: warehouse.address, city: warehouse.city, state: warehouse.state, pincode: warehouse.pincode, phone: warehouse.contact,
    }, "fixture-request", 1000, "https://carrier.test", "test-account");
    assert.equal(result.ok, true);
    assert.equal(result.name, expectedName);
    assert.equal(result.confirmedProviderReference, null);
    assert.equal(f.calls.length, 1);
    const row = f.sql.prepare("SELECT provider_status, provider_activated_at FROM warehouses").get();
    assert.equal(row.provider_status, "pending");
    assert.equal(row.provider_activated_at, null);
  });
}
