import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { parseTrackonAccountCredential, verifiedTrackonTrackingEndpoint, parseTrackonTrackingResponse, fetchTrackonTracking } from "../src/trackon-tracking.ts";

const root = new URL("../", import.meta.url);
const credential={userId:"fixture-user",password:"fixture-pass",appKey:"fixture-key"};
const SECRET=JSON.stringify(credential);
const endpoint="https://api.trackon.in/CrmApi/t1/AWBTrackingCustomer";
const verified={TRACKON_TRACKING_TIMEZONE:"Asia/Kolkata",TRACKON_TRACKING_CONTRACT_VERIFIED:"true",TRACKON_TRACKING_URL:endpoint,TRACKON_TRACKING_VERIFIED_ACCOUNT:"D22808"};
const AWB="00012345";
const DATE="2026-12-20T04:05:00Z";
const TRACKED={AWBNo:AWB,success:true,history:[{status:"Booked",eventTime:"2026-12-19T14:05:00+05:30",city:"Delhi"},{status:"In transit",eventTime:DATE,city:"Noida"}]};
const providerJson=()=>Response.json(TRACKED);
const parse=(v)=>parseTrackonTrackingResponse(v,AWB,credential,Date.parse("2026-12-24T00:00:00Z"));
test("only explicit verified HTTPS operator endpoint and exact account credentials are accepted",()=>{
 for(const url of ["http://trackon-fixture.invalid/verified-tracking","https://127.0.0.1/x","https://localhost/x","https://user:pass@trackon-fixture.invalid/x","https://trackon-fixture.invalid/x?token=secret","https://trackon-fixture.invalid/x#fragment","not a URL"])assert.equal(verifiedTrackonTrackingEndpoint({...verified,TRACKON_TRACKING_URL:url}),null,url);
 assert.equal(verifiedTrackonTrackingEndpoint({...verified,TRACKON_TRACKING_CONTRACT_VERIFIED:"false"}),null);
 assert.equal(verifiedTrackonTrackingEndpoint(verified).href,endpoint);
 for(const value of [undefined,"", "{}", "{", '{"UserID":"u","Pass":123,"AppKey":"a"}','{"userId":"u","UserID":"other","password":"p","appKey":"a"}']) assert.equal(parseTrackonAccountCredential(value),null);
 assert.deepEqual(parseTrackonAccountCredential(SECRET),credential);
 assert.deepEqual(parseTrackonAccountCredential(JSON.stringify({UserID:"fixture-user",Pass:"fixture-pass",AppKey:"fixture-key"})),credential);
});
test("strict scan times, exact AWB, normalized status, no arbitrary description passthrough",()=>{
 const result=parse(TRACKED);assert.equal(result.events.length,2);assert.deepEqual(result.events.map(e=>e.status),["booked","in_transit"]);
 assert.equal(result.events[0].eventTime,"2026-12-19T08:35:00.000Z");
 const echo=parse({...TRACKED,history:[{status:"In transit",eventTime:DATE,city:credential.password,description:credential.appKey}]});assert.equal(echo.events[0].location,"");assert.ok(!JSON.stringify(echo).includes(credential.appKey));
 const invalid=[
  {history:TRACKED.history},{...TRACKED,AWBNo:"another"}, {...TRACKED,history:[{...TRACKED.history[0],AWBNo:"foreign"}]},
  {...TRACKED,AWBNo:12345},
  [{AWBNo:AWB},{status:"Delivered",eventTime:DATE}],
  {...TRACKED,history:[{status:"Delivered",eventTime:"2026-12-20T24:00:00Z"}]},
  {...TRACKED,success:false}, {...TRACKED,error:{message:"bad"}}, {...TRACKED,status:"Unauthorized"},
  {...TRACKED,history:[{status:"status code unconfirmed",eventTime:DATE}]},
  {...TRACKED,history:[{status:"Delivered",eventTime:"2026-12-20T04:05:00"}]},
  {...TRACKED,history:[{status:"Delivered",eventTime:"2026-02-30T04:05:00Z"}]},
  {...TRACKED,history:[{status:"Delivered",eventTime:"2030-01-01T00:00:00Z"}]},
  {...TRACKED,history:[{status:"Delivered",eventTime:DATE},{status:"In transit",eventTime:DATE}]},
  {...TRACKED,history:[{status:"Delivered"}]},
  "html",[]];
 for(const v of invalid)assert.ok(parse(v).code,JSON.stringify(v));
});
test("redirects are rejected, credentials are URL-encoded using legacy contract, bounded transport and no raw provider/error contents",async()=>{
 const e=verifiedTrackonTrackingEndpoint(verified);
 let calls=0;const mock=async(url,init)=>{calls++;const u=new URL(url);assert.equal(u.origin+u.pathname,endpoint);assert.equal(u.searchParams.get("AWBNo"),AWB);assert.equal(u.searchParams.get("AppKey"),credential.appKey);assert.equal(u.searchParams.get("userID"),credential.userId);assert.equal(u.searchParams.get("Password"),credential.password);assert.equal(init.method,"GET");assert.equal(init.redirect,"error");return providerJson();};
 assert.equal((await fetchTrackonTracking(e,credential,AWB,50,mock)).ok,true);assert.equal(calls,1);
 for(const [response,code] of [
  [new Response("login",{headers:{"content-type":"text/html"}}),"TRACKON_INVALID_RESPONSE"],
  [new Response("{",{headers:{"content-type":"application/json"}}),"TRACKON_INVALID_RESPONSE"],
  [new Response(credential.password,{status:401}),"TRACKON_AUTH_FAILED"],
  [new Response(credential.password,{status:429}),"TRACKON_THROTTLED"],
  [new Response(credential.password,{status:503}),"TRACKON_HTTP_ERROR"],
  [new Response("",{status:302,headers:{Location:"https://untrusted.invalid"}}),"TRACKON_HTTP_ERROR"],
  [new Response("x".repeat(512*1024+1),{headers:{"content-type":"application/json"}}),"TRACKON_RESPONSE_TOO_LARGE"]]){
   const r=await fetchTrackonTracking(e,credential,AWB,100,async()=>response);assert.equal(r.code,code);assert.ok(!JSON.stringify(r).includes(credential.password));
 }
 const bad=await fetchTrackonTracking(e,credential,AWB,100,async()=>{throw Error("Secret URL "+credential.password)});assert.equal(bad.code,"TRACKON_REQUEST_FAILED");assert.ok(!JSON.stringify(bad).includes(credential.password));
 assert.equal((await fetchTrackonTracking(e,credential,AWB,5,()=>new Promise(()=>{}))).code,"TRACKON_TIMEOUT");
 const bodyTimeout=await fetchTrackonTracking(e,credential,AWB,5,async()=>new Response(new ReadableStream({pull(){return new Promise(()=>{});}}),{headers:{"content-type":"application/json"}}));assert.equal(bodyTimeout.code,"TRACKON_TIMEOUT");
});

const source=new URL("src/index.ts",root);
const bundle=await build({stdin:{contents:(await readFile(source,"utf8"))+"\nexport { providerRequest };",loader:"ts",resolveDir:fileURLToPath(new URL(".",source))},bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker,providerRequest}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
class D1 {
 constructor(){this.sql=new DatabaseSync(":memory:");}
 prepare(query){const db=this.sql;const bind=(...values)=>({bind,first:async()=>{if(this.beforeScopedLoad&&query.includes("SELECT s.id,s.client_id,s.provider_account_id,s.tracking_number,s.provider_reference,s.status")){const action=this.beforeScopedLoad;this.beforeScopedLoad=null;action();}return db.prepare(query).get(...values)??null;},all:async()=>({results:db.prepare(query).all(...values)}),run:()=>{if(/^SELECT \* FROM \(SELECT id, provider, status, error_code, updated_at/.test(query)){assert.ok(query.split(" UNION ALL ").length<=5,"D1 compound SELECT limit");return{success:true,results:db.prepare(query).all(...values)}}return{success:true,meta:{changes:Number(db.prepare(query).run(...values).changes)}}}});return bind();}
 async batch(statements){if(this.beforeBatch){const f=this.beforeBatch;this.beforeBatch=null;f();}this.sql.exec("BEGIN");try{const result=statements.map(s=>s.run());this.sql.exec("COMMIT");return result;}catch(e){this.sql.exec("ROLLBACK");throw e;}}
}
async function fixture(t){
 const db=new D1();t.after(()=>db.sql.close());
 db.sql.exec(await readFile(new URL("schema.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20261029_pickup_test_classification.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20260917_production_contract.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20260919_provider_accounts.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20260924_trackon_provider.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20260925_xpressbees_rivigo_providers.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20260925_provider_account_client_policies.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20261105_provider_account_readiness.sql",root),"utf8"));
 for(const col of ["pss_reference","lr_number","master_awb","box_awbs_json","provider_booking_id","provider_pickup_id","weight_source","weight_override_kg","weight_updated_at","dimensions_json"])db.sql.exec("ALTER TABLE shipments ADD COLUMN "+col+" TEXT;");
 db.sql.exec(await readFile(new URL("migrations/20261014_fujiyama_tracking_refresh.sql",root),"utf8"));
 db.sql.exec("CREATE TABLE pricing_provider_costs(shipment_id,provider_status);");
 const insert=db.sql.prepare("INSERT INTO provider_accounts(id,provider,account_name,credential_secret_name,client_id,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,created_by_user_id) VALUES (?,'trackon',?,?,?,'active','ready',1,1,1,1,'fixture')");
 insert.run("account-one","D22808","TRACKON_CREDENTIALS_JSON_FIXTURE",null);insert.run("foreign-account","OTHER","TRACKON_CREDENTIALS_JSON_FOREIGN","client-b");
 db.sql.exec("INSERT INTO provider_account_client_policies(provider_account_id,client_id,enabled) VALUES ('account-one','client-a',1),('foreign-account','client-b',1)");
 const sh=db.sql.prepare("INSERT INTO shipments(id,client_id,provider_account_id,provider,tracking_number,provider_reference,status) VALUES (?,?,?,'trackon',?,?,'booked')");
 sh.run("own","client-a","account-one",AWB,AWB);sh.run("foreign","client-b","foreign-account",AWB,AWB);
 const keys={client:"fixture-api-own",foreign:"fixture-api-foreign",noScope:"fixture-api-no-scope",quote:"fixture-api-quote"};
 for(const [k,v] of Object.entries(keys)){
  const c=k==="foreign"?"client-b":"client-a";
  db.sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES(?,?,?,'fixture',?,'test','active','fixture')").run(k,c,k,createHash("sha256").update(v).digest("hex"));
  if(k!=="noScope")db.sql.prepare("INSERT INTO api_key_scopes(api_key_id,scope) VALUES (?,?)").run(k,k==="quote"?"quotes.create":"tracking.read");
 }
 const authContexts={master:{roles:[{role_code:"super_admin",scope:"system"}],active_client_ids:[],audience:"system",permissions:[]},reader:{roles:[{role_code:"employee",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:[{permission_key:"admin.tracking.view"}]},refresher:{roles:[{role_code:"employee",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:[{permission_key:"admin.tracking.view"},{permission_key:"admin.tracking.refresh"}]}};
 const env={DB:db,SUPABASE_URL:"https://isolated.supabase.invalid",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",ENABLE_PROVIDER_CALLS:"true",ENVIRONMENT:"staging",...verified,TRACKON_CREDENTIALS_JSON_FIXTURE:SECRET,TRACKON_CREDENTIALS_JSON_FOREIGN:SECRET,TRACKON_CREDENTIALS_JSON:SECRET};
 let calls=0,reply=providerJson;
 const originalFetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=originalFetch;});
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));
   if(url.origin==="https://isolated.supabase.invalid"&&url.pathname==="/rest/v1/rpc/get_auth_context"){
     const bearer=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i,"");
     const c=authContexts[bearer];return Response.json(c?{...c,user_id:"fixture-"+bearer,profile_status:"active",employment_status:"active"}:{});
   }
   if(url.origin==="https://isolated.supabase.invalid"&&url.pathname==="/rest/v1/client_accounts")return Response.json([{id:"client-a",status:"active"}]);
   assert.equal(url.origin+url.pathname,endpoint,"Stub accepts only documented URL");assert.equal(url.searchParams.get("AWBNo"),AWB);assert.equal(init.redirect,"error");calls++;return reply();
 };
 const ctx={waitUntil(){},passThroughOnException(){}};
 const get=async (path="shipments/own/tracking",actor="client")=>{
  const headers=actor===null?{}:keys[actor]?{authorization:"ApiKey "+keys[actor]}:{authorization:"Bearer "+actor};
  const res=await worker.fetch(new Request("https://isolated.test/"+(path.startsWith("public/")?path:"v1/"+path),{headers}),env,ctx);return {status:res.status,body:await res.json()};
 };
 const own=()=>db.sql.prepare("SELECT * FROM shipments WHERE id='own'").get();
 const eventCount=()=>Number(db.sql.prepare("SELECT count(*) AS n FROM tracking_events WHERE shipment_id='own'").get().n);
 const integration=()=>db.sql.prepare("SELECT status,error_code,error_message,attempt_count FROM integration_requests ORDER BY rowid DESC LIMIT 1").get();
 return {db,env,get,own,eventCount,integration,setReply:f=>{reply=f;},calls:()=>calls};
}
test("actual authenticated Worker GET tracking: tenant binding, account policy, no credential fallback, no false readiness",async t=>{
 const f=await fixture(t);
 assert.equal((await f.get(undefined,null)).status,401);
 assert.equal((await f.get(undefined,"noScope")).status,403);
 assert.equal((await f.get(undefined,"foreign")).status,404);
 assert.equal((await f.get("shipments/foreign/tracking","client")).status,404);
 assert.equal(f.calls(),0);
 f.env.TRACKON_TRACKING_CONTRACT_VERIFIED="false";
 const disabled=await f.get();assert.equal(disabled.status,200,JSON.stringify(disabled));assert.equal(disabled.body.provider_status,"not_configured");
 const cap=await f.get("provider-capabilities","master");assert.equal(cap.status,200,JSON.stringify(cap));assert.equal(cap.body.data.trackon.configured,false);assert.equal(cap.body.data.trackon.enabled,false);assert.deepEqual(cap.body.data.trackon.capabilities,[]);
 const cc=await f.get("client-courier-capabilities","quote");assert.equal(cc.status,200,JSON.stringify(cc));assert.equal(cc.body.data.trackon.available_for_client,false);assert.equal(cc.body.data.trackon.booking_enabled,false);
 f.env.TRACKON_TRACKING_CONTRACT_VERIFIED="true";
 f.db.sql.prepare("UPDATE provider_account_client_policies SET enabled=0").run();
 assert.equal((await f.get()).body.provider_status,"disabled");
 f.db.sql.prepare("UPDATE provider_account_client_policies SET enabled=1").run();
 f.db.sql.prepare("UPDATE shipments SET provider_account_id=NULL WHERE id='own'").run();
 assert.equal((await f.get()).body.provider_status,"disabled");
 f.db.sql.prepare("UPDATE shipments SET provider_account_id='account-one' WHERE id='own'").run();
 delete f.env.TRACKON_CREDENTIALS_JSON_FIXTURE;
 assert.equal((await f.get()).body.provider_status,"not_configured","global fallback secret cannot be used");
 f.env.TRACKON_CREDENTIALS_JSON_FIXTURE=SECRET;
 f.env.TRACKON_TRACKING_URL="http://trackon-fixture.invalid/verified-tracking";
 assert.equal((await f.get()).body.provider_status,"not_configured");
 f.env.TRACKON_TRACKING_URL=endpoint;
 assert.equal((await f.get("shipments/own/tracking?refresh=1","reader")).body.provider_status,"not_requested");
 for(const op of ["shipments","labels","pickups","quotes","serviceability"]){
  const result=await providerRequest(f.env,"trackon",op,{shipment_id:"own",provider_account_id:"account-one",tracking_number:AWB},"test", "client-a");
  assert.equal(result.status,"unsupported",op);
 }
 const arbitrary=await providerRequest(f.env,"trackon","tracking",{tracking_number:AWB},"test");assert.equal(arbitrary.status,"disabled");
 const unknown=await f.get("public/track?reference=unknown&provider=trackon",null);assert.equal(unknown.status,200,JSON.stringify(unknown));assert.equal(unknown.body.data,null);
 const ambiguous=await f.get("public/track?reference="+AWB+"&provider=trackon",null);assert.equal(ambiguous.status,200,JSON.stringify(ambiguous));assert.equal(ambiguous.body.data,null);
 // A correctly formed but unsupported Trackon webhook must not update a
 // shipment or store a raw payload. The fixture supplies a synthetic secret.
 f.env.TRACKON_WEBHOOK_SECRET="synthetic-webhook";
 const hook=await worker.fetch(new Request("https://isolated.test/v1/webhooks/trackon",{method:"POST",headers:{"x-trackon-webhook-token":"synthetic-webhook","content-type":"application/json"},body:JSON.stringify({AWBNo:AWB,status:"Delivered"})}),f.env,{waitUntil(){}});
 assert.equal(hook.status,503);assert.equal(f.db.sql.prepare("SELECT count(*) AS n FROM webhook_events WHERE provider='trackon'").get().n,0);
 assert.equal(f.calls(),0);assert.equal(f.eventCount(),0);
 const active=await f.get("provider-capabilities","master");assert.equal(active.body.data.trackon.enabled,true);assert.deepEqual(active.body.data.trackon.capabilities,["tracking"]);
 const live=await f.get("client-courier-capabilities","quote");assert.equal(live.body.data.trackon.tracking_enabled,true);assert.equal(live.body.data.trackon.booking_enabled,false);assert.equal(live.body.data.trackon.rate_enabled,false);assert.equal(live.body.data.trackon.label_enabled,false);
});
test("successful panel/API refresh persists exact dated events, idempotency and no financial/provider-account mutation",async t=>{
 const f=await fixture(t);
 const original=f.own();
 const response=await f.get("shipments/own/tracking?refresh=1","refresher");assert.equal(response.status,200,JSON.stringify(response));assert.equal(response.body.provider_status,"accepted");assert.equal(response.body.data.length,2);assert.equal(f.eventCount(),2);
 assert.equal(f.own().status,"in_transit");assert.equal(f.own().provider_account_id,original.provider_account_id);assert.equal(f.own().tracking_number,original.tracking_number);assert.equal(f.own().total_weight_kg,original.total_weight_kg);assert.equal(f.own().edd,original.edd);assert.equal(f.integration().status,"succeeded");
 assert.equal(f.db.sql.prepare("SELECT status FROM shipments WHERE id='foreign'").get().status,"booked");
 assert.equal((await f.get()).body.provider_status,"accepted");assert.equal(f.eventCount(),2);
 const concurrent=await Promise.all([f.get(),f.get()]);assert.deepEqual(concurrent.map(r=>r.body.provider_status),["accepted","accepted"]);assert.equal(f.eventCount(),2);
 assert.ok(!JSON.stringify(response).includes(credential.password));
 f.setReply(()=>Response.json({AWBNo:AWB,status:"Delivered",eventTime:"2026-12-21T06:22:00Z"}));assert.equal((await f.get()).body.provider_status,"accepted");assert.equal(f.own().status,"delivered");assert.equal(f.own().delivered_at,"2026-12-21T06:22:00.000Z");
 f.setReply(providerJson);const stale=await f.get();assert.equal(stale.body.provider_status,"failed");assert.equal(f.own().status,"delivered");assert.equal(f.integration().error_code,"TRACKON_STALE_RESPONSE");assert.equal(f.eventCount(),3);
});
test("login HTML, malformed data, mismatch and upstream errors preserve status and last success; safe later retry",async t=>{
 const f=await fixture(t);
 assert.equal((await f.get()).body.provider_status,"accepted");
 const original=f.own(), n=f.eventCount();
 for(const [reply,code] of [
  [()=>new Response("login "+credential.password,{headers:{"content-type":"text/html"}}),"TRACKON_INVALID_RESPONSE"],
  [()=>Response.json({...TRACKED,AWBNo:"foreign-awb"}),"TRACKON_REFERENCE_MISMATCH"],
  [()=>Response.json({AWBNo:AWB,success:false,status:"Delivered",eventTime:DATE,error:credential.password}),"TRACKON_INVALID_RESPONSE"],
  [()=>new Response("x"+credential.password,{status:401}),"TRACKON_AUTH_FAILED"],
  [()=>new Response("x"+credential.password,{status:500}),"TRACKON_HTTP_ERROR"],
  [()=>{throw Error("raw secret "+credential.password)},"TRACKON_REQUEST_FAILED"]]){
  f.setReply(reply);const r=await f.get();assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.provider_status,"failed");assert.ok(!JSON.stringify(r).includes(credential.password));
  assert.equal(f.integration().error_code,code);assert.equal(f.integration().status,"failed");assert.equal(f.integration().attempt_count,1);
  assert.ok(!JSON.stringify(f.integration()).includes(credential.password));assert.equal(f.own().status,original.status);assert.equal(f.own().provider_last_success_at,original.provider_last_success_at);assert.equal(f.eventCount(),n);
 }
 f.setReply(providerJson);assert.equal((await f.get()).body.provider_status,"accepted");assert.equal(f.eventCount(),n);assert.equal(f.own().provider_last_error_code,null);
});
test("revoked assignment while carrier request or DB batch is in flight cannot persist cross-tenant events",async t=>{
 const f=await fixture(t);
 f.setReply(()=>{f.db.sql.prepare("UPDATE provider_account_client_policies SET enabled=0 WHERE client_id='client-a'").run();return providerJson();});
 const revoked=await f.get();assert.equal(revoked.body.provider_status,"failed");assert.equal(f.eventCount(),0);assert.equal(f.own().status,"booked");
 f.db.sql.prepare("UPDATE provider_account_client_policies SET enabled=1 WHERE client_id='client-a'").run();f.setReply(providerJson);
 f.db.beforeBatch=()=>{f.db.sql.prepare("UPDATE shipments SET provider_account_id='foreign-account' WHERE id='own'").run();};
 const raced=await f.get();assert.equal(raced.body.provider_status,"failed");assert.equal(f.eventCount(),0);assert.equal(f.own().status,"booked");
});
test("tracking timeline remains scoped when shipment tenant changes during a refresh", async t => {
 const f = await fixture(t);
 f.setReply(() => {
   f.db.sql.prepare("UPDATE shipments SET client_id='client-b',provider_account_id='foreign-account' WHERE id='own'").run();
   f.db.sql.prepare("INSERT INTO tracking_events(id,shipment_id,status,description) VALUES ('foreign-event','own','delivered','foreign-tenant synthetic event')").run();
   return providerJson();
 });
 const result=await f.get();
 assert.equal(result.status,404,JSON.stringify(result));
 assert.ok(!JSON.stringify(result.body).includes("foreign-tenant synthetic event"));
 assert.equal(f.integration().error_code,"TRACKON_SCOPE_CHANGED");
 assert.equal(f.eventCount(),1,"no Trackon response events persisted");
});
test("production-client tracking cannot return QA history after reclassification during refresh", async t => {
 const f = await fixture(t);
 f.setReply(() => {
   f.db.sql.prepare("UPDATE shipments SET is_test=1 WHERE id='own'").run();
   f.db.sql.prepare("INSERT INTO tracking_events(id,shipment_id,status,description,event_time) VALUES ('qa-event','own','booked','hidden synthetic QA event','2026-12-18T00:00:00Z')").run();
   return providerJson();
 });
 const result=await f.get();
 assert.equal(result.status,404,JSON.stringify(result));
 assert.ok(!JSON.stringify(result.body).includes("hidden synthetic QA event"));
 assert.equal(f.integration().error_code,"TRACKON_SCOPE_CHANGED");
 assert.equal(f.eventCount(),1,"no response events applied across QA transition");
});

test("production tracking rechecks visibility before an account-bound carrier call", async t => {
 const f=await fixture(t);
 f.db.beforeScopedLoad=()=>f.db.sql.prepare("UPDATE shipments SET is_test=1 WHERE id='own'").run();
 const result=await f.get();
 assert.equal(result.status,404,JSON.stringify(result));
 assert.equal(f.calls(),0,"no provider request after hiding a shipment");
 assert.equal(f.eventCount(),0);
});
test("QA reclassification inside the write batch cannot persist stale tracking events", async t => {
 const f=await fixture(t);
 f.db.beforeBatch=()=>f.db.sql.prepare("UPDATE shipments SET is_test=1 WHERE id='own'").run();
 const result=await f.get();
 assert.equal(result.status,404,JSON.stringify(result));
 assert.equal(f.integration().error_code,"TRACKON_SCOPE_CHANGED");
 assert.equal(f.eventCount(),0);
 assert.equal(f.own().status,"booked");
});
test("visible empty timelines stay 200 and authorized staff QA tracking remains scoped", async t => {
 const f=await fixture(t);
 f.env.TRACKON_TRACKING_CONTRACT_VERIFIED="false";
 const empty=await f.get();assert.equal(empty.status,200);assert.deepEqual(empty.body.data,[]);
 f.db.sql.prepare("UPDATE shipments SET is_test=1 WHERE id='own'").run();
 assert.equal((await f.get()).status,404);
 const reader=await f.get(undefined,"reader");assert.equal(reader.status,200);assert.deepEqual(reader.body.data,[]);assert.equal(reader.body.provider_status,"not_requested");
 f.env.TRACKON_TRACKING_CONTRACT_VERIFIED="true";
 const staff=await f.get(undefined,"refresher");assert.equal(staff.status,200);assert.equal(staff.body.provider_status,"accepted");assert.equal(staff.body.data.length,2);
 assert.equal(f.eventCount(),2);assert.equal((await f.get()).status,404);
});

test("Trackon Customer Tracking PDF: staff refresh binds sibling details, requires confirmed timezone and rejects ambiguous events",async t=>{
 const f=await fixture(t);
 const scan=(TRACKING_CODE,EVENTTIME)=>({TRACKING_CODE,EVENTDATE:"20/12/2026",EVENTTIME,CURRENT_CITY:"NOIDA",CURRENT_STATUS:"private consignee"});
 const sample={summaryTrack:{AWBNO:AWB,...scan("DDUB","11:57:00")},lstDetails:[scan("DDUB","11:57:00"),scan("MFTD","10:05:00"),scan("BOKN","08:30:00")],ResponseStatus:{ErrorCode:null,Message:"SUCCESS",StackTrace:null,Errors:null}};
 const refresh=()=>f.get("shipments/own/tracking?refresh=1","refresher");
 delete f.env.TRACKON_TRACKING_TIMEZONE;
 f.setReply(()=>Response.json(sample));
 assert.equal((await refresh()).body.provider_status,"not_configured");assert.equal(f.calls(),0);
 f.env.TRACKON_TRACKING_TIMEZONE="Asia/Kolkata";
 for(const patch of [{ResponseStatus:{...sample.ResponseStatus,Message:"FAIL"}}, {lstDetails:[{...sample.lstDetails[1],AWBNo:"foreign"}]}, {lstDetails:[scan("ZZZZ","08:10:00")]}, {lstDetails:[scan("MFTD","12:10:00")]}, {lstDetails:[{...sample.lstDetails[1],EVENTDATE:"31/02/2026"}]}, {lstDetails:[scan("BOKN","11:57:00")]}]){
   f.setReply(()=>Response.json({...sample,...patch}));
   assert.equal((await refresh()).body.provider_status,"failed");
   assert.equal(f.eventCount(),0);
 }
 f.setReply(()=>new Response(JSON.stringify(sample),{headers:{"content-type":"text/json; charset=utf-8"}}));
 const result=await refresh();
 assert.equal(result.body.provider_status,"accepted");
 assert.equal(f.own().delivered_at,"2026-12-20T06:27:00.000Z");
 assert.equal(JSON.stringify(result).includes("private consignee"),false);
 assert.equal((await refresh()).body.provider_status,"accepted");
 assert.equal(f.eventCount(),3);
});

test("December 31 HTTPS tracking contract: GET, minute and second precision, no network",async()=>{
 const url=new URL("https://api.trackon.in/CrmApi/t1/AWBTrackingCustomer");
 const sample=(clock)=>({summaryTrack:{AWBNO:AWB,EVENTDATE:"20/12/2026",EVENTTIME:clock,TRACKING_CODE:"DDUB"},lstDetails:[{TRACKING_CODE:"BOKN",EVENTDATE:"20/12/2026",EVENTTIME:"09:13"}],ResponseStatus:{Message:"SUCCESS",Errors:null,ErrorCode:null,StackTrace:null}});
 for(const [clock,expected] of [["11:57","2026-12-20T06:27:00.000Z"],["11:57:02","2026-12-20T06:27:02.000Z"]]){
  let captured;
  const mock=async (input,options)=>{captured={url:new URL(input),options};return Response.json(sample(clock))};
  const result=await fetchTrackonTracking(url,credential,AWB,5000,mock,"Asia/Kolkata");
  assert.equal(captured.options.method,"GET");assert.equal(captured.options.redirect,"error");
  assert.equal(captured.url.origin+captured.url.pathname,url.href);
  assert.deepEqual(Object.fromEntries(captured.url.searchParams),{AWBNo:AWB,AppKey:credential.appKey,userID:credential.userId,Password:credential.password});
  assert.equal(result.ok,true);assert.equal(result.events.length,2);
  assert.equal(result.events.at(-1).eventTime,expected);
 }
 for(const invalid of ["24:00","00:60","10:4","11:","-2:33","11:34:60"]){
  assert.equal(parseTrackonTrackingResponse(sample(invalid),AWB,credential,Date.now(),"Asia/Kolkata").code,"TRACKON_INVALID_RESPONSE");
 }
 assert.equal(parseTrackonTrackingResponse(sample("11:57"),AWB,credential).code,"TRACKON_INVALID_RESPONSE");
});

const pilotConfig={TRACKON_TRACKING_CONTRACT_VERIFIED:"false",TRACKON_TEST_ENABLED:"true",TRACKON_TEST_ACCOUNT:"D22808",TRACKON_TEST_AWB:AWB,TRACKON_TRACKING_TIMEZONE:""};
const probe=async(f,actor="master",body=undefined,suffix="")=>{
 const response=await worker.fetch(new Request("https://isolated.test/v1/trackon/connection-test"+suffix,{method:"POST",headers:{authorization:actor==="api"?"ApiKey fixture-api-own":"Bearer "+actor},body}),f.env,{waitUntil(){},passThroughOnException(){}});
 return {status:response.status,cache:response.headers.get("cache-control"),body:await response.json()};
};
const proof={summaryTrack:{AWBNO:AWB,TRACKING_CODE:"BOKN",CURRENT_STATUS:"private description"},lstDetails:[],ResponseStatus:{Message:"SUCCESS",Errors:null,ErrorCode:null,StackTrace:null}};
test("Master check verifies only a preset AWB without enabling live sync, leaking data or creating tracking records",async t=>{
 const f=await fixture(t);Object.assign(f.env,pilotConfig);
 const before=f.own();
 const cap=(await f.get("provider-capabilities","master")).body.data.trackon;
 assert.equal(cap.connection_test_ready,true);assert.equal(cap.enabled,false);assert.equal(cap.tracking_account,"D22808");
 assert.ok(cap.activation_blockers.includes("trackon_scan_timezone_unconfirmed"));
 assert.ok(!cap.activation_blockers.some(x=>x.includes("credentials")));
 assert.equal(f.calls(),0);
 for(const actor of ["reader","refresher","api"])assert.equal((await probe(f,actor)).status,403);
 assert.equal((await probe(f,"master",JSON.stringify({awb:"123"}))).status,400);
 assert.equal((await probe(f,"master",undefined,"?awb=123")).status,400);
 assert.equal(f.calls(),0);
 f.setReply(()=>Response.json(proof));
 const r=await probe(f,"master","");assert.equal(r.status,200,JSON.stringify(r));assert.match(r.cache,/no-store/);
 assert.deepEqual(r.body.data,{matched:true,account:"D22808"});
 for(const text of [AWB,...Object.values(credential),"private description"])assert.equal(JSON.stringify([r,cap]).includes(text),false);
 assert.equal((await probe(f)).status,429);assert.equal(f.calls(),1);
 assert.equal((await f.get()).body.provider_status,"not_configured");assert.equal(f.calls(),1);
 assert.deepEqual(f.own(),before);assert.equal(f.eventCount(),0);assert.equal(f.integration(),undefined);
});
test("No pilot by default or with missing binding, foreign account, disabled calls, wrong endpoint or missing approval",async t=>{
 const f=await fixture(t);assert.equal((await probe(f)).status,409);
 const base={...f.env,...pilotConfig};
 for(const patch of [{TRACKON_TEST_AWB:""},{TRACKON_TEST_AWB:"x".repeat(16)},{TRACKON_TEST_ENABLED:"false"},{TRACKON_TEST_ACCOUNT:"OTHER"},{ENABLE_PROVIDER_CALLS:"false"},{TRACKON_TRACKING_URL:"https://wrong.invalid/test"},{TRACKON_CREDENTIALS_JSON_FIXTURE:undefined}]){
   Object.assign(f.env,base,patch);assert.equal((await probe(f)).status,409);
 }
 assert.equal(f.calls(),0);
});
test("Test rejects wrong AWB and does not copy the carrier response",async t=>{
 const f=await fixture(t);Object.assign(f.env,pilotConfig);
 f.setReply(()=>Response.json({...proof,lstDetails:[{TRACKING_CODE:"DDUB",AWBNO:"foreign"}]}));
 const r=await probe(f);assert.equal(r.status,502);assert.equal(r.body.error.code,"TRACKON_REFERENCE_MISMATCH");assert.equal(JSON.stringify(r).includes("private description"),false);
 assert.equal(f.eventCount(),0);
});
test("Only documented HTTPS endpoint and unambiguous credential spellings",async()=>{
 assert.deepEqual(parseTrackonAccountCredential(JSON.stringify({Appkey:credential.appKey,userID:credential.userId,Password:credential.password})),credential);
 assert.equal(parseTrackonAccountCredential(JSON.stringify({...credential,Password:"conflict"})),null);
 for(const u of [endpoint+"/",endpoint.replace("api.","other."),endpoint.replace("/t1/","/t2/")]){
   assert.equal(verifiedTrackonTrackingEndpoint({...verified,TRACKON_TRACKING_URL:u}),null);
   let called=false;assert.equal((await fetchTrackonTracking(new URL(u),credential,AWB,20,async()=>{called=true})).ok,false);assert.equal(called,false);
 }
});

async function franchiseFixture(t){
 const f=await fixture(t);
 f.db.sql.exec("UPDATE provider_accounts SET provider='xpressbees',credential_secret_name='XPRESSBEES_CREDENTIALS_JSON_TEST' WHERE id='account-one';UPDATE shipments SET provider='xpressbees' WHERE id='own'");
 f.env.XPRESSBEES_API_BASE_URL="https://ship.xpressbees.com/api";
 f.env.XPRESSBEES_CREDENTIALS_JSON_TEST=JSON.stringify({email:"test@unit.invalid",password:"private-fixture"});
 const other=globalThis.fetch,calls=[];
 const scan=(status_code,ship_status,event_time)=>({awb_number:AWB,status_code,ship_status,event_time,location:"private address",message:"private name",rto_awb:""});
 const data={response:true,tracking_data:{delivered:[scan("DLVD","delivered","1648215180")],"pending pickup":[scan("DRC","pending pickup","1648215100")],"in transit":[scan("PUD","in transit","1648215110"),scan("RAD","in transit","1648215120")],"out for delivery":[scan("OFD","out for delivery","1648215170")]}};
 let callback=()=>Response.json(data);
 globalThis.fetch=async (input,init)=>{
   const u=new URL(input);
   if(u.origin==="https://isolated.supabase.invalid")return other(input,init);
   calls.push({u,init});
   if(u.pathname==="/api/users/franchise_login")return Response.json({status:true,data:"test-bearer"});
   return callback();
 };
 return {...f,data,requests:calls,respond:g=>callback=g};
}
test("XpressBees PSS franchise contract: account login and POST, full epoch timeline, no invented booking",async t=>{
 const f=await franchiseFixture(t);
 assert.equal((await f.get(undefined,"foreign")).status,404);
 assert.equal((await f.get(undefined,"reader")).body.provider_status,"not_requested");
 assert.equal(f.requests.length,0);
 const before=f.own();
 const r=await f.get("shipments/own/tracking?refresh=1","refresher");
 assert.equal(r.body.provider_status,"accepted",JSON.stringify(r));
 assert.deepEqual(f.requests.map(r=>r.u.href),["https://ship.xpressbees.com/api/users/franchise_login","https://ship.xpressbees.com/api/franchise/shipments/track_shipment"]);
 for(const request of f.requests){assert.equal(request.init.method,"POST");assert.equal(request.init.redirect,"error");}
 assert.deepEqual(JSON.parse(f.requests[1].init.body),{awb_number:AWB});
 assert.equal(f.requests[1].init.headers.Authorization,"Bearer test-bearer");
 assert.deepEqual(r.body.data.map(e=>e.status),["booked","picked_up","in_transit","out_for_delivery","delivered"]);
 assert.ok(r.body.data.every(e=>e.created_by_user_id==="provider:xpressbees"));
 assert.equal(f.own().delivered_at,new Date(1648215180000).toISOString());assert.equal(f.own().total_weight_kg,before.total_weight_kg);
 assert.equal((await f.get()).body.provider_status,"accepted");assert.equal(f.eventCount(),5);
 assert.doesNotMatch(JSON.stringify([r,f.integration()]),/private name|private address|test-bearer|private-fixture/);
});
test("XpressBees rejects wrong waybills, status failures, bad timestamps and partial or contradictory histories",async t=>{
 const f=await franchiseFixture(t);
 const good=f.data.tracking_data.delivered[0];
 for(const bad of [{awb_number:"wrong"},{event_time:"yesterday"},{status_code:"NEW"},{ship_status:"in transit"},{rto_awb:"other"}]){
   f.respond(()=>Response.json({response:true,tracking_data:{...f.data.tracking_data,delivered:[{...good,...bad}]}}));
   assert.equal((await f.get()).body.provider_status,"failed");
 }
 for(const patch of [{response:false},{status:false},{error:"secret"},{tracking_data:{}},{tracking_data:{delivered:[good,good],"out for delivery":[{...good,status_code:"OFD",ship_status:"out for delivery"}]}}]){
   f.respond(()=>Response.json({...f.data,...patch}));assert.equal((await f.get()).body.provider_status,"failed");
 }
 f.respond(()=>new Response("private-fixture",{status:405}));const start=f.requests.length;
 assert.equal((await f.get()).body.provider_status,"failed");assert.equal(f.requests.length-start,2);
 assert.equal(f.eventCount(),0);assert.equal(f.own().status,"booked");assert.doesNotMatch(JSON.stringify(f.integration()),/private-fixture/);
});
test("XpressBees does not fall back to another secret or public AWB and rechecks reassignment",async t=>{
 const f=await franchiseFixture(t);const saved=f.env.XPRESSBEES_CREDENTIALS_JSON_TEST;
 f.env.XPRESSBEES_CREDENTIALS_JSON=saved;delete f.env.XPRESSBEES_CREDENTIALS_JSON_TEST;
 assert.equal((await f.get()).body.provider_status,"not_configured");
 f.env.XPRESSBEES_CREDENTIALS_JSON_TEST=saved;
 assert.equal((await f.get("public/track?provider=xpressbees&reference=123456789",null)).body.data,null);
 assert.equal(f.requests.length,0);
 f.respond(()=>{f.db.sql.exec("UPDATE provider_account_client_policies SET enabled=0");return Response.json(f.data)});
 assert.equal((await f.get()).body.provider_status,"failed");assert.equal(f.eventCount(),0);assert.equal(f.integration().error_code,"XPRESSBEES_SCOPE_CHANGED");
});

test("Ekart: real Worker GET stays gated, then a mocked PSS staging AWB refreshes only the matching account",async t=>{
 const f=await fixture(t),awb="PSSP0000000001",base="https://staging.ekartlogistics.com";
 f.db.sql.exec("UPDATE provider_accounts SET provider='ekart',credential_secret_name='EKART_CREDENTIALS_JSON_QA' WHERE id='account-one'");
 f.db.sql.prepare("UPDATE shipments SET provider='ekart',tracking_number=?,provider_reference=? WHERE id='own'").run(awb,awb);
 const account={merchant:"PSS",base,authorization:"Basic c3ludGhldGlj"};
 f.env.EKART_CREDENTIALS_JSON_QA=JSON.stringify(account);
 f.env.EKART_API_BASE_URL=base;
 const authFetch=globalThis.fetch,seen=[];
 const scan={status:"delivered",event_date_iso8601:"2018-08-28T18:03:33.000+05:30",location:"private data"};
 globalThis.fetch=async(input,init)=>{
   const url=new URL(input);
   if(url.origin==="https://isolated.supabase.invalid")return authFetch(input,init);
   seen.push({url,init});
   if(url.pathname==="/auth/token")return Response.json({Authorization:"Bearer synthetic.token"});
   return Response.json({[awb]:{shipment_id:awb,external_tracking_id:awb,history:[scan]}});
 };
 const caps=async()=> (await f.get("provider-capabilities","master")).body.data.ekart;
 assert.equal((await caps()).enabled,false);
 await f.get();assert.equal(seen.length,0);
 f.env.EKART_ENABLE_PROVIDER_CALLS="true";f.env.EKART_API_BASE_URL="https://api.ekartlogistics.com";
 await f.get();assert.equal(seen.length,0);
 f.env.EKART_API_BASE_URL=base;
 assert.deepEqual((await caps()).capabilities,["tracking"]);
 assert.equal((await f.get(undefined,"reader")).body.provider_status,"not_requested");
 assert.equal((await f.get(undefined,"foreign")).status,404);assert.equal(seen.length,0);
 const r=await f.get(undefined,"refresher");
 assert.equal(r.body.provider_status,"accepted",JSON.stringify(r));assert.equal(r.body.data.length,1);
 assert.equal(r.body.data[0].created_by_user_id,"provider:ekart");
 assert.equal(f.own().status,"delivered");
 assert.deepEqual(seen.map(c=>c.url.href),[base+"/auth/token",base+"/v2/shipments/track"]);
 assert.deepEqual(JSON.parse(seen[1].init.body).tracking_ids,[awb]);
 assert.doesNotMatch(JSON.stringify([r,f.integration()]),/synthetic.token|private data|c3ludGhldGlj/);
 f.db.sql.exec("UPDATE provider_account_client_policies SET enabled=0");
 await f.get();assert.equal(seen.length,2);assert.equal(f.eventCount(),1);
});
test("Trackon credentials present with sync off are not reported as missing",async t=>{
 const f=await fixture(t);f.env.TRACKON_TRACKING_CONTRACT_VERIFIED="false";
 const r=await f.get("provider-account-policies?client_id=client-a","master");
 assert.equal(r.status,200);
 const row=r.body.data.find(x=>x.id==="account-one");
 assert.equal(row.eligible_for_tracking,false);assert.equal(row.eligible_for_booking,false);
 assert.ok(row.blockers.includes("trackon_tracking_contract_unverified"));assert.ok(!row.blockers.includes("credential_not_configured"));
});

test("XpressBees franchise quotes require explicit B2C service, exact itemized total and correct COD",async t=>{
 const f=await franchiseFixture(t);
 const payload={provider_account_id:"account-one",origin_pincode:"110001",destination_pincode:"201301",service_level:"b2c",franchise_service:"B2C surface",weight_kg:0.5,length:10,width:12,height:9,payment_mode:"prepaid"};
 const run=patch=>providerRequest(f.env,"xpressbees","quotes",{...payload,...patch},"fixture","client-a");
 for(const patch of [{service_level:"b2b"},{franchise_service:undefined},{width:0},{payment_mode:"cod",cod_amount:0},{cod_amount:200}]){
   assert.equal((await run(patch)).status,"invalid_request");
 }
 assert.equal(f.requests.length,0);
 const surface={name:"B2C surface",courier_charges:20.8,cod_charges:0,total_price:20.8};
 const air={name:"B2C Air",courier_charges:40,cod_charges:0,total_price:40};
 f.respond(()=>Response.json({status:true,message:[air,surface]}));
 const r=await run({});assert.equal(r.status,"accepted",JSON.stringify(r));assert.equal(r.amount,20.8);
 assert.equal(f.requests.at(-1).u.pathname,"/api/franchise/shipments/calculate_pricing");
 assert.deepEqual(JSON.parse(f.requests.at(-1).init.body),{order_type_user:"ecom",origin:"110001",destination:"201301",weight:"0.5",length:"10",height:"9",breadth:"12",cod_amount:"0",cod:"no"});
 assert.equal((await run({payment_mode:"cod",cod_amount:23})).status,"accepted");
 assert.equal(JSON.parse(f.requests.at(-1).init.body).cod,"yes");
 for(const message of [[air],[surface,surface],[{...surface,total_price:1}],[{...surface,total_price:-1}],[],[{...surface,error:"private"}]]){
   f.respond(()=>Response.json({status:true,message}));const bad=await run({});assert.equal(bad.status,"failed");assert.equal(bad.amount,undefined);
 }
 assert.equal(f.eventCount(),0);
});

test("XpressBees forward shipment contract: grams, one parcel, no defaults, exact courier and carrier acknowledgement",async t=>{
 const f=await franchiseFixture(t);
 const address={name:"Fixture",line:"Test",city:"Delhi",state:"Delhi",pincode:"110001",phone:"0000000000"};
 const payload={provider_account_id:"account-one",origin_address:address,destination_address:address,invoice_reference:"SYN-INV",invoice_date:"2026-12-31",order_id:"QA-01",description:"Not for dispatch",xpressbees_courier_id:"01",pickup_location:"franchise",declared_value:100,order_amount:100,shipping_charges:0,discount:0,cod_charges:0,payment_mode:"prepaid",pieces:1,total_weight_kg:0.7,dimensions:[{length:11,width:12,height:13}]};
 const run=patch=>providerRequest(f.env,"xpressbees","shipments",{...payload,...patch},"mock","client-a","qa-"+crypto.randomUUID());
 assert.equal((await run({})).status,"safety_disabled");
 f.env.XPRESSBEES_ENABLE_SHIPMENT_CREATION="true";
 for(const patch of [{pieces:2},{xpressbees_courier_id:""},{invoice_reference:null},{invoice_date:"2026-02-30"},{dimensions:[]},{order_id:"x".repeat(21)},{order_amount:200},{declared_value:50000,order_amount:50000}]){
   assert.equal((await run(patch)).status,"invalid_request");
 }
 assert.equal(f.requests.length,0);
 const ack={response:true,message:"booked",shipping_id:35,awb_number:AWB,courier_id:1,label:"https://private.invalid/not-public"};
 f.respond(()=>Response.json(ack));const r=await run({});
 assert.equal(r.status,"accepted",JSON.stringify(r));assert.equal(r.providerReference,AWB);assert.equal(r.providerBookingId,"35");
 assert.doesNotMatch(JSON.stringify(r),/private.invalid/);
 const data=JSON.parse(f.requests.at(-1).init.body);assert.equal(data.weight,"700");assert.equal(data.breadth,"12");assert.equal(data.invoice[0].invoice_date,payload.invoice_date);
 for(const patch of [{response:false},{error:"private data"},{courier_id:2},{awb_number:""},{shipping_id:null}]){
   f.respond(()=>Response.json({...ack,...patch}));const count=f.requests.length;
   const bad=await run({});assert.equal(bad.status,"failed");assert.equal(bad.error_code,"XPRESSBEES_RECONCILIATION_REQUIRED");assert.equal(f.requests.length-count,2);
 }
});
