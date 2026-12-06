import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrations = path.join(root, "migrations");
const CLIENT_ID = "staging-rate-card-client-test-only";
const USER_ID = "staging-super-admin-test-only";
const TOKEN = "staging-token-test-only";
const SOURCE_CARD = "staging-source-card-test-only";

class LocalD1Statement {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params) { return new LocalD1Statement(this.db, this.sql, params); }
  all() { return { results: this.db.prepare(this.sql).all(...this.params) }; }
  first() { return this.db.prepare(this.sql).get(...this.params) ?? null; }
  run() { const result = this.db.prepare(this.sql).run(...this.params); return { success: true, meta: { changes: Number(result.changes ?? 0) } }; }
}
class LocalD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(sql) { return new LocalD1Statement(this.db, sql); }
  async batch(statements) {
    this.db.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.run());
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function jsonResponse(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }
function hash(value) { return crypto.createHash("sha256").update(value).digest("hex"); }

async function setup() {
  const db = new LocalD1();
  // Deliberately explicit bootstrap: this fixture must never silently apply
  // unrelated migrations or touch a production database.
  db.db.exec(await fs.readFile(path.join(root, "schema.sql"), "utf8"));
  for (const file of [
    "20260917_production_contract.sql",
    "20260930_delhivery_b2b_pricing.sql",
    "20260930_pricing_00_condition.sql",
    "20260930_pricing_01_charge_rule_maximum.sql",
    "20260930_pricing_source_rate_cards.sql",
  ]) db.db.exec(await fs.readFile(path.join(migrations, file), "utf8"));
  for (const column of ["source_rate_card_ids_json", "source_rate_card_object_path", "source_rate_card_filename", "source_rate_card_uploaded_at"]) {
    try { db.db.exec(`ALTER TABLE pricing_versions ADD COLUMN ${column} TEXT`); } catch (error) { if (!/duplicate column name/i.test(error.message)) throw error; }
  }
  db.db.exec(`CREATE TABLE IF NOT EXISTS provider_accounts (id TEXT PRIMARY KEY, provider TEXT, account_name TEXT, account_type TEXT, client_id TEXT, credential_secret_name TEXT, status TEXT, activation_status TEXT, available_for_clients INTEGER, booking_enabled INTEGER, tracking_enabled INTEGER, quotes_enabled INTEGER, health_status TEXT);`);
  db.db.exec(`CREATE TABLE IF NOT EXISTS provider_account_client_policies (provider_account_id TEXT, client_id TEXT, enabled INTEGER, priority INTEGER DEFAULT 1, confidence_score REAL DEFAULT 1, PRIMARY KEY(provider_account_id, client_id));`);
  db.db.prepare("INSERT INTO provider_accounts (id, provider, account_name, account_type, client_id, credential_secret_name, status, activation_status, available_for_clients, booking_enabled, tracking_enabled, quotes_enabled, health_status) VALUES (?, 'delhivery', 'Synthetic staging account', 'b2b', ?, '', 'active', 'ready', 1, 1, 1, 1, 'healthy')").run("staging-provider-account", CLIENT_ID);
  db.db.prepare("INSERT INTO provider_account_client_policies (provider_account_id, client_id, enabled, priority, confidence_score) VALUES (?, ?, 1, 1, 1)").run("staging-provider-account", CLIENT_ID);
  const apiKey = "staging-api-key-test-only";
  db.db.prepare("INSERT INTO api_keys (id, client_id, name, key_prefix, key_hash, environment, status, created_by_user_id) VALUES (?, ?, ?, ?, ?, 'test', 'active', ?)").run("staging-key-id", CLIENT_ID, "staging acceptance", apiKey.slice(0, 8), hash(apiKey), USER_ID);
  db.db.prepare("INSERT INTO api_key_scopes (api_key_id, scope) VALUES (?, ?)").run("staging-key-id", "quotes.create");
  db.db.prepare("INSERT INTO delhivery_b2b_pincode_zones (pincode, facility_city, facility_state, oda, source_filename) VALUES (?, ?, ?, 0, ?), (?, ?, ?, 0, ?)").run("110001", "Delhi", "Delhi", "synthetic", "201301", "Noida", "Uttar Pradesh", "synthetic");
  return { db, apiKey };
}

function authFetch(input, init) {
  const url = String(input);
  if (url.includes("/rest/v1/rpc/get_auth_context")) return Promise.resolve(jsonResponse({ user_id: USER_ID, profile_status: "active", employment_status: "active", roles: [{ role_code: "super_admin", scope: "system" }], permissions: [], active_client_ids: [CLIENT_ID], audience: "system" }));
  if (url.includes("/rest/v1/rate_cards")) return Promise.resolve(jsonResponse([{ id: SOURCE_CARD, account_code: "other", object_path: "synthetic/rate-card", original_filename: "synthetic.csv", updated_at: new Date().toISOString() }]));
  throw new Error(`unexpected network call in isolated test: ${url}`);
}

async function workerForTest() {
  const { db, apiKey } = await setup();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = authFetch;
  const bundlePath = path.join(os.tmpdir(), "pss-staging-worker-test.mjs");
  await build({ entryPoints: [path.join(root, "src", "index.ts")], bundle: true, format: "esm", platform: "node", outfile: bundlePath, logLevel: "silent" });
  const { default: worker } = await import(`${pathToFileURL(bundlePath).href}?${Date.now()}`);
  const env = { DB: db, API_KEY_PEPPER: "local-pilot-pepper", ENVIRONMENT: "staging", KYC_TEST_MODE: "true", KYC_TEST_CLIENT_IDS: CLIENT_ID, SUPABASE_URL: "http://isolated.test", SUPABASE_PUBLISHABLE_KEY: "test", ALLOWED_ORIGINS: "http://localhost:8787", ENABLE_PROVIDER_CALLS: "false", DELHIVERY_ENABLE_SHIPMENT_CREATION: "false", DELHIVERY_ENABLE_PICKUP_CREATION: "false" };
  const request = (url, init = {}) => worker.fetch(new Request(`http://localhost${url}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) } }), env, { waitUntil() {}, passThroughOnException() {} });
  return { db, apiKey, request, restore: () => { globalThis.fetch = originalFetch; } };
}

test("isolated Worker HTTP pricing publication, quote resolution, and invalid retention", async () => {
  const { db, apiKey, request, restore } = await workerForTest();
  try {
    const zones = ["N1", "N2", "N3", "N4", "C1", "C2", "W1", "W2", "S1", "S2", "S3", "S4", "E1", "E2", "NE1", "NE2"];
    const matrix = zones.flatMap((origin) => zones.map((destination) => ({ origin_zone: origin, destination_zone: destination, rate_per_kg: origin === "N1" && destination === "N1" ? 1 : origin === "N1" && destination === "N2" ? 2 : 3 })));
    const legacyZones = ["N1", "N2", "E", "NE", "W1", "W2", "S1", "S2", "Central"];
    const legacyMatrix = legacyZones.flatMap((origin) => legacyZones.map((destination) => ({ origin_zone: origin, destination_zone: destination, rate_per_kg: 11 })));
    const rules = [{ code: "docket", label: "Docket", calculation_type: "fixed", value: 50, basis: "freight", display_order: 10 }, { code: "fuel", label: "Fuel", calculation_type: "percent", value: 10, basis: "freight", display_order: 20 }, { code: "minimum_freight", label: "Minimum", calculation_type: "minimum", value: 350, basis: "freight_plus_docket", display_order: 60 }];
    const publish = await request("/v1/pricing/versions", { method: "POST", headers: { "Idempotency-Key": "staging-publish-1" }, body: JSON.stringify({ client_id: CLIENT_ID, source_rate_card_ids: { other: SOURCE_CARD }, rate_matrices: { other: matrix, "04": legacyMatrix }, charge_rules: rules, status: "active" }) });
    if (publish.status !== 201) console.log("publish failure", publish.status, await publish.clone().text());
    assert.equal(publish.status, 201);
    const versionId = (await publish.json()).data.id;
    // Issued-key compatibility: preserve the pre-pepper hash, accept the
    // newer salted hash, and keep tenant and scope boundaries unchanged.
    for (const fixture of [
      { id: "salted", token: "synthetic-salted-key", stored: hash("synthetic-salted-keylocal-pilot-pepper"), status: "active", expires: null },
      { id: "expired", token: "synthetic-expired-key", stored: hash("synthetic-expired-key"), status: "active", expires: "2000-01-01T00:00:00Z" },
      { id: "revoked", token: "synthetic-revoked-key", stored: hash("synthetic-revoked-key"), status: "revoked", expires: null },
    ]) {
      db.db.prepare("INSERT INTO api_keys (id, client_id, name, key_prefix, key_hash, environment, status, expires_at, created_by_user_id) VALUES (?,?,?,?,?,'test',?,?,?)")
        .run(fixture.id, CLIENT_ID, "Synthetic test key", "test", fixture.stored, fixture.status, fixture.expires, USER_ID);
    }
    for (const key of [apiKey, "synthetic-salted-key"]) {
      const me = await request("/v1/me", { headers: { Authorization: "ApiKey " + key } });
      assert.equal(me.status, 200);
      assert.equal((await me.json()).client_id, CLIENT_ID);
    }
    for (const key of ["synthetic-expired-key", "synthetic-revoked-key"]) {
      assert.equal((await request("/v1/me", { headers: { Authorization: "ApiKey " + key } })).status, 401);
    }
    const restricted = await request("/v1/pricing/quotes", { method: "POST", headers: { Authorization: "ApiKey synthetic-salted-key" }, body: JSON.stringify({
      client_id: CLIENT_ID, origin_pincode: "110001", destination_pincode: "201301", actual_weight_kg: 20, preview_only: true,
    }) });
    assert.equal(restricted.status, 403, "a valid key still needs the quotes.create scope");
    const quote = await request("/v1/pricing/quotes", { method: "POST", headers: { Authorization: `ApiKey ${apiKey} ` }, body: JSON.stringify({ client_id: CLIENT_ID, origin_pincode: "110001", destination_pincode: "201301", actual_weight_kg: 20, volumetric_weight_kg: 0, invoice_value: 1000, preview_only: true }) });
    assert.equal(quote.status, 200);
    const quoteBody = (await quote.json()).data;
    assert.equal(quoteBody.versionId, versionId);
    assert.equal(quoteBody.lines.find((line) => line.code === "freight").amount, 20);
    assert.equal(quoteBody.pricing_matrix_scope, "other");

    const exactQuote = await request("/v1/pricing/quotes", { method: "POST", body: JSON.stringify({ client_id: CLIENT_ID, account_code: "04", origin_pincode: "110001", destination_pincode: "201301", actual_weight_kg: 20, volumetric_weight_kg: 0, invoice_value: 1000, preview_only: true }) });
    assert.equal(exactQuote.status, 200);
    const exactBody = (await exactQuote.json()).data;
    assert.equal(exactBody.versionId, versionId);
    assert.equal(exactBody.pricing_matrix_scope, "04");
    assert.equal(exactBody.lines.find((line) => line.code === "freight").amount, 220);

    const invalid = await request("/v1/pricing/versions", { method: "POST", headers: { "Idempotency-Key": "staging-invalid-1" }, body: JSON.stringify({ client_id: CLIENT_ID, source_rate_card_ids: { other: SOURCE_CARD }, rate_matrices: { other: matrix.slice(0, -1) }, charge_rules: rules, status: "active" }) });
    assert.equal(invalid.status, 400);
    const retained = db.db.prepare("SELECT id, status FROM pricing_versions WHERE client_id = ? AND status = 'active'").get(CLIENT_ID);
    assert.equal(retained.id, versionId);
    assert.equal(retained.status, "active");

    const requote = await request("/v1/pricing/quotes", { method: "POST", body: JSON.stringify({ client_id: CLIENT_ID, account_code: "04", origin_pincode: "110001", destination_pincode: "201301", actual_weight_kg: 20, volumetric_weight_kg: 0, invoice_value: 1000, preview_only: true }) });
    assert.equal(requote.status, 200);
    const unchanged = (await requote.json()).data;
    assert.equal(unchanged.versionId, versionId);
    assert.equal(unchanged.pricing_matrix_scope, "04");
    assert.deepEqual(unchanged.lines, exactBody.lines);
    // Real HTTP handlers: provider-account defaults, explicit override, draft
    // isolation and non-ODA behavior. The fixture never contacts a courier.
    assert.equal(unchanged.lines.some((line) => line.code === "oda"), false);
    db.db.prepare("UPDATE delhivery_b2b_pincode_zones SET oda = 1 WHERE pincode = ?").run("201301");
    const quoteFor = async (account, weight = 20) => {
      const response = await request("/v1/pricing/quotes", { method: "POST", body: JSON.stringify({
        client_id: CLIENT_ID, account_code: account, origin_pincode: "110001", destination_pincode: "201301",
        actual_weight_kg: weight, volumetric_weight_kg: 0, invoice_value: 1000, preview_only: true,
      }) });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).data;
    };
    const odaOn = (result) => result.lines.find((line) => line.code === "oda")?.amount;
    const defaultQuote = await quoteFor("04");
    assert.equal(defaultQuote.versionId, versionId);
    assert.equal(odaOn(defaultQuote), 750);
    assert.equal(odaOn(await quoteFor("PSSBOOKSCFT10 B2BC")), 500);
    assert.equal(odaOn(await quoteFor("PSSBOOKCFT10 B2BC")), 500);
    assert.equal(odaOn(await quoteFor("PSSBOOKSCFT10 B2BC", 300)), 900, "the per-kg charge still wins above the minimum");

    const draftPayload = { client_id: CLIENT_ID, source_rate_card_ids: { other: SOURCE_CARD },
      rate_matrices: { other: matrix, "04": legacyMatrix }, charge_rules: rules, status: "draft" };
    const update = (value, key, authorization) => request("/v1/pricing/versions", {
      method: "POST", headers: { "Idempotency-Key": key, ...(authorization ? { Authorization: authorization } : {}) },
      body: JSON.stringify({ ...draftPayload, oda_minimum_override: value }),
    });
    for (const [index, value] of [-5, 0.001, "500"].entries()) {
      assert.equal((await update(value, "oda-invalid-" + index)).status, 400);
    }
    assert.equal((await update(625.50, "oda-client-denied", "ApiKey " + apiKey)).status, 403);
    const draft = await update(625.50, "oda-draft");
    assert.equal(draft.status, 201, await draft.clone().text());
    const draftId = (await draft.json()).data.id;
    const detail = await request("/v1/pricing/versions/" + draftId);
    assert.equal(detail.status, 200, await detail.clone().text());
    const detailBody = (await detail.json()).data;
    assert.equal(detailBody.oda_minimum_override, 625.50);
    assert.ok(detailBody.charge_rules.every((rule) => rule.code !== "oda_client_minimum_override"));
    assert.equal(odaOn(await quoteFor("PSSBOOKSCFT10 B2BC")), 500, "a draft must not alter customer charges");
    const activated = await request("/v1/pricing/versions/" + draftId + "/publish", {
      method: "POST", headers: { "Idempotency-Key": "oda-activate" }, body: "{}",
    });
    assert.equal(activated.status, 200, await activated.clone().text());
    const overridden = await quoteFor("PSSBOOKSCFT10 B2BC");
    assert.equal(overridden.versionId, draftId);
    assert.equal(odaOn(overridden), 625.50);
    assert.equal(odaOn(await quoteFor("04")), 625.50);
    // Dedicated ODA-only edit cannot alter a customer's freight matrices,
    // GST, divisor, source file, or other charges, even if they are non-default.
    db.db.prepare("UPDATE pricing_versions SET volumetric_divisor=4000, gst_percent=12 WHERE id=?").run(draftId);
    const getVersion = async (id) => {
      const res = await request("/v1/pricing/versions/" + id);
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()).data;
    };
    const beforeOdaEdit = await getVersion(draftId);
    const odaEdit = (id, override, key, authorization) => request("/v1/pricing/versions/" + id + "/oda-minimum", {
      method: "POST", headers: { "Idempotency-Key": key, ...(authorization ? { Authorization: authorization } : {}) },
      body: JSON.stringify({ oda_minimum_override: override }),
    });
    assert.equal((await odaEdit(draftId, 400, "deny-live-key-policy-edit", "ApiKey " + apiKey)).status, 403);
    assert.equal((await odaEdit(draftId, -1, "invalid-oda-only")).status, 400);
    const edit = await odaEdit(draftId, 575, "oda-only-1");
    assert.equal(edit.status, 201, await edit.clone().text());
    const editId = (await edit.json()).data.id;
    assert.equal((await (await odaEdit(draftId, 575, "oda-only-1")).json()).data.id, editId);
    assert.equal((await odaEdit(draftId, 600, "oda-only-stale")).status, 409);
    const afterOdaEdit = await getVersion(editId);
    assert.equal(afterOdaEdit.version.volumetric_divisor, 4000);
    assert.equal(afterOdaEdit.version.gst_percent, 12);
    assert.equal(afterOdaEdit.version.source_rate_card_id, beforeOdaEdit.version.source_rate_card_id);
    assert.deepEqual(afterOdaEdit.rate_matrices, beforeOdaEdit.rate_matrices);
    assert.deepEqual(afterOdaEdit.charge_rules, beforeOdaEdit.charge_rules);
    assert.equal(afterOdaEdit.oda_minimum_override, 575);
    assert.equal(odaOn(await quoteFor("PSSBOOKSCFT10 B2BC")), 575);

    const reset = await odaEdit(editId, null, "oda-only-reset");
    assert.equal(reset.status, 201, await reset.clone().text());
    assert.equal((await getVersion((await reset.json()).data.id)).oda_minimum_override, null);
    assert.equal(odaOn(await quoteFor("PSSBOOKSCFT10 B2BC")), 500);
    assert.equal(odaOn(await quoteFor("04")), 750);
    assert.equal((await getVersion(draftId)).oda_minimum_override, 625.50, "previous policy remains attached to its retired version");
  } finally { restore(); }
});
