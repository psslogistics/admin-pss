import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
const entry=new URL("../src/index.ts",import.meta.url);
const adapters=`
authenticate=async req=>{const r=req.headers.get("authorization")?.slice(7);if(!r)return null;const system=r==="system";const permissions=["admin.pickup.create","admin.pickup.view","admin.pickup.cancel","admin.pickup.update_status","admin.pickup.assign"];return{kind:"user",userId:"qa",clientIds:new Set(r==="system"?[]:["a","b"]),roles:new Set(system?["super_admin"]:["employee"]),permissions:new Set(r==="read"?["admin.pickup.view"]:r==="create"?["admin.pickup.create"]:r==="assign"?["admin.pickup.assign"]:permissions),system,audience:system?"system":"employee",scopes:new Set(),accessToken:"synthetic"}};
ensureShipmentInvoiceReferenceSchema=async()=>{};ensureWalletShipmentLinkSchema=async()=>{};
rateLimited=async()=>false;audit=async()=>{};
verifyDelhiveryServiceability=async()=>({ok:true});
safeProviderRequest=async(env,provider,operation,payload)=>env.providerReply(provider,operation,payload);
employeeCanBeAssigned=async()=>true;
`;
const {outputFiles}=await build({stdin:{contents:readFileSync(entry,"utf8")+adapters,resolveDir:fileURLToPath(new URL(".",entry)),loader:"ts"},bundle:true,write:false,format:"esm",platform:"node"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
function fixture(t) {
 const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
 sql.exec(readFileSync(new URL("../schema.sql",import.meta.url),"utf8"));
 for(const name of ["pss_reference","lr_number","master_awb","provider_account_id","provider_pickup_id"]) sql.exec("ALTER TABLE shipments ADD COLUMN "+name+" TEXT");
 for(const name of ["provider_picked_count","provider_expected_count","provider_status_synced_at","provider_status_detail","is_test"])sql.exec("ALTER TABLE pickup_requests ADD COLUMN "+name+" TEXT");
 sql.exec(`CREATE TABLE provider_accounts(id PRIMARY KEY,provider,account_name,account_type,client_id,capabilities_json,credential_secret_name,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,health_status);
 CREATE TABLE provider_account_client_policies(provider_account_id,client_id,enabled,priority,confidence_score,rate_card_id,notes,updated_at);
 INSERT INTO provider_accounts VALUES('acc','delhivery','Synthetic courier','b2b',NULL,'[]','SYNTHETIC_KEY','active','ready',1,1,1,1,'healthy'),('disabled','delhivery','Other','b2b',NULL,'[]','SYNTHETIC_KEY','disabled','ready',1,1,1,1,'healthy');
 INSERT INTO provider_account_client_policies VALUES('acc','a',1,1,1,NULL,NULL,NULL),('acc','b',1,1,1,NULL,NULL,NULL),('disabled','a',1,1,1,NULL,NULL,NULL);`);
 const w=sql.prepare("INSERT INTO warehouses(id,client_id,name,address,city,state,pincode,contact,contact_name,provider,provider_account_id,provider_status) VALUES(?,?,?,?,?,?,?,?,?,'delhivery','acc','active')");
 for(const c of ["a","b","c"]) w.run("w-"+c,c,"Warehouse "+c,"Main road","Delhi","Delhi","110001","9999999999","Test");
 const shipment=sql.prepare("INSERT INTO shipments(id,client_id,provider,provider_account_id,status,master_awb,origin_address_json,total_weight_kg,pieces) VALUES(?,?,'delhivery','acc','booked',?,?,20,1)");
 const origin=JSON.stringify({line:"Main road",city:"Delhi",state:"Delhi",pincode:"110001"});
 for(const [id,client,awb] of [["s1","a","12345001"],["s2","a","12345002"],["missing","a",null],["foreign","c","12345003"],["other","b","12345004"]])shipment.run(id,client,awb,origin);
 shipment.run("wrongloc","a","12345005",JSON.stringify({line:"Other road",city:"Delhi",state:"Delhi",pincode:"110001"}));
 const stmt=(q,args=[])=>({bind:(...params)=>stmt(q,params),all:async()=>({results:sql.prepare(q).all(...args)}),first:async()=>sql.prepare(q).get(...args)??null,run:async()=>({success:true,meta:{changes:Number(sql.prepare(q).run(...args).changes)}})});
 const calls=[];
 const env={DB:{prepare:stmt,batch:async statements=>{sql.exec("BEGIN");try{const result=await Promise.all(statements.map(s=>s.run()));sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}},SYNTHETIC_KEY:"synthetic-only",providerReply:async(provider,operation,payload)=>{calls.push({provider,operation,payload});return {status:"accepted",providerStatus:"scheduled",providerReference:"1234567"};}};
 const req=async(path,role="all",method="GET",payload,key="key-"+crypto.randomUUID())=>{const response=await worker.fetch(new Request("https://unit.test/v1"+path,{method,headers:{Authorization:"Bearer "+role,"Content-Type":"application/json","Idempotency-Key":key},...(payload?{body:JSON.stringify(payload)}:{})}),env,{waitUntil(){}});return {status:response.status,body:await response.json()};};
 const payload={client_id:"a",provider:"delhivery",provider_account_id:"acc",warehouse_id:"w-a",selection_mode:"manifested",shipment_ids:["s1","s2"],requested_date:"2099-01-01",requested_time_slot:"09:00",pickup_address:"Main road",pickup_line:"Main road",contact_name:"QA",contact_phone:"9999999999",city:"Delhi",state:"Delhi",pincode:"110001",country:"India"};
 return {sql,req,calls,payload,env,shipment,origin};
}
test("warehouse/account/slot/candidate lookup authorized and explicit client scoped",async t=>{
 const f=fixture(t);
 const wh=await f.req("/warehouses?client_id=a","create");assert.equal(wh.status,200,JSON.stringify(wh.body));assert.deepEqual(wh.body.data.map(r=>r.id),["w-a"]);
 assert.equal((await f.req("/warehouses?client_id=c","create")).status,403);assert.equal((await f.req("/warehouses","create")).status,400);assert.equal((await f.req("/warehouses?client_id=a","read")).status,403);
 assert.equal((await f.req("/warehouses?client_id=b","system")).body.data[0].id,"w-b");
 assert.equal((await f.req("/warehouses/w-a?client_id=b","create")).status,404);
 const accounts=await f.req("/provider-account-policies?client_id=a","create");assert.equal(accounts.status,200,JSON.stringify(accounts.body));assert.deepEqual(accounts.body.data.map(r=>r.id),["acc"]);assert.equal(accounts.body.data[0].eligible_for_pickup,true);
 const slots="/pickup-slots?provider=delhivery&client_id=a&provider_account_id=acc&pincode=110001&warehouse_id=";
 assert.equal((await f.req(slots+"w-a","create")).status,200);assert.equal((await f.req(slots+"w-b","create")).status,404);
 const path="/pickup-candidates?client_id=a&provider=delhivery&provider_account_id=acc&warehouse_id=w-a&pincode=110001";
 const cand=await f.req(path,"create");assert.equal(cand.status,200,JSON.stringify(cand.body));assert.deepEqual(cand.body.data.map(r=>r.id).sort(),["s1","s2"]);
 assert.equal((await f.req(path.replace("acc&","disabled&"),"create")).status,409);
});
test("manifested pickup rejects foreign, wrong warehouse/account, missing refs and duplicate IDs before carrier request",async t=>{
 const f=fixture(t);
 for(const [change,status] of [[{shipment_ids:["foreign"]},404],[{shipment_ids:["s1","missing"]},409],[{shipment_ids:["wrongloc"]},409],[{warehouse_id:"w-b"},404],[{provider_account_id:"disabled"},409],[{shipment_ids:["s1","s1"]},400],[{shipment_ids:[]},400],[{selection_mode:"standalone",shipment_ids:undefined,awb_number:["unverified"]},400]]){
 const r=await f.req("/pickups","all","POST",{...f.payload,...change});assert.equal(r.status,status,JSON.stringify(r.body)); }
 assert.equal(f.calls.length,0);assert.equal(f.sql.prepare("SELECT COUNT(*) c FROM pickup_requests").get().c,0);
});
test("actual grouping reserves all shipments before exactly one provider call and returns idempotent result",async t=>{
 const f=fixture(t);
 const one=await f.req("/pickups","all","POST",f.payload,"stable");assert.equal(one.status,201,JSON.stringify(one.body));assert.equal(f.calls.length,1);
 assert.deepEqual(f.calls[0].payload.awb_number.sort(),["12345001","12345002"]);
 assert.equal(f.sql.prepare("SELECT COUNT(*) c FROM pickup_request_shipments").get().c,2);
 const replay=await f.req("/pickups","all","POST",f.payload,"stable");assert.equal(replay.status,201);assert.equal(replay.body.data.id,one.body.data.id);
 const conflict=await f.req("/pickups","all","POST",f.payload,"different");assert.equal(conflict.status,409);assert.equal(f.calls.length,1);
 assert.equal((await f.req("/pickups?client_id=b","system")).body.data.length,0);
 assert.equal((await f.req("/pickups?client_id=c","all")).status,403);
 const id=one.body.data.id;
 for(const patch of [{status:"cancelled"},{retry:true},{provider_reference:"fake"}])assert.ok([400,409].includes((await f.req("/pickups/"+id,"all","PATCH",patch)).status));
 assert.equal((await f.req("/pickups/"+id,"assign","PATCH",{status:"cancelled"})).status,403);
 assert.equal((await f.req("/pickups/"+id,"read","PATCH",{assigned_to_user_id:"qa"})).status,403);
 assert.equal(f.calls.length,1);assert.equal(f.sql.prepare("SELECT status FROM pickup_requests WHERE id=?").get(id).status,"scheduled");
});
test("100 shipments are reserved in two statements without exceeding D1 bind count",async t=>{
 const f=fixture(t);const ids=[];for(let n=0;n<100;n++){const id="bulk"+n;ids.push(id);f.shipment.run(id,"a",String(9999000+n),f.origin);}
 const r=await f.req("/pickups","system","POST",{...f.payload,shipment_ids:ids});assert.equal(r.status,201,JSON.stringify(r.body));assert.equal(f.sql.prepare("SELECT COUNT(*) c FROM pickup_request_shipments").get().c,100);assert.equal(f.calls.length,1);
});

test("uncertain carrier result stays reserved and cannot be blindly retried or locally cancelled",async t=>{
 const f=fixture(t);
 f.env.providerReply=async(provider,operation,payload)=>{f.calls.push({provider,operation,payload});return {status:"failed",providerStatus:0,error:"provider_timeout"};};
 const first=await f.req("/pickups","all","POST",f.payload,"uncertain");assert.equal(first.status,202,JSON.stringify(first.body));assert.equal(first.body.data.status,"provider_pending");
 assert.equal((await f.req("/pickups","all","POST",f.payload,"uncertain")).status,202);
 assert.equal((await f.req("/pickups","all","POST",f.payload,"new-key")).status,409);
 for(const patch of [{retry:true},{status:"cancelled"},{status:"completed"}])assert.equal((await f.req("/pickups/"+first.body.data.id,"all","PATCH",patch)).status,409);
 assert.equal(f.calls.length,1);
});
test("definitive rejected pickup can retry once with saved exact AWBs; missing permissions denied",async t=>{
 const f=fixture(t);let attempts=0;
 f.env.providerReply=async(provider,operation,payload)=>{f.calls.push({provider,operation,payload});return ++attempts===1?{status:"failed",providerStatus:400,error_code:"VALIDATION_FAILED",error:"validation rejected"}:{status:"accepted",providerStatus:"scheduled",providerReference:"8765432"};};
 const first=await f.req("/pickups","all","POST",f.payload);assert.equal(first.status,502,JSON.stringify(first.body));const id=first.body.data.id;
 assert.equal((await f.req("/pickups/"+id,"read","PATCH",{retry:true})).status,403);
 const retry=await f.req("/pickups/"+id,"create","PATCH",{retry:true},"retry-key");assert.equal(retry.status,200,JSON.stringify(retry.body));assert.deepEqual(f.calls[1].payload.awb_number.sort(),["12345001","12345002"]);
 assert.equal((await f.req("/pickups/"+id,"create","PATCH",{retry:true},"retry-key")).status,200);
 assert.equal((await f.req("/pickups/"+id,"create","PATCH",{retry:true},"new-retry-key")).status,409);
 assert.equal(f.calls.length,2);assert.equal(f.sql.prepare("SELECT COUNT(*) c FROM pickup_requests").get().c,1);
});
