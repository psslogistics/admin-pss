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
    if (this.beforePricingBatch && statements.some(statement=>statement.sql.includes("INSERT INTO pricing_versions"))) await this.beforePricingBatch();
    if (this.beforeActivationBatch && statements.some(statement=>statement.sql.includes("DELETE FROM pricing_charge_rules"))) await this.beforeActivationBatch();
    this.db.exec("BEGIN");
    try {
      const results = statements.map((statement) => {
        if(this.failMatrixWrite && statement.sql.includes("INSERT INTO pricing_rate_matrix")) { this.failMatrixWrite=false; throw Error("synthetic failure during tariff batch"); }
        if(this.failActivationWrite && statement.sql.includes("DELETE FROM pricing_charge_rules")) { this.failActivationWrite=false; throw Error("synthetic failure during draft activation"); }
        return statement.run();
      });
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

let sourceWaiters=[], sourceGateTarget=0;
function sourceGate(count){sourceGateTarget=count;sourceWaiters=[];}
function authFetch(input, init) {
  const url = String(input);
  if (url.includes("/rest/v1/rpc/get_auth_context")) return Promise.resolve(jsonResponse({ user_id: USER_ID, profile_status: "active", employment_status: "active", roles: [{ role_code: "super_admin", scope: "system" }], permissions: [], active_client_ids: [CLIENT_ID], audience: "system" }));
  if (url.includes("/rest/v1/rate_cards") && url.includes("normalized_matrix_json")) {
    const query = new URL(url).searchParams;
    if (query.get("account_code") !== "eq.04" || query.get("client_id") !== "eq." + CLIENT_ID) return Promise.resolve(jsonResponse([]));
    const zones = ["N1", "N2", "E", "NE", "W1", "W2", "S1", "S2", "Central"];
    return Promise.resolve(jsonResponse([{ id: "replacement-source", account_code: "04", object_path: "synthetic/replacement", original_filename: "replacement.csv", updated_at: "2026-12-08T08:00:00Z", normalization_status: "normalized", normalized_matrix_json: zones.flatMap(origin => zones.map(destination => ({ origin_zone: origin, destination_zone: destination, rate_per_kg: 12 }))) }]));
  }
  if (url.includes("/rest/v1/rate_cards")) {
    if(!sourceGateTarget)return Promise.resolve(jsonResponse([{id:SOURCE_CARD,account_code:"other",object_path:"synthetic/rate-card",original_filename:"synthetic.csv",updated_at:"2026-12-24T08:00:00Z"}]));
    return new Promise(resolve=>{
      sourceWaiters.push(()=>resolve(jsonResponse([{id:SOURCE_CARD,account_code:"other",object_path:"synthetic/rate-card",original_filename:"synthetic.csv",updated_at:"2026-12-24T08:00:00Z"}])));
      if(sourceWaiters.length===sourceGateTarget) { const waiters=sourceWaiters;sourceWaiters=[];sourceGateTarget=0;waiters.forEach(fn=>fn()); }
    });
  }
  throw new Error(`unexpected network call in isolated test: ${url}`);
}

async function workerForTest() {
  const { db, apiKey } = await setup();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = authFetch;
  const bundlePath = path.join(os.tmpdir(), "pss-pricing-race-worker-test.mjs");
  await build({ entryPoints: [path.join(root, "src", "index.ts")], bundle: true, format: "esm", platform: "node", outfile: bundlePath, logLevel: "silent" });
  const { default: worker } = await import(`${pathToFileURL(bundlePath).href}?${Date.now()}`);
  const env = { DB: db, API_KEY_PEPPER: "local-pilot-pepper", ENVIRONMENT: "staging", KYC_TEST_MODE: "true", KYC_TEST_CLIENT_IDS: CLIENT_ID, SUPABASE_URL: "http://isolated.test", SUPABASE_PUBLISHABLE_KEY: "test", ALLOWED_ORIGINS: "http://localhost:8787", ENABLE_PROVIDER_CALLS: "false", DELHIVERY_ENABLE_SHIPMENT_CREATION: "false", DELHIVERY_ENABLE_PICKUP_CREATION: "false" };
  const request = (url, init = {}) => worker.fetch(new Request(`http://localhost${url}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) } }), env, { waitUntil() {}, passThroughOnException() {} });
  return { db, apiKey, request, restore: () => { globalThis.fetch = originalFetch; } };
}


test("shared pricing duplicate publication must produce one durable result",{timeout:10000},async()=>{
 const {db,request,restore}=await workerForTest();
 try{
   const zones=["N1","N2","N3","N4","C1","C2","W1","W2","S1","S2","S3","S4","E1","E2","NE1","NE2"];
   const matrix=zones.flatMap(origin_zone=>zones.map(destination_zone=>({origin_zone,destination_zone,rate_per_kg:6})));
   const payload={client_id:CLIENT_ID,source_rate_card_ids:{other:SOURCE_CARD},rate_matrices:{other:matrix},charge_rules:[{code:"docket",label:"Docket",calculation_type:"fixed",value:50,basis:"freight",display_order:10}],status:"active"};
   const publish=()=>request("/v1/pricing/versions",{method:"POST",headers:{"Idempotency-Key":"synthetic-shared-race"},body:JSON.stringify(payload)});
   sourceGate(8);
   const responses=await Promise.all(Array.from({length:8},()=>publish()));
   const versions=db.db.prepare("SELECT id,status FROM pricing_versions WHERE client_id=?").all(CLIENT_ID);
   console.log("synthetic race results",responses.map(r=>r.status),"pricing rows",versions.length,"active",versions.filter(v=>v.status==="active").length);
   assert.equal(versions.length,1,"duplicate concurrent attempts may never create multiple versions");
   assert.equal(new Set(await Promise.all(responses.map(r=>r.json().then(b=>b.data?.id)))).size,1);
   assert(responses.every(response=>response.status===201));
 }finally{restore();}
});
test("same-key different requests conflict; expected active revision and source preserve exact historical and current rates",{timeout:10000},async()=>{
 const {db,request,restore}=await workerForTest();
 try {
   const zones=["N1","N2","N3","N4","C1","C2","W1","W2","S1","S2","S3","S4","E1","E2","NE1","NE2"];
   const oldZones=["N1","N2","E","NE","W1","W2","S1","S2","Central"];
   const matrix=(n,z=zones)=>z.flatMap(origin_zone=>z.map(destination_zone=>({origin_zone,destination_zone,rate_per_kg:n})));
   const payload={client_id:CLIENT_ID,source_rate_card_ids:{other:SOURCE_CARD},rate_matrices:{other:matrix(6),"04":matrix(12,oldZones)},charge_rules:[{code:"docket",label:"Docket",calculation_type:"fixed",value:50,basis:"freight",display_order:10}],status:"active"};
   const post=(body,key)=>request("/v1/pricing/versions",{method:"POST",headers:{"Idempotency-Key":key},body:JSON.stringify(body)});
   const versions=()=>db.db.prepare("SELECT id,status FROM pricing_versions WHERE client_id=? ORDER BY id").all(CLIENT_ID);
   const matrixRows=(id)=>db.db.prepare("SELECT account_scope,origin_zone,destination_zone,rate_per_kg FROM pricing_rate_matrix WHERE version_id=? ORDER BY account_scope,origin_zone,destination_zone").all(id);
   const result=await post({...payload,expected_active_version_id:null},"initial");
   assert.equal(result.status,201,await result.clone().text());const initial=(await result.json()).data.id;const initialRates=matrixRows(initial);
   const oldRule={id:"synthetic-account-specific-charge",version_id:initial,code:"manual_client_charge:04:oda",label:"Synthetic agreed ODA",calculation_type:"fixed",value:575,basis:"freight",enabled:1,display_order:60};
   db.db.prepare("INSERT INTO pricing_charge_rules (id,version_id,code,label,calculation_type,value,basis,enabled,display_order) VALUES (?,?,?,?,?,?,?,?,?)").run(oldRule.id,oldRule.version_id,oldRule.code,oldRule.label,oldRule.calculation_type,oldRule.value,oldRule.basis,oldRule.enabled,oldRule.display_order);
   const next={...payload,expected_active_version_id:initial,expected_source_rate_card_updated_at:"2026-12-24T08:00:00Z",rate_matrices:{other:matrix(7),"04":matrix(12,oldZones)}};
   const changed={...next,rate_matrices:{other:matrix(9),"04":matrix(12,oldZones)}};
   let waits=[];db.beforePricingBatch=()=>new Promise(resolve=>{waits.push(resolve);if(waits.length===2){db.beforePricingBatch=null;waits.splice(0).forEach(fn=>fn());}});
   sourceGate(2);
   const same=await Promise.all([post(next,"same-key-change"),post(changed,"same-key-change")]);
   assert.deepEqual(same.map(x=>x.status).sort(),[201,409]);assert.equal((await same.find(x=>x.status===409).json()).error.code,"IDEMPOTENCY_KEY_REUSED");
   assert.equal(versions().length,2);assert.deepEqual(matrixRows(initial),initialRates,"historical lane entries immutable");
   const active=versions().find(v=>v.status==="active").id;
   assert.deepEqual(matrixRows(active).filter(r=>r.account_scope==="04"),initialRates.filter(r=>r.account_scope==="04"),"exact courier matrix carried unchanged");
   assert.equal(db.db.prepare("SELECT value FROM pricing_charge_rules WHERE version_id=? AND code=?").get(active,oldRule.code).value,575);
   assert.equal(db.db.prepare("SELECT value FROM pricing_charge_rules WHERE version_id=? AND code=?").get(initial,oldRule.code).value,575);
   assert.equal((await post({...next,expected_active_version_id:initial},"explicit-stale-version")).status,409);
   assert.equal((await post({...next,expected_active_version_id:active,expected_source_rate_card_updated_at:"2026-12-25T08:00:00Z"},"explicit-stale-source")).status,409);
   assert.equal(versions().length,2);
   const roundA={...next,expected_active_version_id:active,rate_matrices:{other:matrix(10),"04":matrix(12,oldZones)}};
   const roundB={...roundA,rate_matrices:{other:matrix(11),"04":matrix(12,oldZones)}};
   waits=[];db.beforePricingBatch=()=>new Promise(resolve=>{waits.push(resolve);if(waits.length===2){db.beforePricingBatch=null;waits.splice(0).forEach(fn=>fn());}});
   sourceGate(2);
   const different=await Promise.all([post(roundA,"different-A"),post(roundB,"different-B")]);
   assert.deepEqual(different.map(x=>x.status).sort(),[201,409]);assert.equal(versions().length,3);assert.equal(versions().filter(r=>r.status==="active").length,1);
   const latest=versions().find(v=>v.status==="active").id;
   const stableVersions=versions(),stableRates=matrixRows(latest),stableCache=db.db.prepare("SELECT COUNT(*) AS n FROM idempotency_keys").get().n;
   db.failMatrixWrite=true;
   assert.equal((await post({...roundA,expected_active_version_id:latest},"isolated-batch-failure")).status,500);
   assert.deepEqual(versions(),stableVersions);assert.deepEqual(matrixRows(latest),stableRates);
   assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM idempotency_keys").get().n,stableCache,"failed batch leaves no success cache or partial version");
   assert.equal((await post({...roundA,expected_active_version_id:latest},"isolated-batch-failure")).status,201,"failed transaction can safely retry");
   assert.equal(versions().length,4);assert.deepEqual(matrixRows(initial),initialRates);
   console.log("Concurrent payload mismatch 409, different-key expected revision 201/409, stale source/revision 409, exact courier/history/charge unchanged, injected write rollback and retry passed.");
 } finally{restore();}
});
test("concurrent activation of the same saved draft must preserve copied courier overrides",{timeout:10000},async()=>{
 const {db,request,restore}=await workerForTest();
 try{
   const zones=["N1","N2","N3","N4","C1","C2","W1","W2","S1","S2","S3","S4","E1","E2","NE1","NE2"];
   const matrix=zones.flatMap(origin_zone=>zones.map(destination_zone=>({origin_zone,destination_zone,rate_per_kg:6})));
   const accountZones=["N1","N2","E","NE","W1","W2","S1","S2","Central"];
   const exact=accountZones.flatMap(origin_zone=>accountZones.map(destination_zone=>({origin_zone,destination_zone,rate_per_kg:12})));
   const base={client_id:CLIENT_ID,source_rate_card_ids:{other:SOURCE_CARD},rate_matrices:{other:matrix,"04":exact},charge_rules:[{code:"docket",label:"Docket",calculation_type:"fixed",value:50,basis:"freight",display_order:10}]};
   const post=(body,key)=>request("/v1/pricing/versions",{method:"POST",headers:{"Idempotency-Key":key},body:JSON.stringify(body)});
   const initial=await post({...base,status:"active"},"active");assert.equal(initial.status,201);const initialId=(await initial.json()).data.id;
   const agreed=[["oda",575],["owner_risk",25],["carrier_risk",150],["appointment_delivery",650],["__volumetric_divisor",2832]];
   for(const [code,value] of agreed) db.db.prepare("INSERT INTO pricing_charge_rules (id,version_id,code,label,calculation_type,value,basis,enabled,display_order) VALUES (?,?,?,?,?,?,?,?,?)").run("synthetic-"+code,initialId,"manual_client_charge:04:"+code,"Agreed "+code,"fixed",value,"freight",1,60);
   const scoped=(id)=>db.db.prepare("SELECT code,label,calculation_type,value,basis,enabled,display_order FROM pricing_charge_rules WHERE version_id=? AND substr(code,1,21)='manual_client_charge:' ORDER BY code").all(id);
   const initialScoped=scoped(initialId);assert.equal(initialScoped.length,agreed.length);
   const exactRows=(id)=>db.db.prepare("SELECT account_scope,origin_zone,destination_zone,rate_per_kg FROM pricing_rate_matrix WHERE version_id=? AND account_scope='04' ORDER BY origin_zone,destination_zone").all(id);
   const initialExact=exactRows(initialId);assert.equal(initialExact.length,81);
   const d=await post({...base,status:"draft"},"draft");assert.equal(d.status,201);const draftId=(await d.json()).data.id;
   let waiting=[];db.beforeActivationBatch=()=>new Promise(resolve=>{waiting.push(resolve);if(waiting.length===2){db.beforeActivationBatch=null;waiting.splice(0).forEach(fn=>fn());}});
   const activate=()=>request("/v1/pricing/versions/"+draftId+"/publish",{method:"POST",headers:{"Idempotency-Key":"same-activation"},body:JSON.stringify({expected_active_version_id:initialId})});
   const responses=await Promise.all([activate(),activate()]);
   console.log("activation statuses",responses.map(r=>r.status),"copied scoped charges",scoped(draftId).length);
   assert(responses.every(r=>r.status===200));assert.deepEqual(scoped(draftId),initialScoped);assert.deepEqual(scoped(initialId),initialScoped,"historical policy remains untouched");
   assert.deepEqual(exactRows(draftId),initialExact);assert.deepEqual(exactRows(initialId),initialExact);
   const changedReplay=await request("/v1/pricing/versions/"+draftId+"/publish",{method:"POST",headers:{"Idempotency-Key":"same-activation"},body:JSON.stringify({expected_active_version_id:"different"})});assert.equal(changedReplay.status,409);assert.equal((await changedReplay.json()).error.code,"IDEMPOTENCY_KEY_REUSED");
   const draftFor=async key=>{const r=await post({...base,status:"draft",expected_active_version_id:draftId},key);assert.equal(r.status,201);return (await r.json()).data.id;};
   const left=await draftFor("left-draft"), right=await draftFor("right-draft");
   const activateOther=(id,key)=>request("/v1/pricing/versions/"+id+"/publish",{method:"POST",headers:{"Idempotency-Key":key},body:JSON.stringify({expected_active_version_id:draftId})});
   waiting=[];db.beforeActivationBatch=()=>new Promise(resolve=>{waiting.push(resolve);if(waiting.length===2){db.beforeActivationBatch=null;waiting.splice(0).forEach(fn=>fn());}});
   const different=await Promise.all([activateOther(left,"activate-left"),activateOther(right,"activate-right")]);
   assert.deepEqual(different.map(r=>r.status).sort(),[200,409]);
   const active=db.db.prepare("SELECT id FROM pricing_versions WHERE client_id=? AND status='active'").get(CLIENT_ID).id;
   const loser=active===left?right:left;
   assert.deepEqual(scoped(active),initialScoped);assert.deepEqual(scoped(draftId),initialScoped);assert.deepEqual(scoped(initialId),initialScoped);
   assert.deepEqual(exactRows(active),initialExact);assert.deepEqual(exactRows(loser),initialExact);
   assert.equal(db.db.prepare("SELECT status FROM pricing_versions WHERE id=?").get(loser).status,"draft");
   assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM pricing_versions WHERE status LIKE 'publishing:%'").get().n,0);
   db.failActivationWrite=true;
   const attempt=()=>request("/v1/pricing/versions/"+loser+"/publish",{method:"POST",headers:{"Idempotency-Key":"failed-activation-retry"},body:JSON.stringify({expected_active_version_id:active})});
   const cacheBefore=db.db.prepare("SELECT COUNT(*) AS n FROM idempotency_keys").get().n;
   assert.equal((await attempt()).status,500);assert.equal(db.db.prepare("SELECT id FROM pricing_versions WHERE client_id=? AND status='active'").get(CLIENT_ID).id,active);
   assert.equal(db.db.prepare("SELECT status FROM pricing_versions WHERE id=?").get(loser).status,"draft");assert.deepEqual(scoped(active),initialScoped);
   assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM idempotency_keys").get().n,cacheBefore);
   // Verify the exact same key can retry after the injected transaction rollback.
   assert.equal((await attempt()).status,200);assert.deepEqual(scoped(loser),initialScoped);
   assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM pricing_versions WHERE status LIKE 'publishing:%'").get().n,0);
   const stale=await post({...base,status:"draft",expected_active_version_id:loser},"stale-exact"); assert.equal(stale.status,201);const staleId=(await stale.json()).data.id;
   // A historical draft with a now different exact lane must not replace the current account.
   db.db.prepare("UPDATE pricing_rate_matrix SET rate_per_kg=99 WHERE version_id=? AND account_scope='04' AND origin_zone='N1' AND destination_zone='N1'").run(staleId);
   const rejected=await request("/v1/pricing/versions/"+staleId+"/publish",{method:"POST",headers:{"Idempotency-Key":"changed-exact-draft"},body:JSON.stringify({expected_active_version_id:loser})});
   assert.equal(rejected.status,409);assert.equal(db.db.prepare("SELECT id FROM pricing_versions WHERE client_id=? AND status='active'").get(CLIENT_ID).id,loser);assert.deepEqual(exactRows(loser),initialExact);
   console.log("Distinct concurrent draft activation: 200/409; same-key changed payload 409; all five scoped rates preserved, stale exact-lane draft blocked.");
 }finally{restore();}
});
