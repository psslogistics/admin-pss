import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const from = new URL("../src/index.ts", import.meta.url);
const stubs = `
ensureShipmentInvoiceReferenceSchema = async () => {};
ensureWalletShipmentLinkSchema = async () => {};
rateLimited = async () => false;
loadStoredDelhiveryLabels = async () => [];
safeProviderRequest = async (env, provider, operation, payload, _id, clientId) => env.syntheticProvider(provider, operation, payload, clientId);
`;
const { outputFiles } = await build({
  stdin: { contents: (await readFile(from, "utf8")) + stubs, resolveDir: fileURLToPath(new URL(".", from)), loader: "ts" },
  write: false, bundle: true, platform: "node", format: "esm",
});
const { default: worker } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const pdf = Buffer.from("%PDF-1.4\nsynthetic label\n".padEnd(140, " ") + "%%EOF").toString("base64");
let counter = 0;
const clientContext = {
  profile_status: "active", audience: "client", roles: [{role_code: "client_user", scope: "client"}],
  permissions: [], active_client_ids: ["own-client"],
};
const employeeContext = {
  ...clientContext, audience: "employee", employment_status: "active",
  roles: [{role_code: "ops", scope: "employee"}],
  permissions: [{permission_key: "admin.shipments.view"}, {permission_key: "admin.tracking.view"}],
};

async function run(t, {context = clientContext, shipment = "own-shipment", format = "a4", download = false, apiScopes} = {}) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE shipments (id PRIMARY KEY, client_id, provider, pss_reference, lr_number, master_awb, tracking_number, provider_reference, provider_booking_id, provider_account_id, pieces, is_test);
    CREATE TABLE pickup_requests (shipment_id, provider_reference, created_at);
    CREATE TABLE employee_session_revocations (token_hash, expires_at);
    CREATE TABLE api_keys (id PRIMARY KEY, key_hash, client_id, expires_at, status, last_used_at);
    CREATE TABLE api_key_scopes (api_key_id, scope);
    CREATE TABLE api_key_usage (id, api_key_id, client_id, endpoint, method, status_code, bytes_in, bytes_out, request_id);
    INSERT INTO shipments VALUES ('own-shipment','own-client','delhivery','pss-test','123456','654321','123456',null,'mock-job','own-carrier-account',2,0);
    INSERT INTO shipments VALUES ('other-shipment','other-client','delhivery','pss-other','234567','765432','234567',null,'mock-job','other-carrier',1,0);
    INSERT INTO shipments VALUES ('hidden-shipment','own-client','delhivery','pss-hidden','345678','876543','345678',null,'mock-job','own-carrier-account',1,1);
  `);
  const token = "synthetic-label-token-" + ++counter;
  const auth = apiScopes ? "ApiKey " + token : "Bearer " + token;
  if (apiScopes) {
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
    sql.prepare("INSERT INTO api_keys VALUES ('mock-api',?,'own-client',null,'active',null)").run(hash);
    for (const scope of apiScopes) sql.prepare("INSERT INTO api_key_scopes VALUES ('mock-api', ?)").run(scope);
  }
  t.mock.method(globalThis, "fetch", async (target, init) => {
    assert.equal(String(target), "https://supabase.fixture.test/rest/v1/rpc/get_auth_context");
    assert.equal(init.headers.Authorization, auth);
    return Response.json({...context, user_id: "synthetic-" + counter});
  });
  const requests = [];
  const env = {
    SUPABASE_URL: "https://supabase.fixture.test", SUPABASE_PUBLISHABLE_KEY: "synthetic",
    DB: {prepare(query) {
      const stmt = sql.prepare(query);
      return {bind(...params) { return {
        first: async () => stmt.get(...params),
        all: async () => ({results: stmt.all(...params)}),
        run: async () => stmt.run(...params),
      }; }};
    }},
    async syntheticProvider(provider, operation, payload, clientId) {
      assert.equal(provider, "delhivery");
      assert.equal(operation, "labels");
      assert.equal(clientId, "own-client");
      assert.equal(payload.provider_account_id, "own-carrier-account");
      assert.equal(payload.tracking_number, "123456");
      assert.equal(payload.label_size, format);
      requests.push(operation);
      return {enabled: true, status: "accepted", providerStatus: 200, artifact: {content_type: "application/pdf", content_base64: pdf}};
    },
  };
  const response = await worker.fetch(new Request(`https://worker.fixture.test/v1/shipments/${shipment}/label?size=${format}${download ? "&download=1" : ""}`, {headers:{Authorization:auth}}), env, {waitUntil() {}});
  return {status: response.status, result: await response.json(), calls: requests.length};
}

for (const format of ["a4", "4x2", "4x2.5", "3x2"]) {
  test(`client downloads its own label from All Shipments, ${format}`, async (t) => {
    const result = await run(t, {format});
    assert.equal(result.status, 200, JSON.stringify(result.result));
    assert.equal(result.result.data.artifact.content_base64, pdf);
    assert.equal(result.calls, 1);
  });
}

const revoke = (permission_key) => [{permission_key, mode: "revoke"}];
for (const [name, options, expected] of [
  ["explicit download for own shipment", {download:true}, 200],
  ["another tenant", {shipment:"other-shipment"}, 404],
  ["hidden test shipment", {shipment:"hidden-shipment"}, 404],
  ["membership no longer active", {context:{...clientContext, active_client_ids:[]}}, 404],
  ["explicit client label revoke", {context:{...clientContext, permission_overrides:revoke("documents.label.view")}}, 403],
  ["explicit client download revoke", {download:true, context:{...clientContext, permission_overrides:revoke("documents.label.download")}}, 403],
  ["unknown audience", {context:{...clientContext, audience:"unknown"}}, 403],
  ["employee tracking alone", {context:employeeContext}, 403],
  ["employee view permission", {context:{...employeeContext, permissions:[...employeeContext.permissions,{permission_key:"admin.documents.label.view"}]}}, 200],
  ["employee view grant does not allow explicit download", {download:true, context:{...employeeContext, permissions:[...employeeContext.permissions,{permission_key:"admin.documents.label.view"}]}}, 403],
  ["employee explicit download permission", {download:true, context:{...employeeContext, permissions:[...employeeContext.permissions,{permission_key:"admin.documents.label.download"}]}}, 200],
  ["integration tracking key only", {apiScopes:["tracking.read"]}, 403],
  ["unsupported format rejected", {format:"garbage"}, 400],
]) {
  test(name, async (t) => {
    const result = await run(t, options);
    assert.equal(result.status, expected, JSON.stringify(result.result));
    assert.equal(result.calls, expected === 200 ? 1 : 0);
  });
}
