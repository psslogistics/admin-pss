
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { defaultRateRows } from "../src/pricing-engine.ts";
import { SOURCE_REVIEW_RULES, courierChargePrefix } from "../src/client-charge-overrides.ts";

test("reviewed tariff is previewed without writes, then activated exactly once", async () => {
  const source = new URL("../src/index.ts", import.meta.url);
  const adapters = `
    export { isConfiguredColoaderPickup };
    globalThis.fetch = async () => { throw new Error("Unexpected external request in tariff test"); };
    authenticate = async (request) => ({ kind: "user", audience: "master", roles: new Set(request.headers.has("x-test-blocked") ? [] : ["super_admin"]),
      scopes: new Set(["pricing.manage", "pricing.publish", "pricing.read"]), permissions: new Set(["pricing.manage","pricing.publish"]),
      clientIds: new Set(["fixture"]), userId: "local-admin", accessToken: "local-only", system: !request.headers.has("x-test-blocked") });
    ensureShipmentInvoiceReferenceSchema = async () => {};
    ensureWalletShipmentLinkSchema = async () => {};
    rateLimited = async () => false;
    supabaseGet = async (env, path) => {
      if (!path.includes("client_id=eq.fixture") || !path.includes("id=eq.source") || !path.includes("account_code=eq.FIXTURE%20COURIER")) throw new Error("Unexpected source scope");
      return [env.fixtureCard];
    };
    audit = async () => {};
  `;
  const code = await build({ stdin: { contents: (await readFile(source,"utf8")) + adapters, loader: "ts", resolveDir: fileURLToPath(new URL(".",source)) }, bundle: true, platform: "node", format: "esm", write: false });
  const { default: worker, isConfiguredColoaderPickup } = await import("data:text/javascript;base64," + Buffer.from(code.outputFiles[0].contents).toString("base64"));
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE warehouses(id TEXT PRIMARY KEY, client_id, provider, pincode, name, city);
    INSERT INTO warehouses VALUES ('co-pickup','fixture','delhivery','110001','Approved warehouse','New Delhi'),('other-pickup','different-client','delhivery','110001','Other client warehouse','New Delhi');
    CREATE TABLE pricing_versions(id TEXT PRIMARY KEY, client_id, provider, service_level, status, effective_at, source_rate_card_id, source_rate_card_ids_json, source_rate_card_object_path, source_rate_card_filename, source_rate_card_uploaded_at, minimum_weight_kg, volumetric_divisor, gst_percent, created_by_user_id, published_by_user_id, created_at DEFAULT CURRENT_TIMESTAMP, updated_at DEFAULT CURRENT_TIMESTAMP);
    CREATE UNIQUE INDEX active ON pricing_versions(client_id) WHERE status='active';
    CREATE TABLE pricing_rate_matrix(id TEXT PRIMARY KEY, version_id, account_scope, origin_zone, destination_zone, rate_per_kg, UNIQUE(version_id, account_scope,origin_zone,destination_zone));
    CREATE TABLE pricing_charge_rules(id TEXT PRIMARY KEY, version_id, code, label, calculation_type, value, basis, minimum_value, maximum_value, enabled, marker, condition, display_order, UNIQUE(version_id,code));
    CREATE TABLE idempotency_keys(idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at,PRIMARY KEY(idempotency_key,client_id,endpoint));
    INSERT INTO pricing_versions (id,client_id,provider,service_level,status,effective_at,source_rate_card_id,minimum_weight_kg,volumetric_divisor,gst_percent) VALUES ('old','fixture','delhivery','b2b','active','2000-01-01','prior',20,5000,18);
    INSERT INTO pricing_rate_matrix VALUES ('o1','old','other','N1','N1',6.5),('o2','old','other','N1','N2',7.5),('o3','old','OTHER COURIER','N1','N2',16);
    INSERT INTO pricing_charge_rules VALUES ('docket','old','docket','Docket','fixed',50,'freight',NULL,NULL,1,NULL,NULL,10);
  `);
  const DB = { prepare(query) {
    const stmt = sql.prepare(query);
    const queryAt = (...args) => ({ first: () => stmt.get(...args), all: () => ({results: stmt.all(...args)}), run: () => ({meta: stmt.run(...args)}) });
    return {...queryAt(), bind: queryAt};
  }, async batch(cmds) {
    sql.exec("BEGIN"); try { const out = cmds.map(c => c.run()); sql.exec("COMMIT"); return out; } catch (e) { sql.exec("ROLLBACK"); throw e; }
  } };
  const account = "FIXTURE COURIER";
  const fixtureCard = { id:"source", account_code:account, object_path:"fixture/card.xlsx", original_filename:"card.xlsx", updated_at:"2026-12-05T07:00:00Z", normalization_status:"normalized", normalized_matrix_json: defaultRateRows(account) };
  const base = { client_id:"fixture", account_scope:account, source_rate_card:{ id:"source",updated_at: fixtureCard.updated_at }, gst_percent:18, minimum_weight_kg:20, volumetric_divisor:4500,
    overrides: SOURCE_REVIEW_RULES.map(code => ({ code, label:code, calculation_type:code==="minimum_freight" ? "minimum" : "fixed", basis:code==="minimum_freight" ? "freight_plus_docket" : "freight", value:code==="docket" ? 75 : 0, enabled:code==="docket" })) };
  async function send(body, key="fixture", blocked=false) {
    const r=await worker.fetch(new Request("https://local.invalid/v1/pricing/versions/old/client-charges",{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":key,...blocked?{"x-test-blocked":"1"}:{}},body:JSON.stringify(body)}),{DB,fixtureCard},{waitUntil(){}});
    return { status:r.status, body:await r.json() };
  }
  const count = () => sql.prepare("SELECT count(*) AS n FROM pricing_versions").get().n;
  assert.equal((await send(base,"forbidden",true)).status,403);
  assert.equal((await send({...base, overrides:base.overrides.slice(1), preview_only:true})).status,400);
  assert.equal((await send({...base, source_rate_card:{...base.source_rate_card,updated_at:"2026-11-01"}},"stale")).status,409);
  assert.equal((await send(base)).status,409);
  const preview=await send({...base,preview_only:true});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  assert.equal(preview.body.data.cases.length,9);
  assert.equal(preview.body.data.cases[1].before.lines.find(line=>line.code==="freight").amount,1500);
  const fm = { code:"fm", label:"First mile", calculation_type:"per_kg", basis:"chargeable_weight",
    condition:"coloader_pickup", value:1, minimum:50, enabled:true };
  const fmBase = {...base, overrides:base.overrides.map(rule=>rule.code==="fm" ? fm : rule), preview_only:true};
  assert.equal((await send(fmBase,"fm-no-warehouse")).status,400);
  assert.equal((await send({...fmBase,coloader_warehouse_ids:["other-pickup"]},"fm-wrong-tenant")).status,400);
  const everyLocation = {...fmBase,overrides:fmBase.overrides.map(rule=>rule.code==="fm"?{...rule,condition:"all_coloader_pickups"}:rule)};
  const allPreview = await send(everyLocation,"all-fm");
  assert.equal(allPreview.status,200,JSON.stringify(allPreview.body));
  for (const [i,amt] of [[0,50],[1,200],[2,200]]) assert.deepEqual(allPreview.body.data.cases[i].after.lines.filter(x=>x.code==="fm").map(x=>x.amount),[amt]);
  assert.equal((await send({...everyLocation,preview_only:false},"no-all-review")).status,409);
  assert.equal((await send({...everyLocation,coloader_warehouse_ids:["co-pickup"]},"all-mixed")).status,400);
  assert.equal((await send({...everyLocation,overrides:everyLocation.overrides.map(r=>r.code==="fm"?{...r,basis:"freight"}:r)},"all-invalid")).status,400);
  const fmPreview=await send({...fmBase,coloader_warehouse_ids:["co-pickup"]},"fm-preview");
  assert.equal(fmPreview.status,200,JSON.stringify(fmPreview.body));
  assert.equal(fmPreview.body.data.cases[0].after.lines.some(line=>line.code==="fm"),false);
  assert.equal(fmPreview.body.data.cases[1].after.lines.some(line=>line.code==="fm"),false);
  assert.equal(fmPreview.body.data.cases[2].after.lines.find(line=>line.code==="fm").amount,200);
  assert.equal(await isConfiguredColoaderPickup({DB},"fixture","co-pickup","110001",["co-pickup"]),true);
  assert.equal(await isConfiguredColoaderPickup({DB},"fixture","co-pickup","201301",["co-pickup"]),false);
  assert.equal(await isConfiguredColoaderPickup({DB},"different-client","co-pickup","110001",["co-pickup"]),false);
  assert.equal(await isConfiguredColoaderPickup({DB},"fixture",true,"110001",["co-pickup"]),false);
  assert.equal(count(),1);
  const review_token=preview.body.data.token;
  assert.equal((await send({...base,volumetric_divisor:4501,review_token},"changed")).status,409);
  const publish=await send({...base,review_token},"publish");
  assert.equal(publish.status,201,JSON.stringify(publish.body));
  const id=publish.body.data.id;
  assert.equal(count(),2);
  assert.equal(sql.prepare("SELECT status FROM pricing_versions WHERE id='old'").get().status,"retired");
  assert.equal(sql.prepare("SELECT count(*) AS n FROM pricing_rate_matrix WHERE version_id=? AND account_scope=?").get(id,account).n,256);
  assert.equal(sql.prepare("SELECT rate_per_kg FROM pricing_rate_matrix WHERE version_id=? AND account_scope='OTHER COURIER'").get(id).rate_per_kg,16);
  assert.equal(sql.prepare("SELECT value FROM pricing_charge_rules WHERE version_id=? AND code=?").get(id,courierChargePrefix(account)+"volumetric_divisor").value,4500);
  assert.equal((await send({...base,review_token},"publish")).body.data.id,id);
  assert.equal(count(),2);
  async function change(version, mode, data, key) {
    const r = await worker.fetch(new Request("https://local.invalid/v1/pricing/versions/" + version + "/" + mode, {
      method:"POST", headers:{"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify(data),
    }),{DB,fixtureCard},{waitUntil(){}});
    return { status: r.status, body:await r.json() };
  }
  const next = await change(id, "client-charges", { client_id:"fixture", account_scope:account,
    overrides:[{code:"docket",label:"Docket",value:90,calculation_type:"fixed",basis:"freight",enabled:true}] }, "modify");
  assert.equal(next.status,201,JSON.stringify(next.body));
  const modifiedId=next.body.data.id;
  const restoreBody={client_id:"fixture",account_scope:account,restore_version_id:id};
  sql.prepare("UPDATE pricing_versions SET gst_percent=19 WHERE id=?").run(id);
  assert.equal((await change(modifiedId,"restore-courier",restoreBody,"bad-restore")).status,409);
  assert.equal(count(),3);
  sql.prepare("UPDATE pricing_versions SET gst_percent=18 WHERE id=?").run(id);
  const restored=await change(modifiedId,"restore-courier",restoreBody,"restore");
  assert.equal(restored.status,201,JSON.stringify(restored.body));
  const restoredId=restored.body.data.id;
  assert.equal(sql.prepare("SELECT value FROM pricing_charge_rules WHERE version_id=? AND code=?").get(restoredId,courierChargePrefix(account)+"docket").value,75);
  assert.equal(sql.prepare("SELECT rate_per_kg FROM pricing_rate_matrix WHERE version_id=? AND account_scope='OTHER COURIER'").get(restoredId).rate_per_kg,16);
  assert.equal((await change(modifiedId,"restore-courier",restoreBody,"restore")).body.data.id,restoredId);
  assert.equal(count(),4);
  const charges = { client_id:"fixture",account_scope:account, overrides:[fm], coloader_warehouse_ids:["co-pickup"], gst_percent:18, minimum_weight_kg:20, volumetric_divisor:4500 };
  assert.equal((await change(restoredId,"client-charges",charges,"fm-without-review")).status,409);
  const compare = await change(restoredId,"client-charges",{...charges,preview_only:true},"fm-charges-preview");
  assert.equal(compare.status,200,JSON.stringify(compare.body));
  assert.equal(compare.body.data.cases[2].after.lines.find(line=>line.code==="fm").amount,200);
  const afterFm = await change(restoredId,"client-charges",{...charges,review_token:compare.body.data.token},"fm-activate");
  assert.equal(afterFm.status,201,JSON.stringify(afterFm.body));
  const fmVersion = afterFm.body.data.id;
  assert.equal(sql.prepare("SELECT enabled FROM pricing_charge_rules WHERE version_id=? AND code=?").get(fmVersion,courierChargePrefix(account)+"coloader_warehouse:co-pickup").enabled,0);
  const pickupOptions = await worker.fetch(new Request("https://local.invalid/v1/pricing/versions/" + fmVersion + "?include=coloader_warehouses"),{DB,fixtureCard},{waitUntil(){}});
  assert.equal(pickupOptions.status,200);
  assert.deepEqual((await pickupOptions.json()).data.warehouses.map(w=>w.id),["co-pickup"]);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM pricing_rate_matrix WHERE version_id=? AND account_scope=?").get(fmVersion,account).n,256);
  const splitDraft = {...charges,overrides:[fm,
    {code:"oda",label:"Destination ODA",calculation_type:"per_kg",basis:"chargeable_weight",value:3,minimum:750,condition:"oda_destination_only",enabled:true},
    {code:"cod_fee",label:"COD",calculation_type:"fixed",basis:"freight",value:80,condition:"cod_only",enabled:true},
    {code:"to_pay_fee",label:"To Pay",calculation_type:"fixed",basis:"freight",value:100,condition:"to_pay_only",enabled:true},
    {code:"csd_army_delivery",label:"CSD / Army",calculation_type:"fixed",basis:"freight",value:750,condition:"csd_army_only",enabled:true},
    {code:"mall_delivery",label:"Mall",calculation_type:"fixed",basis:"freight",value:0,condition:"mall_only",enabled:false}
  ]};
  const split = await change(fmVersion,"client-charges",{...splitDraft,preview_only:true},"split-preview");
  assert.equal(split.status,200,JSON.stringify(split.body));
  const caseLines = name => Object.fromEntries(split.body.data.cases.find(c=>c.name.includes(name)).after.lines.map(l=>[l.code,l.amount]));
  assert.equal(caseLines("destination ODA").oda,750);
  assert.equal(caseLines("pickup ODA only").oda,undefined);
  assert.equal(caseLines("To Pay").to_pay_fee,100);
  assert.equal(caseLines("To Pay").cod_fee,undefined);
  assert.equal(caseLines("COD and appointment").cod_fee,80);
  assert.equal(caseLines("COD and appointment").to_pay_fee,undefined);
  assert.equal(caseLines("CSD / Army").csd_army_delivery,750);
  assert.equal(caseLines("Mall delivery").csd_army_delivery,undefined);
  assert.equal(caseLines("Mall delivery").mall_delivery,undefined);
  const applied = await change(fmVersion,"client-charges",{...splitDraft,review_token:split.body.data.token},"split-apply");
  assert.equal(applied.status,201,JSON.stringify(applied.body));
  assert.equal(sql.prepare("SELECT condition FROM pricing_charge_rules WHERE version_id=? AND code=?").get(applied.body.data.id,courierChargePrefix(account)+"oda").condition,"oda_destination_only");

});
