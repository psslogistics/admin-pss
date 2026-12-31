import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const root=new URL("../",import.meta.url);
const source=new URL("src/index.ts",root);
const bundle=await build({stdin:{contents:(await readFile(source,"utf8"))+"\nexport {providerRequest};",loader:"ts",resolveDir:fileURLToPath(new URL(".",source))},bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker,providerRequest}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

async function fixture(t) {
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 for(const file of ["schema.sql","migrations/20260917_production_contract.sql","migrations/20260919_provider_accounts.sql","migrations/20260924_trackon_provider.sql","migrations/20260925_xpressbees_rivigo_providers.sql","migrations/20260925_provider_account_client_policies.sql","migrations/20261105_provider_account_readiness.sql"])sql.exec(await readFile(new URL(file,root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({success:true,results:sql.prepare(query).all(...values)}),run:()=>/^\s*SELECT/i.test(query)?({success:true,results:sql.prepare(query).all(...values)}):({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 sql.prepare("INSERT INTO provider_accounts(id,provider,account_name,credential_secret_name,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,created_by_user_id) VALUES ('rivigo-test','rivigo','Synthetic Rivigo','RIVIGO_CREDENTIALS_JSON_SYNTHETIC','active','ready',1,1,1,1,'fixture')").run();
 sql.exec("INSERT INTO provider_account_client_policies(provider_account_id,client_id,enabled) VALUES('rivigo-test','fixture-client',1)");
 const contexts={
  staff:{roles:[{scope:"employee",role_code:"operations"}],audience:"employee",permissions:[{permission_key:"admin.booking.create"},{permission_key:"admin.pickup.create"},{permission_key:"admin.pickup.cancel"}]},
  master:{roles:[{scope:"system",role_code:"super_admin"}],audience:"system",permissions:[]},
  client:{roles:[{scope:"client",role_code:"client_user"}],audience:"client",permissions:[{permission_key:"shipments.create"},{permission_key:"pickups.create"},{permission_key:"pickups.manage"}]},
  reader:{roles:[{scope:"employee",role_code:"operations"}],audience:"employee",permissions:[]},
  foreign:{roles:[{scope:"employee",role_code:"operations"}],audience:"employee",permissions:[{permission_key:"admin.pickup.create"}]},
 };
 const key="synthetic-rivigo-gate-api-key";
 sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('key','fixture-client','fixture','fixture',?,'test','active','fixture')").run(createHash("sha256").update(key).digest("hex"));
 sql.exec("INSERT INTO api_key_scopes(api_key_id,scope) VALUES('key','quotes.create'),('key','pickups.create'),('key','pickups.manage')");
 const calls=[];
 const scenario={reply:{payload:{tat:3,fromPincodeDTO:{pickupServiceability:true},toPincodeDTO:{deliveryServiceability:true,codDodAllowed:"false"}}}};
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch;});
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));const token=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i,"");
   if(url.origin!=="https://isolated.supabase.invalid"){calls.push([url.pathname, init.redirect, token]);
     if(url.pathname==="/oauth/token")return Response.json(scenario.auth ?? {access_token:"fake.jwt.test"});
     return Response.json(scenario.reply,{status:scenario.status ?? 200});}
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
 const env={DB:db,SUPABASE_URL:"https://isolated.supabase.invalid",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",SUPABASE_SERVICE_ROLE_KEY:"synthetic-service",ENABLE_PROVIDER_CALLS:"true",ENVIRONMENT:"staging",RIVIGO_API_BASE_URL:"https://sandbox.rivigo.com",RIVIGO_ENABLE_PROVIDER_CALLS:"true",RIVIGO_CREDENTIALS_JSON_SYNTHETIC:JSON.stringify({appUuid:"fixture",appSecret:"fixture-secret"})};
 const request=async(path,actor,body,idempotency="fixture-"+crypto.randomUUID(),method="POST")=>{
   const pending=[];const result=await worker.fetch(new Request("https://isolated.test/v1/"+path,{method,headers:{Authorization:actor==="api"?"ApiKey "+key:"Bearer "+actor,"Content-Type":"application/json","Idempotency-Key":idempotency},body:method==="GET"?undefined:JSON.stringify(body)}),env,{waitUntil(p){pending.push(p);},passThroughOnException(){}});
   await Promise.all(pending);return {status:result.status,body:await result.json()};
 };

 const lane={origin_pincode:"110001",destination_pincode:"201301"};
 const run=(client="fixture-client")=>providerRequest(env,"rivigo","serviceability",{...lane,provider_account_id:"rivigo-test"},"test",client);
 return {env,run,calls,scenario,sql,request,http:()=>request("serviceability","api",lane)};
}
test("scoped serviceability through Worker HTTP",async t=>{
 const f=await fixture(t);
 const res=await f.http();
 assert.equal(res.status,200,JSON.stringify(res));
 assert.deepEqual(f.calls.map(c=>c.slice(0,2)),[["/oauth/token","error"],["/operations/serviceable/pincode","error"]],JSON.stringify(res));
 assert.equal(f.calls[1][2],"fake.jwt.test");
 assert.equal(res.body.data.serviceable,true);
 assert.equal(res.body.data.payment_modes.cod,false);
 assert.equal(res.body.data.eta_days,3);
 f.scenario.reply.payload.fromPincodeDTO.pickupServiceability="false";
 const rejected=(await f.http()).body.data;
 assert.equal(rejected.serviceable,false);
 assert.match(rejected.serviceability_rows[0].reason,/Rivigo/);
 assert.doesNotMatch(JSON.stringify(res.body),/fixture-secret|fake.jwt.test/);
});
test("global credential never substitutes for absent assigned secret",async t=>{
 const f=await fixture(t);
 f.env.RIVIGO_CREDENTIALS_JSON=f.env.RIVIGO_CREDENTIALS_JSON_SYNTHETIC;
 delete f.env.RIVIGO_CREDENTIALS_JSON_SYNTHETIC;
 assert.equal((await f.run()).enabled,false);
 assert.deepEqual(f.calls,[]);
});
test("disabled or unrelated account never calls carrier",async t=>{
 const f=await fixture(t);
 assert.equal((await f.run("foreign-client")).enabled,false);
 delete f.env.RIVIGO_ENABLE_PROVIDER_CALLS;
 assert.equal((await f.run()).enabled,false);
 assert.deepEqual(f.calls,[]);
});
test("deny insecure, conflicting and unrelated endpoint configurations",async t=>{
 const f=await fixture(t);
 for(const url of ["http://sandbox.rivigo.com","https://other.rivigo.com/token","https://rivigo.com.invalid/token"]){
   f.env.RIVIGO_AUTH_URL=url;
   assert.equal((await f.run()).enabled,false);
 }
 assert.deepEqual(f.calls,[]);
});
test("reject noncoverage, directional mismatch and 200 errors",async t=>{
 const f=await fixture(t);
 const from=f.scenario.reply.payload.fromPincodeDTO;
 const to=f.scenario.reply.payload.toPincodeDTO;
 assert.equal((await f.run()).cod,false);
 from.pickupServiceability="false";from.deliveryServiceability=true;
 assert.equal((await f.run()).serviceable,false);
 delete to.deliveryServiceability;to.pickupServiceability=true;
 assert.equal((await f.run()).status,"failed");
 f.scenario.reply={success:false,error:"private"};
 assert.equal((await f.run()).status,"failed");
});

test("actual panel capability endpoints never represent Rivigo as booking, pickup, tracking or rates ready",async t=>{
 const f=await fixture(t);
 const capabilities=async path=>(await f.request(path,"master",undefined,undefined,"GET"));
 const client=await capabilities("client-courier-capabilities?client_id=fixture-client");
 assert.equal(client.status,200,JSON.stringify(client));
 assert.deepEqual(client.body.data.rivigo.capabilities,[]);
 assert.equal(client.body.data.rivigo.enabled,false);
 const policies=await capabilities("provider-account-policies?client_id=fixture-client");
 assert.equal(policies.status,200,JSON.stringify(policies));
 const account=policies.body.data.find(row=>row.id==="rivigo-test");
 assert.equal(account.configured,true);
 for(const flag of ["eligible_for_pickup","eligible_for_booking","eligible_for_tracking","eligible_for_quotes"])assert.equal(account[flag],false,flag);
 const master=await capabilities("provider-capabilities");
 assert.equal(master.status,200,JSON.stringify(master));
 assert.deepEqual(master.body.data.rivigo.capabilities,["serviceability"]);
 delete f.env.RIVIGO_CREDENTIALS_JSON_SYNTHETIC;
 f.env.RIVIGO_CREDENTIALS_JSON=JSON.stringify({appUuid:"global",appSecret:"fallback"});
 assert.equal((await capabilities("provider-capabilities")).body.data.rivigo.configured,false);
 assert.equal((await capabilities("client-courier-capabilities?client_id=fixture-client")).body.data.rivigo.configured,false);
 assert.deepEqual(f.calls,[]);
});
test("unverified tracking, mutations and webhook cannot perform provider calls or write rows",async t=>{
 const f=await fixture(t);
 for(const op of ["tracking","shipments","pickups","updates","cancellations","quotes","labels"]){
   const result=await providerRequest(f.env,"rivigo",op,{provider_account_id:"rivigo-test",shipment_id:"ghost"},"test","fixture-client");
   assert.equal(result.enabled,false,op);
 }
 f.env.RIVIGO_WEBHOOK_SECRET="synthetic-only";
 const webhook=await f.request("webhooks/rivigo","master",{EventName:"DELIVERED"});
 assert.equal(webhook.status,409,JSON.stringify(webhook));
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM webhook_events WHERE provider='rivigo'").get().n,0);
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM shipments WHERE provider='rivigo'").get().n,0);
 assert.deepEqual(f.calls,[]);
});
test("insecure tracking override closes all candidate Rivigo capabilities",async t=>{
 const f=await fixture(t);
 for(const url of ["http://sandbox.rivigo.com/operations/tracking","https://evil.example/track","https://other.rivigo.com/track"]){
   f.env.RIVIGO_TRACKING_URL=url;
   assert.equal((await f.run()).enabled,false);
 }
 assert.deepEqual(f.calls,[]);
});
test("Rivigo HTTP rejects contradictory coverage and logs failure without carrier details",async t=>{
 const f=await fixture(t);
 const coverage=f.scenario.reply.payload;
 const audit=()=>f.sql.prepare("SELECT status,error_message,error_code FROM integration_requests WHERE provider='rivigo' ORDER BY rowid DESC LIMIT 1").get();
 for(const reply of [
   {success:"false",payload:coverage},
   {errors:["private"],payload:coverage},
   {payload:{...coverage,ok:false}},
   {payload:{...coverage,fromPincodeDTO:{pickupServiceability:true,pincode:"201301"}}},
   {payload:{...coverage,toPincodeDTO:{deliveryServiceability:true,pinCode:"110001"}}},
   {payload:{...coverage,toPincodeDTO:{}}}
 ]){
   f.scenario.reply=reply;
   const data=(await f.http()).body.data;
   assert.equal(data.serviceable,false);
   assert.equal(data.status,"provider_error");
   assert.equal(audit().status,"failed");
   assert.equal(audit().error_code,"RIVIGO_INVALID_COVERAGE");
   assert.doesNotMatch(JSON.stringify([data,audit()]),/private/);
 }
 f.scenario.reply={error:"private"};
 f.scenario.status=403;
 const denied=(await f.http()).body.data;
 assert.equal(denied.serviceable,false);
 assert.equal(audit().error_code,"HTTP_403");
 assert.doesNotMatch(JSON.stringify([denied,audit()]),/private/);
});
test("Rivigo HTTP preserves unknown payment mode, valid noncoverage and matching echoed pins",async t=>{
 const f=await fixture(t);
 const payload=f.scenario.reply.payload;
 payload.fromPincodeDTO.pincode=110001;
 payload.toPincodeDTO={deliveryServiceability:true,pinCode:"201301"};
 payload.tat=true;
 const data=(await f.http()).body.data;
 assert.equal(data.serviceable,true);
 assert.equal(data.payment_modes.cod,null);
 assert.equal(data.eta_days,null);
 payload.toPincodeDTO.deliveryServiceability=false;
 const unsupported=(await f.http()).body.data;
 assert.equal(unsupported.availability_status,"not_serviceable");
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM integration_requests WHERE provider='rivigo' AND status='succeeded'").get().n,2);
});
test("Rivigo HTTP refuses an error token and never attempts coverage",async t=>{
 const f=await fixture(t);
 f.scenario.auth={access_token:"fake.jwt.test",status:"REJECTED"};
 assert.equal((await f.http()).body.data.serviceable,false);
 assert.deepEqual(f.calls.map(c=>c[0]),["/oauth/token"]);
});

test("XpressBees coverage uses the assigned franchise and never infers COD or accepts an error as coverage",async t=>{
 const f=await fixture(t);
 f.sql.exec("UPDATE provider_accounts SET provider='xpressbees',credential_secret_name='XPRESSBEES_CREDENTIALS_JSON_QA' WHERE id='rivigo-test'");
 f.env.XPRESSBEES_CREDENTIALS_JSON_QA=JSON.stringify({email:"fixture@qa.invalid",password:"private-test"});
 f.env.XPRESSBEES_API_BASE_URL="https://ship.xpressbees.com/api";
 f.env.XPRESSBEES_SERVICEABILITY_URL="https://shipment.xpressbees.com/api/courier/serviceability";
 const old=globalThis.fetch;
 const calls=[];
 const option={name:"Test service",origin:"110001",destination:"201301"};
 let body={status:true,message:[option]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input);
  if(url.origin==="https://isolated.supabase.invalid")return old(input,init);
  calls.push({url,init});
  if(url.pathname==="/api/users/franchise_login")return Response.json({status:true,data:"test-token"});
  return Response.json(body);
 };
 const result=await f.http();
 assert.equal(result.status,200);assert.equal(result.body.data.serviceable,true,JSON.stringify(result.body));
 assert.deepEqual(calls.map(c=>c.url.href),[f.env.XPRESSBEES_API_BASE_URL+"/users/franchise_login",f.env.XPRESSBEES_SERVICEABILITY_URL]);
 assert.equal(JSON.parse(calls[1].init.body).Cod,"prepaid");assert.equal(result.body.data.payment_modes.cod,null);
 assert.equal(result.body.data.payment_modes.prepaid,true);
 for(const patch of [{error:"private-test"},{message:[{...option,origin:"201301"}]},{success:false},{message:[{}]},{status:false},{message:["error"]}]){
  body={status:true,message:[option],...patch};
  const r=await f.http();assert.equal(r.body.data.serviceable,false);assert.doesNotMatch(JSON.stringify(r),/private-test/);
  assert.equal(f.sql.prepare("SELECT status FROM integration_requests WHERE provider='xpressbees' ORDER BY rowid DESC LIMIT 1").get().status,"failed");
 }
 const n=calls.length;f.env.XPRESSBEES_SERVICEABILITY_URL="https://example.invalid/unapproved";
 assert.equal((await f.http()).body.data.serviceable,false);assert.equal(calls.length,n);
});
