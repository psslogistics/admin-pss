import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {createHmac,randomUUID} from "node:crypto";
import {readBoundedRequestBytes,readBoundedRequestText} from "../src/bounded-request-body.ts";
const root=new URL("../",import.meta.url);
// Public Rivigo intake is disabled. Keep separate contract coverage for the
// dormant decoder without exposing a test flag or another production route.
const bundled=await build({stdin:{contents:readFileSync(new URL("src/index.ts",root),"utf8")+"\nexport {handleRivigoWebhook};",loader:"ts",resolveDir:fileURLToPath(new URL("src/",root))},bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker,handleRivigoWebhook}=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
const MAX=1024*1024, encoder=new TextEncoder();
const secrets={delhivery:"synthetic-dl-signature",ekart:"synthetic-ek-signature",rivigo:"synthetic-rivigo-signature"};
const path="/v1/webhooks/";
const routes=["delhivery","ekart","rivigo","delhivery/documents","delhivery/labels"];
const userId=randomUUID(),sessionId=randomUUID(),clientId=randomUUID(),actorToken=[{alg:"HS256",typ:"JWT"},{sub:userId,session_id:sessionId,exp:Math.floor(Date.now()/1000)+3600}].map(x=>Buffer.from(JSON.stringify(x)).toString("base64url")).join(".")+".synthetic-signature";
const mockPassword="SYNTHETIC-credential-123";
const labelToken="synthetic-label-token";
const fixture=()=>{
 const sql=new DatabaseSync(":memory:");
 for(const f of ["schema.sql","migrations/20260917_production_contract.sql","migrations/20260919_provider_accounts.sql","migrations/20261024_label_callback_tokens.sql","client-preferences.sql"])sql.exec(readFileSync(new URL(f,root),"utf8"));
 // Schema plus production contract overlap historical migrations. Apply only
 // the missing typed shipment fields from their actual migration definitions.
 const columns=new Set(sql.prepare("PRAGMA table_info(shipments)").all().map(row=>row.name));
 for(const file of ["migrations/20260925_provider_account_client_policies.sql","migrations/20261012_explicit_provider_references.sql","migrations/20261001_public_shipment_references.sql"]){for(const line of readFileSync(new URL(file,root),"utf8").split(/\r?\n/)){const match=line.match(/^ALTER TABLE shipments ADD COLUMN (\w+) TEXT;$/);if(match&&!columns.has(match[1])){sql.exec(line);columns.add(match[1]);}}}
 const db={prepare(q){const bind=(...args)=>({bind,first:async()=>sql.prepare(q).get(...args)??null,all:async()=>({results:sql.prepare(q).all(...args)}),run:async()=>({success:true,meta:{changes:Number(sql.prepare(q).run(...args).changes)}})});return bind()},async batch(stmts){sql.exec("BEGIN");try{const values=await Promise.all(stmts.map(s=>s.run()));sql.exec("COMMIT");return values}catch(e){sql.exec("ROLLBACK");throw e;}}};
 sql.prepare("INSERT INTO delhivery_label_callback_tokens(token,shipment_id,client_id,label_size,expires_at) VALUES (?,?,?,?,datetime('now','+1 day'))").run(labelToken,"synthetic-missing-shipment",clientId,"A4");
 let puts=0,patches=0,authCalls=0;
 const profile={id:userId,status:"active",must_change_password:true,updated_at:"2026-12-24T17:00:00Z"};
 const oldFetch=globalThis.fetch;
 globalThis.fetch=async(url,opts={})=>{
  const u=new URL(String(url));assert.equal(u.hostname,"auth.fixture.invalid","No external upstream allowed");
  const token=new Headers(opts.headers).get("authorization");
  if(u.pathname==="/rest/v1/rpc/get_auth_context"){authCalls++;return Response.json({user_id:userId,profile_status:"active",audience:"client",roles:[{scope:"client",role_code:"client_user"}],active_client_ids:[clientId]});}
  if(u.pathname==="/auth/v1/user"&&opts.method==="GET"){assert.equal(token,"Bearer "+actorToken);return Response.json({id:userId});}
  if(u.pathname==="/auth/v1/user"&&opts.method==="PUT"){assert.equal(token,"Bearer "+actorToken);assert.equal(JSON.parse(opts.body).password,mockPassword);puts++;return Response.json({id:userId});}
  if(u.pathname==="/rest/v1/profiles"&&opts.method==="GET")return Response.json([profile]);
  if(u.pathname==="/rest/v1/profiles"&&opts.method==="PATCH"){patches++;Object.assign(profile,JSON.parse(opts.body));return Response.json([profile]);}
  throw Error("Unexpected synthetic upstream");
 };
 const env={DB:db,SUPABASE_URL:"https://auth.fixture.invalid",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",SUPABASE_SERVICE_ROLE_KEY:"synthetic-service",ENVIRONMENT:"production",ENABLE_PROVIDER_CALLS:"false",ALLOWED_ORIGINS:"https://client.psslogistics.in",DELHIVERY_WEBHOOK_SECRET:secrets.delhivery,EKART_WEBHOOK_SECRET:secrets.ekart,RIVIGO_WEBHOOK_SECRET:secrets.rivigo};
 const ctx={waitUntil(p){p?.catch?.(()=>undefined)},passThroughOnException(){}};
 const call=async(request)=>{const r=await worker.fetch(request,env,ctx);const json=await r.json();assert.ok(!JSON.stringify(json).includes(mockPassword));return {status:r.status,json};};
 const count=()=>sql.prepare("SELECT count(*) count FROM webhook_events").get().count;
 const checkHandler=async(route,request)=>{
   if(route!=="rivigo") return call(request);
   const r=await handleRivigoWebhook(request,env,"test",{"content-type":"application/json"});
   const json=await r.json();assert.ok(!JSON.stringify(json).includes(mockPassword));return {status:r.status,json};
 };
 return {sql,env,ctx,call,checkHandler,count,get puts(){return puts},get patches(){return patches},get authCalls(){return authCalls},close(){globalThis.fetch=oldFetch;sql.close()}};
};
function streamRequest(url,chunks,{length,headers={},method="POST",infinite=false,fail=false}={}){
 let pulls=0,cancelled=false;
 const source=new ReadableStream({pull(controller){
  if(fail){controller.error(Error("synthetic sensitive stream error"));return;}
  if(pulls<chunks.length){controller.enqueue(chunks[pulls++]);return;}
  if(infinite){pulls++;controller.enqueue(new Uint8Array(1));return;}
  controller.close();
 },cancel(){cancelled=true;}},{highWaterMark:0});
 const request=new Request("https://worker.fixture.invalid"+url,{method,body:source,duplex:"half",headers:{"content-type":"application/json",...(length===undefined?{}:{"content-length":String(length)}),...headers}});
 return {request,get pulls(){return pulls},get cancelled(){return cancelled}};
}
const chunksOver=limit=>[new Uint8Array(limit/2),new Uint8Array(limit/2),new Uint8Array(1)];
const auth={authorization:"Bearer "+actorToken,"Idempotency-Key":"synthetic-"+randomUUID()};
const split=b=>[b.subarray(0,1),b.subarray(1,7),...Array.from({length:Math.ceil(Math.max(0,b.length-7)/19)},(_,i)=>b.subarray(7+i*19,7+(i+1)*19))];

test("bounded reader: exact actual bytes including split UTF8, empty, malformed header, and no excessive pull",async()=>{
 const bytes=encoder.encode("क📦é");
 const a=streamRequest("/x",Array.from(bytes,v=>Uint8Array.of(v)),{length:1});
 assert.equal(await readBoundedRequestText(a.request,bytes.length),"क📦é");assert.equal(a.cancelled,false);
 const b=streamRequest("/x",chunksOver(16),{length:1,infinite:true});
 await assert.rejects(readBoundedRequestBytes(b.request,16),{message:"PAYLOAD_TOO_LARGE"});assert.equal(b.cancelled,true);assert.equal(b.pulls,3);
 const c=streamRequest("/x",[Uint8Array.of(1)],{length:17,infinite:true});
 await assert.rejects(readBoundedRequestBytes(c.request,16),{message:"PAYLOAD_TOO_LARGE"});assert.equal(c.pulls,0);assert.equal(c.cancelled,true);
 const d=streamRequest("/x",[bytes],{length:"NaN"});
 assert.deepEqual(await readBoundedRequestBytes(d.request,bytes.length),bytes);
 assert.deepEqual(await readBoundedRequestBytes(new Request("https://worker.fixture.invalid"),0),new Uint8Array(0));
 const broken=streamRequest("/x",[],{fail:true});await assert.rejects(readBoundedRequestBytes(broken.request,16),{message:"INVALID_REQUEST_BODY"});
 const neverCancel=new ReadableStream({pull(c){c.enqueue(new Uint8Array(17))},cancel(){return new Promise(()=>{})}},{highWaterMark:0});
 const neverReq=new Request("https://worker.fixture.invalid/x",{method:"POST",body:neverCancel,duplex:"half"});
 await assert.rejects(Promise.race([readBoundedRequestBytes(neverReq,16),new Promise((_,reject)=>setTimeout(()=>reject(Error("cancel stalled")),300))]),{message:"PAYLOAD_TOO_LARGE"});
});
test("unauthenticated webhook handler rejects before reading unbounded tail, DB, signature, logs or credential checks",async()=>{
 const f=fixture();const logs=[];const old=console.error;console.error=(...args)=>logs.push(args.join(" "));
 try{
  for(const route of routes){
   for(const length of [undefined,1,MAX+1]){
    const a=streamRequest(path+route,chunksOver(MAX),{length,infinite:true});
    const result=await f.checkHandler(route,a.request);assert.equal(result.status,413,route);assert.equal(result.json.error.code,"PAYLOAD_TOO_LARGE");assert.equal(a.cancelled,true);assert.equal(a.pulls,length===MAX+1?0:3);assert.equal(f.count(),0);
   }
  }
  const utf8=encoder.encode(JSON.stringify({status:"क".repeat(350000)}));assert.ok(utf8.length>MAX);
  const a=streamRequest(path+"delhivery",[utf8],{length:350013});assert.equal((await f.call(a.request)).status,413);assert.equal(a.cancelled,true);
  for(const route of routes){const broken=streamRequest(path+route,[],{fail:true});assert.equal((await f.checkHandler(route,broken.request)).status,400);}
  // Existing Trackon contract stays denied without consuming body.
  const disabled=streamRequest(path+"trackon",chunksOver(MAX),{infinite:true});assert.equal((await f.call(disabled.request)).status,503);assert.equal(disabled.pulls,0);
  const sharedChunks=chunksOver(MAX);const burst=Array.from({length:12},()=>streamRequest(path+"delhivery",sharedChunks,{length:1,infinite:true}));
  const results=await Promise.all(burst.map(s=>f.call(s.request)));assert.ok(results.every(r=>r.status===413));assert.ok(burst.every(s=>s.cancelled&&s.pulls===3));
  assert.equal(f.count(),0);assert.equal(f.authCalls,0);assert.ok(!logs.join(" ").includes("synthetic sensitive stream error"));
 }finally{console.error=old;f.close();}
});
test("webhook handlers accept exact raw signed Unicode body, preserves decoded JSON/database text and duplicate behavior",async()=>{
 const f=fixture();
 try{
  const raw=' { "event_type":"in_transit", "description":"क📦é" } \n';
  const bytes=encoder.encode(raw);
  for(const route of ["delhivery","ekart","rivigo","delhivery/documents"]){
   const provider=route.split("/")[0];const signature=createHmac("sha256",secrets[provider]).update(bytes).digest("hex");
   const a=streamRequest(path+route,split(bytes),{length:1,headers:{"X-Webhook-Signature":"sha256="+signature}});
   const result=await f.checkHandler(route,a.request);assert.equal(result.status,202,JSON.stringify(result));assert.equal(result.json.accepted,true);assert.equal(a.cancelled,false);
   const first=f.count();const same=streamRequest(path+route,split(bytes),{headers:{"X-Webhook-Signature":signature}});assert.equal((await f.checkHandler(route,same.request)).status,202);assert.equal(f.count(),first);
   const modified=streamRequest(path+route,split(encoder.encode(raw+" ")),{headers:{"X-Webhook-Signature":signature}});assert.equal((await f.checkHandler(route,modified.request)).status,401);assert.equal(f.count(),first);
  }
  assert.equal(f.count(),4);
  for(const row of f.sql.prepare("SELECT payload FROM webhook_events").all())assert.equal(row.payload,raw);
  const label=streamRequest(path+"delhivery/labels?token="+labelToken,split(bytes));assert.equal((await f.call(label.request)).status,202);assert.equal(f.count(),5);
  // Verify raw byte signatures, including a valid JSON UTF-8 BOM (decoder strips only on parsing).
  const bom=Uint8Array.from([239,187,191,...encoder.encode('{"event_id":"bom-case"}')]);
  const signature=createHmac("sha256",secrets.delhivery).update(bom).digest("hex");const checked=streamRequest(path+"delhivery",split(bom),{headers:{"X-Webhook-Signature":signature}});assert.equal((await f.call(checked.request)).status,202);
  const wrong=createHmac("sha256",secrets.delhivery).update(new TextDecoder().decode(bom)).digest("hex");
  const normalized=streamRequest(path+"delhivery",split(bom),{headers:{"X-Webhook-Signature":wrong}});const afterBom=f.count();assert.equal((await f.call(normalized.request)).status,202);assert.equal(f.count(),afterBom);
  const invalidUtf8=Uint8Array.from([123,34,120,34,58,34,192,175,34,125]);const invalidSig=createHmac("sha256",secrets.delhivery).update(invalidUtf8).digest("hex");assert.equal((await f.call(streamRequest(path+"delhivery",[invalidUtf8],{headers:{"X-Webhook-Signature":invalidSig}}).request)).status,400);assert.equal(f.count(),afterBom);
  const token=streamRequest(path+"delhivery",split(encoder.encode('{"event_id":"legacy-token"}')),{headers:{"X-Delhivery-Webhook-Token":secrets.delhivery}});assert.equal((await f.call(token.request)).status,202);
  // Valid signature with invalid JSON still fails parsing as before.
  const malformed=encoder.encode("{not-json");const sig=createHmac("sha256",secrets.delhivery).update(malformed).digest("hex");
  assert.equal((await f.call(streamRequest(path+"delhivery",[malformed],{headers:{"X-Webhook-Signature":sig}}).request)).status,400);
  const base=JSON.stringify({event_id:"exact-limit",padding:""});const exact=encoder.encode(JSON.stringify({event_id:"exact-limit",padding:"a".repeat(MAX-base.length)}));assert.equal(exact.length,MAX);
  const exactSig=createHmac("sha256",secrets.delhivery).update(exact).digest("hex");const exactRequest=streamRequest(path+"delhivery",[exact.subarray(0,MAX/2),exact.subarray(MAX/2)],{headers:{"X-Webhook-Signature":exactSig}});assert.equal((await f.call(exactRequest.request)).status,202);assert.equal(exactRequest.cancelled,false);
 }finally{f.close();}
});
test("actual authenticated JSON and password caps, legitimate preferences and password change, unauth denied",async()=>{
 const f=fixture();
 try{
  const oversize=streamRequest("/v1/preferences?client_id="+clientId,chunksOver(MAX),{method:"PUT",headers:auth,length:10,infinite:true});assert.equal((await f.call(oversize.request)).status,413);assert.equal(oversize.cancelled,true);assert.equal(oversize.pulls,3);
  const invalid=streamRequest("/v1/preferences?client_id="+clientId,[encoder.encode("{bad")],{method:"PUT",headers:auth});assert.equal((await f.call(invalid.request)).status,400);
  for(const body of ["null","[]","42","\"string\""]){const malformed=streamRequest("/v1/preferences?client_id="+clientId,[encoder.encode(body)],{method:"PUT",headers:auth});const bad=await f.call(malformed.request);assert.equal(bad.status,400);assert.equal(bad.json.error.code,"VALIDATION_ERROR");}
  assert.equal(f.sql.prepare("SELECT count(*) n FROM client_preferences").get().n,0);
  const normal=streamRequest("/v1/preferences?client_id="+clientId,split(encoder.encode(JSON.stringify({preferences:{warehouse:"दिल्ली",options:[1,"two"]}}))),{method:"PUT",headers:auth,length:1});const p=await f.call(normal.request);assert.equal(p.status,200,JSON.stringify(p));assert.equal(p.json.data.preferences.warehouse,"दिल्ली");assert.deepEqual(p.json.data.preferences.options,[1,"two"]);
  const schedule=streamRequest("/v1/report-email-schedules",chunksOver(8192),{headers:auth,length:1,infinite:true});assert.equal((await f.call(schedule.request)).status,413);assert.equal(schedule.cancelled,true);
  const passBody={password:mockPassword,expected_user_id:userId,expected_session_id:sessionId,required:true};
  const tooBig=streamRequest("/v1/auth/password-change",chunksOver(4096),{headers:auth,length:1,infinite:true});const rejected=await f.call(tooBig.request);assert.equal(rejected.status,413);assert.equal(rejected.json.error.code,"PASSWORD_CHANGE_TOO_LARGE");assert.equal(tooBig.cancelled,true);assert.equal(f.puts,0);assert.equal(f.patches,0);
  const invalidCredential=Uint8Array.from([123,34,120,34,58,34,192,175,34,125]);const invalidPass=await f.call(streamRequest("/v1/auth/password-change",[invalidCredential],{headers:auth}).request);assert.equal(invalidPass.status,400);assert.equal(f.puts,0);
  const unauth=streamRequest("/v1/auth/password-change",chunksOver(4096),{infinite:true});assert.equal((await f.call(unauth.request)).status,401);assert.equal(unauth.pulls,0);
  const pass=streamRequest("/v1/auth/password-change",split(encoder.encode(JSON.stringify(passBody))),{headers:auth,length:1});const done=await f.call(pass.request);assert.equal(done.status,200,JSON.stringify(done));assert.equal(done.json.password_changed,true);assert.equal(f.puts,1);assert.equal(f.patches,1);
 }finally{f.close();}
});
test("webhook authentication: no blank/missing secret, Rivigo UUID-only or invalid HMAC downgrade",async()=>{
 const f=fixture();try{
   const raw=JSON.stringify({event_id:"synthetic-auth-event",AppUuid:"synthetic-public-uuid"});
   const bytes=encoder.encode(raw), signed=(secret)=>createHmac("sha256",secret).update(bytes).digest("hex");
   for (const route of ["delhivery","ekart","rivigo","delhivery/documents"]){
     const provider=route.split("/")[0], key=provider.toUpperCase()+"_WEBHOOK_SECRET", original=f.env[key];
     delete f.env[key];if(provider==="rivigo")f.env.RIVIGO_CREDENTIALS_JSON=JSON.stringify({appUuid:"synthetic-public-uuid",appSecret:"synthetic-app-secret"});
     assert.equal((await f.checkHandler(route,streamRequest(path+route,[bytes],{headers:{"X-Webhook-Signature":signed(original)}}).request)).status,401,route);
     f.env[key]=" ";assert.equal((await f.checkHandler(route,streamRequest(path+route,[bytes],{headers:{"X-Webhook-Signature":signed(" ")}}).request)).status,401,route);
     f.env[key]=original;
     assert.equal((await f.checkHandler(route,streamRequest(path+route,[bytes]).request)).status,401,route);
   }
   assert.equal((await f.call(streamRequest(path+"delhivery",[bytes],{headers:{"X-Delhivery-Webhook-Token":secrets.delhivery,"X-Webhook-Signature":"0".repeat(64)}}).request)).status,401);
   assert.equal((await f.checkHandler("rivigo",streamRequest(path+"rivigo",[bytes],{headers:{"X-Rivigo-Webhook-Token":secrets.rivigo,"X-Webhook-Signature":"0".repeat(64)}}).request)).status,401);
   assert.equal((await f.call(streamRequest(path+"trackon",[bytes],{headers:{"X-Webhook-Signature":signed("synthetic")}}).request)).status,503);
   assert.equal((await f.call(streamRequest(path+"delhivery/labels",[bytes]).request)).status,401);
   assert.equal(f.count(),0);
   assert.equal((await f.checkHandler("rivigo",streamRequest(path+"rivigo",[bytes],{headers:{"X-Rivigo-Webhook-Token":secrets.rivigo}}).request)).status,202);
   assert.equal(f.count(),1);
 }finally{f.close()}
});

test("signed callbacks cannot update a different carrier or ambiguous tenant references; out-for-delivery is not delivered",async()=>{
 const f=fixture();try{
   const add=(id,tenant,provider,status,order,reference)=>f.sql.prepare("INSERT INTO shipments(id,client_id,provider,status,order_id,provider_reference) VALUES(?,?,?,?,?,?)").run(id,tenant,provider,status,order,reference);
   add("own-d","tenant-a","delhivery","in_transit","local-order","local-ref");
   add("own-e","tenant-b","ekart","in_transit","other-order","other-ref");
   add("collision-a","tenant-a","delhivery","in_transit","shared-order","ref-a");
   add("collision-b","tenant-b","delhivery","in_transit","shared-order","ref-b");
   add("typed-only","tenant-b","delhivery","in_transit","typed-order","typed-ref");
   f.sql.prepare("UPDATE shipments SET lr_number='shared-order' WHERE id='typed-only'").run();
   const submit=(provider,body)=>{const bytes=encoder.encode(JSON.stringify(body));return f.checkHandler(provider,streamRequest(path+provider,[bytes],{headers:{"X-Webhook-Signature":createHmac("sha256",secrets[provider]).update(bytes).digest("hex")}}).request)};
   const wrong=await submit("delhivery",{shipment_id:"own-e",status:"out_for_delivery",event_id:"wrong-provider"});
   assert.equal(wrong.status,202);assert.equal(wrong.json.matched,false);
   const dup=await submit("delhivery",{shipment_id:"shared-order",status:"out_for_delivery",event_id:"dup-order"});
   assert.equal(dup.status,202);assert.equal(dup.json.matched,false);
   const valid=await submit("delhivery",{shipment_id:"own-d",status:"out_for_delivery",event_id:"valid-out"});
   assert.equal(valid.status,202,JSON.stringify(valid));
   assert.equal(f.sql.prepare("SELECT status FROM shipments WHERE id='own-d'").get().status,"out_for_delivery");
   assert.equal(f.sql.prepare("SELECT delivered_at FROM shipments WHERE id='own-d'").get().delivered_at,null);
   const repeat=await submit("delhivery",{shipment_id:"own-d",status:"out_for_delivery",event_id:"valid-out"});assert.equal(repeat.status,202);
   assert.equal(f.sql.prepare("SELECT count(*) n FROM tracking_events WHERE shipment_id='own-d'").get().n,1);
   const delivered=await submit("delhivery",{shipment_id:"own-d",status:"delivered",event_id:"valid-final"});
   assert.equal(delivered.status,202);assert.ok(f.sql.prepare("SELECT delivered_at FROM shipments WHERE id='own-d'").get().delivered_at);
   const wrongRivigo=await submit("rivigo",{Cnote:"own-e",EventName:"DELIVERED",ReferenceId:"wrong-rivigo"});assert.equal(wrongRivigo.json.matched,false);
   add("own-r","tenant-c","rivigo","out_for_delivery","r-order","r-ref");
   const validRivigo=await submit("rivigo",{Cnote:"own-r",EventName:"DELIVERED",ReferenceId:"valid-rivigo"});assert.equal(validRivigo.json.applied,true);
   assert.equal(f.sql.prepare("SELECT status FROM shipments WHERE id='own-r'").get().status,"delivered");
   for(const row of f.sql.prepare("SELECT id,status,provider FROM shipments WHERE id IN ('own-e','collision-a','collision-b','typed-only')").all()){assert.equal(row.status,"in_transit");assert.equal(row.provider,row.id==="own-e"?"ekart":"delhivery")}
   assert.equal(f.sql.prepare("SELECT count(*) n FROM tracking_events WHERE shipment_id IN ('own-e','collision-a','collision-b','typed-only')").get().n,0);
 }finally{f.close()}
});

test("label callback scope, hashed event-ID migration compatibility and safe document asset origin",async()=>{
 const f=fixture();const oldFetch=globalThis.fetch;let network=0,puts=0;
 try{
   globalThis.fetch=async()=>{network++;throw Error("Unexpected synthetic provider network")};
   f.env.FILES={put(){puts++;throw Error("Unexpected synthetic R2 write")}};
   const add=f.sql.prepare("INSERT INTO shipments(id,client_id,provider,status,lr_number,provider_reference) VALUES(?,?,?,?,?,?)");
   add.run("valid-label",clientId,"delhivery","booked","lr-safe","lr-safe");
   add.run("wrong-label","another-client","delhivery","booked","lr-wrong","lr-wrong");
   add.run("other-provider",clientId,"ekart","booked","lr-ekart","lr-ekart");
   const tokenInsert=f.sql.prepare("INSERT INTO delhivery_label_callback_tokens(token,shipment_id,client_id,label_size,expires_at) VALUES(?,?,?,?,datetime('now','+1 day'))");
   tokenInsert.run("fixture-valid-token","valid-label",clientId,"a4");
   tokenInsert.run("fixture-wrong-token","wrong-label",clientId,"a4");
   tokenInsert.run("fixture-other-token","other-provider",clientId,"a4");
   const label=(token,body)=>f.call(streamRequest(path+"delhivery/labels?token="+token,[encoder.encode(JSON.stringify(body))]).request);
   for(const [token,reference,size] of [["fixture-wrong-token","lr-wrong","a4"],["fixture-other-token","lr-ekart","a4"],["fixture-valid-token","not-own-ref","a4"],["fixture-valid-token","lr-safe","3x2"]]){
     const r=await label(token,{lrn:reference,label_size:size,url:"https://delhivery.com/synthetic.pdf"});assert.equal(r.status,202,JSON.stringify(r));assert.equal(r.json.matched,false);assert.equal(r.json.saved,0);
   }
   const insecure=await label("fixture-valid-token",{lrn:"lr-safe",label_size:"a4",url:"http://delhivery.com/private.pdf"});assert.equal(insecure.status,202);
   const {createHash}=await import("node:crypto");
   const legacyBody={lrn:"lr-safe",job_id:"legacy-test"};
   const raw=JSON.stringify(legacyBody),hash=createHash("sha256").update(raw).digest("hex").slice(0,16);
   const legacyId="delhivery:label:fixture-valid-token:legacy-test:"+hash;
   f.sql.prepare("INSERT INTO webhook_events(id,provider,event_id,event_type,payload,signature_valid,status) VALUES('legacy-fixture','delhivery',?,'label_generated',?,1,'processed')").run(legacyId,raw);
   const before=f.count();const replay=await label("fixture-valid-token",legacyBody);assert.equal(replay.json.duplicate,true);assert.equal(f.count(),before);
   const doc=async(body)=>{const bytes=encoder.encode(JSON.stringify(body));return f.call(streamRequest(path+"delhivery/documents",[bytes],{headers:{"X-Webhook-Signature":createHmac("sha256",secrets.delhivery).update(bytes).digest("hex")}}).request)};
   assert.equal((await doc({shipment_id:"other-provider",document_url:"https://delhivery.com/private.pdf"})).json.document_stored,false);
   assert.equal((await doc({shipment_id:"valid-label",document_url:"http://delhivery.com/private.pdf"})).json.document_stored,false);
   for(const row of f.sql.prepare("SELECT event_id FROM webhook_events WHERE id != 'legacy-fixture' AND event_type='label_generated'").all()){assert.match(row.event_id,/^delhivery:label:sha256:[0-9a-f]{64}:/);assert.ok(!row.event_id.includes("fixture-valid-token"))}
   assert.equal(network,0);assert.equal(puts,0);
   // Authorized exact label and POD paths still reach a verified HTTPS
   // synthetic transport and store only the matching client's documents.
   globalThis.fetch=async(input,opts)=>{
     network++;const url=new URL(String(input));assert.equal(url.protocol,"https:");assert.equal(opts.redirect,"error");
     if(url.hostname.endsWith(".s3.amazonaws.com"))assert.equal(new Headers(opts.headers).get("authorization"),null);
     return new Response("%PDF-1.4 synthetic document",{headers:{"content-type":"application/pdf"}});
   };
   f.env.FILES={put(key){puts++;assert.match(key,new RegExp("^clients/"+clientId+"/shipments/valid-label/"));return {}},delete(){}};
   const goodLabel=await label("fixture-valid-token",{lrn:"lr-safe",label_size:"a4",url:"https://fixture.s3.amazonaws.com/valid.pdf"});
   assert.equal(goodLabel.status,202,JSON.stringify(goodLabel));assert.equal(goodLabel.json.saved,1);assert.equal(network,1);assert.equal(puts,1);
   const goodDoc=await doc({shipment_id:"valid-label",document_url:"https://delhivery.com/valid-pod.pdf"});
   assert.equal(goodDoc.status,202,JSON.stringify(goodDoc));assert.equal(goodDoc.json.document_stored,true);assert.equal(network,2);assert.equal(puts,2);
 }finally{globalThis.fetch=oldFetch;f.close()}
});

test("production Rivigo callback stays closed even for valid signatures: no reads, events, shipment updates or writes",async()=>{
 const f=fixture();
 try{
  f.sql.prepare("INSERT INTO shipments(id,client_id,provider,status,order_id,provider_reference) VALUES(?,?,?,?,?,?)").run("r1","tenant","rivigo","in_transit","r-order","r-ref");
  const bytes=encoder.encode(JSON.stringify({Cnote:"r1",EventName:"DELIVERED"}));
  const signature=createHmac("sha256",secrets.rivigo).update(bytes).digest("hex");
  const writes=()=>f.sql.prepare("SELECT total_changes() n").get().n;
  const before=writes();
  for(const headers of [{},{"X-Webhook-Signature":signature},{"X-Rivigo-Webhook-Token":secrets.rivigo},{"X-Webhook-Signature":"invalid"}]){
   for(const chunks of [[bytes],chunksOver(MAX)]){
    const incoming=streamRequest(path+"rivigo",chunks,{headers});
    const r=await f.call(incoming.request);
    assert.equal(r.status,409);assert.equal(r.json.error.code,"RIVIGO_WEBHOOK_CONTRACT_UNVERIFIED");
    assert.equal(incoming.pulls,0);assert.equal(f.count(),0);assert.equal(writes(),before);
    assert.equal(f.sql.prepare("SELECT status FROM shipments WHERE id='r1'").get().status,"in_transit");
   }
  }
 }finally{f.close()}
});
