import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const from=new URL("../src/index.ts",import.meta.url);
const adapters=`
authenticate=async request=>{const key=request.headers.get("authorization");const c=key==="Bearer reverse"?FUJIYAMA_REVERSE_CLIENT_ID:FUJIYAMA_FORWARD_CLIENT_ID;return {kind:"api",clientId:c,clientIds:new Set([c]),scopes:new Set(key==="Bearer no-scope"?[]:["tracking.read"]),roles:new Set(),permissions:new Set(),system:false};};
ensureShipmentInvoiceReferenceSchema=async()=>{};
ensureWalletShipmentLinkSchema=async()=>{};
rateLimited=async()=>false;
safeProviderRequest=async (env,p,op,payload,_id,clientId)=>env.syntheticTracking(p,op,payload,clientId);
export { FUJIYAMA_FORWARD_CLIENT_ID, FUJIYAMA_REVERSE_CLIENT_ID };
`;
const { outputFiles }=await build({stdin:{contents:(await readFile(from,"utf8"))+adapters,resolveDir:fileURLToPath(new URL(".",from)),loader:"ts"},bundle:true,write:false,format:"esm",platform:"node"});
const {default:worker,FUJIYAMA_FORWARD_CLIENT_ID:forward,FUJIYAMA_REVERSE_CLIENT_ID:reverse}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
function fixture(t,{liveStatus="delivered",storedStatus="booked",tenant=forward,malformed=false,missingLr=false,ambiguous=false}={}){
  const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
  sql.exec(`CREATE TABLE shipments(id PRIMARY KEY,client_id,tracking_number,lr_number,master_awb,box_awbs_json,provider_reference,provider_account_id,status,provider,destination,edd,delivered_at,updated_at);
    CREATE TABLE tracking_events(shipment_id,status,location,description,created_by_user_id,event_time);
  `);
  const insert=sql.prepare("INSERT INTO shipments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  insert.run("one",tenant,"track-ref",missingLr?null:"lr-ref","master-only",malformed?"not-json":JSON.stringify(["box-only",{awb:"object-box"},12345]),"provider-ref","tenant-account",storedStatus,"delhivery","destination","2026-12-20",storedStatus==="delivered"?"2026-12-19 12:30:00":null,"2026-12-20");
  if(ambiguous)insert.run("two",tenant,"other-track","other-lr","master-only","[]","other-ref","tenant-account","booked","delhivery","destination",null,null,"2026-12-21");
  sql.prepare("INSERT INTO tracking_events VALUES ('one',?,'verified destination',?,'provider:delhivery','2026-12-19 12:30:00')").run(storedStatus==="delivered"?"delivered":storedStatus,storedStatus==="delivered"?"Delivered":"Stored status");
  const calls=[];
  const env={DB:{prepare(q){const stmt=sql.prepare(q);return{bind(...p){return{first:async()=>stmt.get(...p),all:async()=>({results:stmt.all(...p)}),run:async()=>stmt.run(...p)}}}}},async syntheticTracking(p,op,payload,clientId){calls.push({p,op,payload,clientId});assert.equal(p,"delhivery");assert.equal(op,"tracking");assert.equal(clientId,tenant);assert.equal(payload.shipment_id,"one");assert.equal(payload.provider_account_id,"tenant-account");return liveStatus===null?{status:"failed"}:{status:"accepted",tracking:{status:liveStatus,location:"live location",description:"Provider event",event_time:"2026-12-20 12:00:00"}}}};
  const get=(awb,role="forward")=>worker.fetch(new Request("https://unit.test/v1/fujiyama/tracking?trackingType=VENDOR-AWB&awb="+encodeURIComponent(awb),{headers:{authorization:"Bearer "+role}}),env,{waitUntil(){}});
  return {get,calls};
}
for(const alias of ["track-ref","lr-ref","provider-ref","master-only","box-only","object-box","12345"]){
  test("exact tenant-owned reference resolves "+alias,async t=>{const f=fixture(t);const response=await f.get(alias);assert.equal(response.status,200);const {data}=await response.json();assert.equal(data.found,true);assert.equal(data.status,"delivered");assert.equal(f.calls.length,1);assert.equal(f.calls[0].payload.lr_number,"lr-ref");});
}
test("shared carrier does not authorize unknown or foreign tenant AWBs",async t=>{const f=fixture(t,{tenant:reverse});for(const ref of ["master-only","box-only","unknown","master"]){const {data}=await(await f.get(ref)).json();assert.equal(data.found,false);}assert.equal(f.calls.length,0);assert.equal((await f.get("master-only","no-scope")).status,403);assert.equal((await(await f.get("master-only","reverse")).json()).data.found,true);});
test("malformed box JSON never breaks master or unknown lookup",async t=>{const f=fixture(t,{malformed:true});assert.equal((await(await f.get("master-only")).json()).data.found,true);assert.equal((await(await f.get("box-only")).json()).data.found,false);assert.equal(f.calls.length,1);});
test("new master alias collision fails closed",async t=>{const f=fixture(t,{ambiguous:true});const r=await f.get("master-only");assert.equal(r.status,409);assert.equal(f.calls.length,0);});
test("missing LR does not use arbitrary box lookup as the master reference",async t=>{const f=fixture(t,{missingLr:true});const {data}=await(await f.get("box-only")).json();assert.equal(data.found,true);assert.equal(f.calls[0].payload.lr_number,undefined);assert.equal(f.calls[0].payload.tracking_number,"master-only");});
test("delivered status cannot regress on a stale live event",async t=>{const f=fixture(t,{storedStatus:"delivered",liveStatus:"in_transit"});const {data}=await(await f.get("lr-ref")).json();assert.equal(data.status,"delivered");assert.equal(data.event_time,"2026-12-19 12:30:00");assert.equal(data.description,"Delivered");});
test("missing or empty provider status preserves verified stored status",async t=>{for(const liveStatus of [null,""]){const f=fixture(t,{storedStatus:"delivered",liveStatus});const {data}=await(await f.get("lr-ref")).json();assert.equal(data.status,"delivered");assert.equal(data.description,"Delivered");}});
