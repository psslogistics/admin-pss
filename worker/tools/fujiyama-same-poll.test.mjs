import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Exercise the actual Worker route, handoff query, and document persistence.
// Only auth, provider transport, normal bootstrapping and billing are stubbed.
const from = new URL("../src/index.ts", import.meta.url);
const overrides = `
authenticate = async (request) => {
  const role = request.headers.get("authorization");
  const clientId = role === "Bearer reverse" ? FUJIYAMA_REVERSE_CLIENT_ID : FUJIYAMA_FORWARD_CLIENT_ID;
  return {kind:"api", clientId, clientIds:new Set([clientId]), scopes:new Set(role === "Bearer no-scope" ? [] : ["tracking.read"]), roles:new Set(), permissions:new Set(), system:false};
};
ensureShipmentInvoiceReferenceSchema = async () => {};
ensureWalletShipmentLinkSchema = async () => {};
rateLimited = async () => false;
completeConfirmedShipmentBilling = async () => {};
safeProviderRequest = async (env, provider, operation, payload, _id, clientId) => env.syntheticProvider(provider, operation, payload, clientId);
export { FUJIYAMA_FORWARD_CLIENT_ID, FUJIYAMA_REVERSE_CLIENT_ID };
`;
const { outputFiles } = await build({
  stdin: { contents: (await readFile(from, "utf8")) + overrides, resolveDir: fileURLToPath(new URL(".", from)), loader: "ts" },
  write: false, bundle: true, platform: "node", format: "esm",
});
const { default: worker, FUJIYAMA_FORWARD_CLIENT_ID: forward, FUJIYAMA_REVERSE_CLIENT_ID: reverse } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"),
);

function fixture(t, { lr = null, awb = null, job = "test-job", publish = true, tenant = forward, available = true } = {}) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE shipments (id PRIMARY KEY, client_id, order_id, status, provider, provider_booking_id, provider_sync_status, tracking_number, lr_number, master_awb, provider_reference, updated_at, provider_account_id, pieces, provider_retry_at, provider_booking_payload_json, provider_last_error);
    CREATE TABLE shipment_documents (id PRIMARY KEY, shipment_id, client_id, original_filename, content_type, file_size_bytes, created_at DEFAULT CURRENT_TIMESTAMP, object_key, uploaded_by_user_id);
  `);
  sql.prepare("INSERT INTO shipments (id,client_id,order_id,status,provider,provider_booking_id,provider_sync_status,lr_number,master_awb,provider_account_id,pieces) VALUES ('test-shipment',?,'test-order','booked','delhivery',?,'pending',?,?,'test-account',1)").run(tenant, job, lr, awb);
  const requests = [];
  const puts = [];
  const pdf = Buffer.from("%PDF-1.4\nfixture\n".padEnd(128, " ") + "%%EOF").toString("base64");
  const env = {
    DB: {prepare(query) {
      const stmt = sql.prepare(query);
      return { bind(...params) { return {first: async () => stmt.get(...params), all: async () => ({results: stmt.all(...params)}), run: async () => stmt.run(...params)}; } };
    }},
    FILES: {put: async (...args) => { puts.push(args); }, delete: async () => {}},
    async syntheticProvider(provider, operation, payload, clientId) {
      assert.equal(provider, "delhivery");
      assert.equal(payload.shipment_id, "test-shipment");
      assert.equal(payload.provider_account_id, "test-account");
      assert.equal(clientId, tenant);
      requests.push(operation);
      if (operation === "shipment_status") {
        assert.equal(payload.provider_booking_id, "test-job");
        if (publish) sql.prepare("UPDATE shipments SET lr_number=COALESCE(lr_number,'12345'), master_awb=COALESCE(master_awb,'67890') WHERE id=? AND client_id=?").run("test-shipment", tenant);
        return {status: publish ? "accepted" : "pending"};
      }
      assert.ok(["lr_copy", "labels"].includes(operation), "Never submit another booking");
      assert.equal(payload.tracking_number, "12345");
      return available ? {status: "accepted", artifact: {content_base64: pdf, content_type: "application/pdf"}} : {status: "pending"};
    },
  };
  return { requests, puts, get: (query = "?refresh_provider=1", key = "forward") => worker.fetch(
    new Request("https://unit.test/v1/fujiyama/shipments/test-shipment" + query, {headers: {authorization: "Bearer " + key}}),
    env, {waitUntil() {}},
  ) };
}

for (const [key, tenant] of [["forward", forward], ["reverse", reverse]]) {
  test(`the ${key} poll returns issued LR/AWB and downloadable documents together`, async (t) => {
    const f = fixture(t, { tenant });
    const response = await f.get("?refresh_provider=1", key);
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.lr_number, "12345");
    assert.equal(data.master_awb, "67890");
    assert.equal(data.handoff_status, "ready");
    assert.equal(data.documents.length, 2);
    assert.ok(data.documents.every((document) => document.download_path.startsWith("/v1/documents/")));
    assert.equal(f.requests[0], "shipment_status");
    assert.deepEqual(f.requests.slice(1).sort(), ["labels", "lr_copy"]);
    assert.equal(f.puts.length, 2);
    assert.ok(f.puts.every(([path]) => path.startsWith(`clients/${tenant}/shipments/test-shipment/`)));
    assert.match(response.headers.get("cache-control"), /\bno-store\b/);
    const retry = await f.get("?refresh_provider=1", key);
    assert.equal((await retry.json()).data.handoff_status, "ready");
    assert.equal(f.requests.length, 3, "Do not repeat carrier work for stored handoff");
    assert.equal(f.puts.length, 2, "Do not store duplicate files on repeated poll");
  });
}

test("no carrier call when an ordinary poll has no stored references", async (t) => {
  const f = fixture(t);
  const response = await f.get("");
  assert.equal((await response.json()).data.handoff_status, "pending");
  assert.deepEqual(f.requests, []);
  assert.match(response.headers.get("cache-control"), /\bno-store\b/);
});

test("an unpublished LR remains pending without placeholder references", async (t) => {
  const f = fixture(t, { publish: false });
  const { data } = await (await f.get()).json();
  assert.equal(data.handoff_status, "pending");
  assert.equal(data.lr_number, null);
  assert.equal(data.master_awb, null);
  assert.deepEqual(f.requests, ["shipment_status"]);
  assert.equal(f.puts.length, 0);
});

test("issued references are available even when carrier PDFs remain pending", async (t) => {
  const f = fixture(t, { available: false });
  const { data } = await (await f.get()).json();
  assert.equal(data.handoff_status, "pending");
  assert.equal(data.lr_number, "12345");
  assert.equal(data.master_awb, "67890");
  assert.equal(data.documents.length, 0);
  assert.equal(f.puts.length, 0);
});

test("a scoped customer cannot poll another account or without a read scope", async (t) => {
  const f = fixture(t);
  assert.equal((await f.get("?refresh_provider=1", "reverse")).status, 404);
  assert.equal((await f.get("?refresh_provider=1", "no-scope")).status, 403);
  assert.deepEqual(f.requests, []);
});

for (const [first, lr, awb] of [["LR", "12345", null], ["master AWB", null, "67890"]]) {
  test(`an explicit refresh fills the missing reference when ${first} arrived first`, async (t) => {
    const f = fixture(t, { lr, awb });
    const ordinary = (await (await f.get("")).json()).data;
    assert.equal(ordinary.handoff_status, "pending");
    assert.equal(ordinary.lr_number, lr);
    assert.equal(ordinary.master_awb, awb);
    assert.ok(!f.requests.includes("shipment_status"));
    const refresh = (await (await f.get()).json()).data;
    assert.equal(f.requests.filter((request) => request === "shipment_status").length, 1);
    assert.equal(refresh.lr_number, "12345");
    assert.equal(refresh.master_awb, "67890");
    assert.equal(refresh.handoff_status, "ready");
    assert.equal(refresh.documents.length, 2);
    assert.equal(f.puts.length, 2);
    assert.equal((await (await f.get()).json()).data.handoff_status, "ready");
    assert.equal(f.requests.filter((request) => request === "shipment_status").length, 1);
    assert.equal(f.puts.length, 2);
  });
}

test("partial handoff without an accepted job never submits a status request", async (t) => {
  const f = fixture(t, { awb: "67890", job: null });
  const { data } = await (await f.get()).json();
  assert.equal(data.handoff_status, "pending");
  assert.equal(data.lr_number, null);
  assert.equal(data.master_awb, "67890");
  assert.deepEqual(f.requests, []);
});
