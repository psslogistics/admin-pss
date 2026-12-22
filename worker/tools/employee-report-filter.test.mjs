import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const source = new URL("../src/index.ts", import.meta.url);
const adapter = `
authenticate = async (request) => {
  const role = request.headers.get("Authorization")?.slice(7);
  return {
    kind: "user", userId: "synthetic", clientIds: new Set(role === "none" ? [] : role === "client" ? ["a"] : ["a","b"]),
    roles: new Set([role === "client" ? "client" : "employee"]), system: role === "system", audience: role === "client" ? "client" : "employee",
    permissions: new Set(role === "no-export" ? ["reports.read"] : role === "no-read" ? [] : ["reports.read","reports.export","shipments.read"]), scopes: new Set()
  };
};
ensureShipmentInvoiceReferenceSchema = async () => {};
ensureWalletShipmentLinkSchema = async () => {};
rateLimited = async () => false;
`;
const bundled = await build({ stdin: {contents: await readFile(source,"utf8") + adapter,
  resolveDir: fileURLToPath(new URL(".",source)), loader:"ts"},
  write:false,bundle:true,platform:"node",format:"esm"});
const { default:worker } = await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));


test("report selection scopes both totals and CSV to authorized clients", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE shipments(id,client_id,pss_reference,lr_number,master_awb,provider_reference,tracking_number,provider,origin,destination,status,total_weight_kg,pieces,declared_value,created_at,edd,delivered_at,consignee,dimensions_json,is_test);
    INSERT INTO shipments(id,client_id,status,edd,delivered_at,is_test) VALUES
      ('a1','a','delivered','2026-12-20','2026-12-21',0),('a-test','a','booked',NULL,NULL,1),
      ('b1','b','booked',NULL,NULL,0),('foreign','c','delivered','2026-12-20','2026-12-21',0);`);
  let prepared=[];
  const prepare=(query,args=[])=>({bind:(...next)=>prepare(query,next),all:()=>{prepared.push(query);return{results:sql.prepare(query).all(...args)}}});
  const DB={prepare};
  async function get(query="",role="employee",expected=200) {
    const response=await worker.fetch(new Request("https://isolated.test/v1/reports/shipments"+query,{headers:{Authorization:"Bearer "+role}}),{DB,ENVIRONMENT:"staging"},{waitUntil(){}});
    const body=await response.json();assert.equal(response.status,expected,JSON.stringify(body));return body;
  }
  const total=r=>r.data.reduce((sum,row)=>sum+row.shipments,0);
  const all=await get(); assert.equal(total(all),3); assert.equal(all.applied_client_id,null); assert.equal(all.details.length,3);
  const scoped=await get("?client_id=b&format=csv"); assert.equal(total(scoped),1);assert.equal(scoped.applied_client_id,"b");assert.deepEqual(scoped.details.map(r=>r.id),["b1"]);assert.ok(scoped.csv.includes('"b1"'));assert.ok(!scoped.csv.includes('"a1"')&&!scoped.csv.includes('"foreign"'));
  prepared=[];const summary=await get("?client_id=a&summary_only=1"); assert.equal(total(summary),2);assert.equal(summary.applied_client_id,"a");assert.deepEqual(summary.details,[]);assert.ok(prepared.every(q=>!q.includes("SELECT id, client_id")));
  await get("?client_id=c","employee",403); await get("?client_id=b","client",403);
  const client=await get("?client_id=a&format=csv","client");assert.equal(total(client),1);assert.deepEqual(client.details.map(r=>r.id),["a1"]);
  const system=await get("?client_id=c","system");assert.equal(total(system),1);assert.equal(system.applied_client_id,"c");
  const none=await get("","none");assert.equal(total(none),0);
  await get("?format=csv","no-export",403);await get("","no-read",403);
  sql.close();
});
