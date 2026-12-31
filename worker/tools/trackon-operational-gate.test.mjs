import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const root=new URL("../",import.meta.url);
const source=new URL("src/index.ts",root);
const bundle=await build({stdin:{contents:(await readFile(source,"utf8"))+"\nexport {payloadFingerprint,ekartCreatePayload};",loader:"ts",resolveDir:fileURLToPath(new URL(".",source))},bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker,payloadFingerprint,ekartCreatePayload}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

async function fixture(t) {
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 for(const file of ["schema.sql","migrations/20260917_production_contract.sql","migrations/20260919_provider_accounts.sql","migrations/20260924_trackon_provider.sql","migrations/20260925_xpressbees_rivigo_providers.sql","migrations/20260925_provider_account_client_policies.sql","migrations/20261105_provider_account_readiness.sql"])sql.exec(await readFile(new URL(file,root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 sql.prepare("INSERT INTO provider_accounts(id,provider,account_name,credential_secret_name,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,created_by_user_id) VALUES ('trackon-test','trackon','D22808','TRACKON_CREDENTIALS_JSON_SYNTHETIC','active','ready',1,1,1,1,'fixture')").run();
 sql.exec("INSERT INTO provider_account_client_policies(provider_account_id,client_id,enabled) VALUES('trackon-test','fixture-client',1)");
 sql.prepare("INSERT INTO provider_accounts(id,provider,account_name,credential_secret_name,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,created_by_user_id) VALUES ('rivigo-test','rivigo','Synthetic Rivigo','RIVIGO_CREDENTIALS_JSON_SYNTHETIC','active','ready',1,1,1,1,'fixture')").run();
 sql.exec("INSERT INTO provider_account_client_policies(provider_account_id,client_id,enabled) VALUES('rivigo-test','fixture-client',1)");
 for(const carrier of ["ekart","xpressbees","delhivery"]){
  sql.prepare("INSERT INTO provider_accounts(id,provider,account_name,credential_secret_name,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,created_by_user_id) VALUES (?,?,?,'SYNTHETIC_SECRET','active','ready',1,1,1,1,'fixture')").run(carrier+"-test",carrier,"Synthetic "+carrier);
  sql.prepare("INSERT INTO provider_account_client_policies(provider_account_id,client_id,enabled) VALUES(?,'fixture-client',1)").run(carrier+"-test");
 }
 const contexts={
  staff:{roles:[{scope:"employee",role_code:"operations"}],audience:"employee",permissions:[{permission_key:"admin.booking.create"},{permission_key:"admin.pickup.create"},{permission_key:"admin.pickup.cancel"}]},
  master:{roles:[{scope:"system",role_code:"super_admin"}],audience:"system",permissions:[]},
  client:{roles:[{scope:"client",role_code:"client_user"}],audience:"client",permissions:[{permission_key:"shipments.create"},{permission_key:"pickups.create"},{permission_key:"pickups.manage"}]},
  reader:{roles:[{scope:"employee",role_code:"operations"}],audience:"employee",permissions:[]},
  foreign:{roles:[{scope:"employee",role_code:"operations"}],audience:"employee",permissions:[{permission_key:"admin.pickup.create"}]},
 };
 const key="synthetic-trackon-gate-api-key";
 sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('key','fixture-client','fixture','fixture',?,'test','active','fixture')").run(createHash("sha256").update(key).digest("hex"));
 sql.exec("INSERT INTO api_key_scopes(api_key_id,scope) VALUES('key','shipments.create'),('key','pickups.create'),('key','pickups.manage')");
 let carrierCalls=0;
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch;});
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));const token=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i,"");
   if(url.origin!=="https://isolated.supabase.invalid"){carrierCalls++;throw Error("Carrier requests not permitted inside this isolated test");}
   if(url.pathname==="/rest/v1/rpc/get_auth_context"){
     const c=contexts[token];return Response.json(c?{...c,user_id:"fixture-"+token,profile_status:"active",employment_status:"active",active_client_ids:token==="foreign"?["another-client"]:["fixture-client"]}:{});
   }
   if(url.pathname==="/rest/v1/client_kyc_profiles"){
     assert.equal(url.searchParams.get("client_id"),"eq.fixture-client");
     return Response.json([{status:"approved",gst_number:"SYNTHETIC-GST",pan_number:"SYNTHETIC-PAN",aadhaar_number:"SYNTHETIC-ID",kyc_version:1}]);
   }
   if(url.pathname==="/rest/v1/client_accounts")return Response.json([{id:"fixture-client",status:"active"}]);
   throw Error("Unexpected isolated auth endpoint");
 };
 const env={DB:db,SYNTHETIC_SECRET:"fixture",DELHIVERY_ENABLE_PICKUP_CREATION:"true",XPRESSBEES_ENABLE_PICKUP_CREATION:"false",SUPABASE_URL:"https://isolated.supabase.invalid",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",SUPABASE_SERVICE_ROLE_KEY:"synthetic-service",ENABLE_PROVIDER_CALLS:"true",ENVIRONMENT:"staging",TRACKON_TRACKING_CONTRACT_VERIFIED:"false",TRACKON_TRACKING_URL:"https://trackon-fixture.invalid/verified-tracking",TRACKON_TRACKING_VERIFIED_ACCOUNT:"D22808",TRACKON_CREDENTIALS_JSON_SYNTHETIC:JSON.stringify({userId:"synthetic-user",password:"synthetic-pass",appKey:"synthetic-key"})};
 const request=async(path,actor,body,idempotency="fixture-"+crypto.randomUUID(),method="POST")=>{
   const pending=[];const result=await worker.fetch(new Request("https://isolated.test/v1/"+path,{method,headers:{Authorization:actor==="api"?"ApiKey "+key:"Bearer "+actor,"Content-Type":"application/json","Idempotency-Key":idempotency},body:JSON.stringify(body)}),env,{waitUntil(p){pending.push(p);},passThroughOnException(){}});
   await Promise.all(pending);return {status:result.status,body:await result.json()};
 };
 const addr={name:"Synthetic",line:"Fixture road",city:"Delhi",state:"Delhi",phone:"0000000000",pincode:"110001"};
 const booking={client_id:"fixture-client",order_id:"synthetic-booking",invoice_reference:"synthetic-bill",description:"synthetic shipment",origin:"Delhi",destination:"Delhi",origin_address:addr,destination_address:addr,total_weight_kg:20,pieces:1,declared_value:100,provider:"trackon",provider_account_id:"trackon-test"};
 const pickup={client_id:"fixture-client",provider:"trackon",provider_account_id:"trackon-test",requested_date:"2099-01-01",requested_time_slot:"09:00",pickup_address:"Fixture road",contact_name:"Synthetic",contact_phone:"0000000000",city:"Delhi",state:"Delhi",pincode:"110001",country:"India",pieces:1,total_weight_kg:20};
 const counts=()=>Object.fromEntries(["shipments","tracking_events","pickup_requests","pickup_request_shipments","pickup_request_attempts","idempotency_keys","wallet_transactions","billing_records","integration_requests"].map(table=>[table,sql.prepare("SELECT COUNT(*) n FROM "+table).get().n]));
 return {request,env,sql,booking,pickup,counts,carrierCalls:()=>carrierCalls};
}
test("Trackon staff booking reports the carrier gate before credit; client/API scopes unchanged",async t=>{
 const f=await fixture(t);const before=f.counts();
 for (const flag of ["false","true"]) {
  f.env.TRACKON_TRACKING_CONTRACT_VERIFIED=flag;
  for(const actor of ["staff","master","client","api"]){
   const out=await f.request("shipments",actor,f.booking);
   assert.equal(out.status,409,JSON.stringify(out));
   assert.equal(out.body.error.code,actor==="staff"?"TRACKON_BOOKING_NOT_VERIFIED":"DELHIVERY_B2B_ONLY");
  }
 }
 assert.deepEqual(f.counts(),before);assert.equal(f.carrierCalls(),0);
});
test("unsupported Trackon pickup is rejected before operational rows and carrier use, for permitted audiences",async t=>{
 const f=await fixture(t);const before=f.counts();
 const results=[];
 for(const flag of ["false","true"]){
  f.env.TRACKON_TRACKING_CONTRACT_VERIFIED=flag;
  for(const actor of ["staff","master","client","api"]){
   const r=await f.request("pickups",actor,f.pickup);results.push([flag,actor,r.status,r.body.error?.code]);
  }
 }
 // Check all states together to give baseline reproduction of every audience.
 assert.deepEqual(results,["false","true"].flatMap(flag=>["staff","master","client","api"].map(actor=>[flag,actor,409,"TRACKON_PICKUP_NOT_VERIFIED"])),JSON.stringify({results,rows:f.counts()}));
 assert.deepEqual(f.counts(),before);assert.equal(f.carrierCalls(),0);
 assert.equal((await f.request("pickups","reader",f.pickup)).status,403);
 assert.equal((await f.request("pickups","foreign",f.pickup)).status,403);
});
test("existing historical pickup idempotency replay remains unchanged while new Trackon pickup is gated",async t=>{
 const f=await fixture(t);const key="synthetic-old-pickup";
 const response={ok:false,error:{code:"PROVIDER_REQUEST_FAILED"},data:{id:"synthetic-old-id",status:"failed"}};
 const hash=await payloadFingerprint(f.pickup);
 f.sql.prepare("INSERT INTO idempotency_keys(idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at) VALUES(?,?,'POST /v1/pickups',?,502,?,datetime('now','+1 day'))").run(key,"fixture-client",hash,JSON.stringify(response));
 const before=f.counts();let out=await f.request("pickups","staff",f.pickup,key);
 assert.equal(out.status,502,JSON.stringify(out));assert.deepEqual(out.body,response);
 out=await f.request("pickups","staff",{...f.pickup,notes:"different"},key);assert.equal(out.status,409);assert.equal(out.body.error.code,"IDEMPOTENCY_KEY_REUSED");
 assert.deepEqual(f.counts(),before);assert.equal(f.carrierCalls(),0);
});

for(const carrier of ["trackon","rivigo","ekart","xpressbees"]) test("historical "+carrier+" failed pickup cannot create another carrier attempt; local cancellation stays available",async t=>{
 const f=await fixture(t);
 f.sql.prepare("INSERT INTO pickup_requests(id,client_id,requested_date,requested_time_slot,pickup_address,contact_name,contact_phone,status,created_by_user_id,provider,provider_account_id,provider_status,provider_error_code,failure_reason,city,state,pincode,country,pieces,total_weight_kg,updated_at) VALUES('historical','fixture-client','2099-01-01','09:00','Fixture road','Synthetic','0000000000','failed','fixture',?,?,'unsupported','unsupported','Pickup unavailable','Delhi','Delhi','110001','India',1,20,'2026-12-01T00:00:00Z')").run(carrier,carrier+'-test');
 const row=()=>f.sql.prepare("SELECT * FROM pickup_requests WHERE id='historical'").get(),original=row();
 const oldKey="synthetic-previous-retry", oldRetry={ok:true,data:{id:"historical",status:"provider_pending"}};
 f.sql.prepare("INSERT INTO idempotency_keys(idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at) VALUES(?,?,'PATCH /v1/pickups/historical',?,202,?,datetime('now','+1 day'))").run(oldKey,"fixture-client",await payloadFingerprint({retry:true}),JSON.stringify(oldRetry));
 const before=f.counts();
 const replay=await f.request("pickups/historical","staff",{retry:true},oldKey,"PATCH");assert.equal(replay.status,202);assert.deepEqual(replay.body,oldRetry);assert.deepEqual(row(),original);
 const changed=await f.request("pickups/historical","staff",{retry:true,requested_date:"2099-01-02"},oldKey,"PATCH");assert.equal(changed.status,409);assert.equal(changed.body.error.code,"IDEMPOTENCY_KEY_REUSED");
 const observed=[];
 for(const actor of ["staff","master","client","api"]){
   const out=await f.request("pickups/historical",actor,{retry:true},undefined,"PATCH");
   observed.push([actor,out.status,out.body.error?.code]);
 }
 assert.deepEqual(observed,["staff","master","client","api"].map(actor=>[actor,409,carrier==="xpressbees"?"XPRESSBEES_PICKUP_DISABLED":carrier.toUpperCase()+"_PICKUP_NOT_VERIFIED"]),JSON.stringify({observed,rows:f.counts()}));
 assert.deepEqual(f.counts(),before);assert.deepEqual(row(),original);assert.equal(f.carrierCalls(),0);
 const cancel=await f.request("pickups/historical","staff",{status:"cancelled"},undefined,"PATCH");
 assert.equal(cancel.status,200,JSON.stringify(cancel));assert.equal(row().status,"cancelled");assert.equal(f.carrierCalls(),0);
});

test("Rivigo creation cannot leave an unpriced shipment or failed pickup behind",async t=>{
 const f=await fixture(t); const before=f.counts();
 for(const actor of ["staff","master","client","api"]) {
  const account={provider:"rivigo",provider_account_id:"rivigo-test"};
  const booking=await f.request("shipments",actor,{...f.booking,...account});
  assert.equal(booking.status,409);
  assert.equal(booking.body.error.code,actor==="staff"?"RIVIGO_BOOKING_NOT_VERIFIED":"DELHIVERY_B2B_ONLY");
  const pickup=await f.request("pickups",actor,{...f.pickup,...account});
  assert.equal(pickup.status,409);
  assert.equal(pickup.body.error.code,"RIVIGO_PICKUP_NOT_VERIFIED");
 }
 assert.deepEqual(f.counts(),before);assert.equal(f.carrierCalls(),0);
});

test("pickup account list reflects actual Ekart and XpressBees support without hiding Delhivery",async t=>{
 const f=await fixture(t);
 for(const enabled of [false,true]){
   f.env.XPRESSBEES_ENABLE_PICKUP_CREATION=String(enabled);
   f.env.EKART_ENABLE_PROVIDER_CALLS=String(enabled);
   const res=await f.request("provider-account-policies?client_id=fixture-client","master",undefined,undefined,"GET");
   assert.equal(res.status,200,JSON.stringify(res));
   const eligible=Object.fromEntries(res.body.data.map(row=>[row.provider,row.eligible_for_pickup]));
   assert.equal(eligible.delhivery,true);
   assert.equal(eligible.ekart,false);
   assert.equal(eligible.xpressbees,enabled);
 }
 assert.equal(f.carrierCalls(),0);
});

for(const carrier of ["ekart","xpressbees"])test("blocked "+carrier+" pickup does not write a failed request or change cached results",async t=>{
 const f=await fixture(t);
 const payload={...f.pickup,provider:carrier,provider_account_id:carrier+"-test"};
 const key="prior-"+carrier;
 const response={ok:false,error:{code:"PROVIDER_REQUEST_FAILED"}};
 f.sql.prepare("INSERT INTO idempotency_keys(idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at) VALUES(?,?,'POST /v1/pickups',?,502,?,datetime('now','+1 day'))").run(key,"fixture-client",await payloadFingerprint(payload),JSON.stringify(response));
 const before=f.counts();
 assert.deepEqual((await f.request("pickups","staff",payload,key)).body,response);
 for(const actor of ["staff","master","client","api"]){
   const out=await f.request("pickups",actor,payload);
   assert.equal(out.status,409,JSON.stringify({out,rows:f.counts()}));
   assert.equal(out.body.error.code,carrier==="ekart"?"EKART_PICKUP_NOT_VERIFIED":"XPRESSBEES_PICKUP_DISABLED");
 }
 assert.deepEqual(f.counts(),before);assert.equal(f.carrierCalls(),0);
});

test("Ekart disabled booking stops before any write or carrier call",async t=>{
 const f=await fixture(t);
 const before=f.counts();
 for(const actor of ["staff","master","client","api"]){
  const out=await f.request("shipments",actor,{...f.booking,provider:"ekart",provider_account_id:"ekart-test"});
  assert.equal(out.status,409,JSON.stringify(out));
  assert.equal(out.body.error.code,actor==="staff"?"EKART_BOOKING_DISABLED":"DELHIVERY_B2B_ONLY");
 }
 assert.deepEqual(f.counts(),before);assert.equal(f.carrierCalls(),0);
});
test("Ekart ECONOMY sample contract retains order and invoice identifiers without inventing a tracking number",async t=>{
 const f=await fixture(t);
 const input={...f.booking,provider:"ekart",tracking_number:"PSSP0000000001",length:15,width:16,height:17};
 const request=ekartCreatePayload(input);
 const detail=request.services[0].service_details[0];
 assert.equal(request.services[0].service_code,"ECONOMY");
 assert.equal(detail.service_leg,"FORWARD");
 assert.equal(detail.shipment.tracking_id,input.tracking_number);
 assert.deepEqual(detail.shipment.shipment_dimensions,{length:{value:15},breadth:{value:16},height:{value:17},weight:{value:20}});
 assert.deepEqual(detail.shipment.shipment_items[0].item_attributes,[{name:"order_id",value:input.order_id},{name:"invoice_id",value:input.invoice_reference}]);
 assert.ok(ekartCreatePayload({...input,tracking_number:"PSSC0000000002",payment_mode:"COD"}));
 for(const bad of [{tracking_number:"PSSP1"},{tracking_number:"PSSR0000000002"},{payment_mode:"COD"},{tracking_number:undefined},{total_weight_kg:-2},{declared_value:"bad"},{pieces:0},{length:-1}])assert.equal(ekartCreatePayload({...input,...bad}),null);
 assert.equal(f.carrierCalls(),0);
});
