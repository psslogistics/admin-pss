import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const root=new URL("../",import.meta.url);
const source=new URL("src/index.ts",root);
const bundled=await build({entryPoints:[fileURLToPath(source)],bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));

async function fixture(t){
 const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
 for(const file of ["schema.sql","migrations/20260917_production_contract.sql","migrations/202612280001_api_access_requests.sql"])sql.exec(await readFile(new URL(file,root),"utf8"));
 // Apply again to verify idempotent migration.
 sql.exec(await readFile(new URL("migrations/202612280001_api_access_requests.sql",root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(st){sql.exec("BEGIN");try{const x=st.map(s=>s.run());sql.exec("COMMIT");return x;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 const token=crypto.randomUUID();
 const users={client:{audience:"client",roles:[{scope:"client",role_code:"client_user"}],ids:["c1"]},member:{audience:"client",roles:[{scope:"client",role_code:"client_user"}],ids:["c1"]},foreign:{audience:"client",roles:[{scope:"client",role_code:"client_user"}],ids:["c2"]},multi:{audience:"client",roles:[{scope:"client",role_code:"client_user"}],ids:["c1","c2"]},staff:{audience:"employee",roles:[{scope:"employee",role_code:"operations"}],ids:["c1"]},master:{audience:"system",roles:[{scope:"system",role_code:"super_admin"}],ids:[]}};
 let kyc="approved", inactive=false;
 const oldFetch=globalThis.fetch;t.after(()=>globalThis.fetch=oldFetch);
 globalThis.fetch=async(input,init)=>{const u=new URL(String(input));assert.equal(u.origin,"https://isolated.supabase.invalid");
   const auth=new Headers(init?.headers).get("Authorization")?.replace("Bearer ","")??"";
   const name=auth.replace(token+"-","");const ctx=users[name];
   if(u.pathname.endsWith("get_auth_context"))return Response.json(ctx?{user_id:token+"-"+name,profile_status:"active",...ctx,active_client_ids:ctx.ids}:null);
   if(u.pathname.endsWith("client_accounts"))return Response.json(inactive?[]:[{id:u.searchParams.get("id").slice(3),status:"active"}]);
   if(u.pathname.endsWith("client_kyc_profiles"))return Response.json([{status:kyc}]);
   throw Error("Unexpected external request");
 };
 const env={DB:db,SUPABASE_URL:"https://isolated.supabase.invalid",SUPABASE_PUBLISHABLE_KEY:"fixture",API_KEY_PEPPER:"fixture-pepper",ENVIRONMENT:"staging"};
 async function call(actor,path,body,method=body===undefined?"GET":"POST"){
   const jobs=[];const result=await worker.fetch(new Request("https://isolated.test/v1/"+path,{method,headers:{Authorization:actor.startsWith("ApiKey ")?actor:"Bearer "+token+"-"+actor,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil(p){jobs.push(p);},passThroughOnException(){}});
   await Promise.all(jobs);return {status:result.status,body:await result.json(),cache:result.headers.get("cache-control")};
 }
 const req=(client_id="c1",scopes=["shipments.read","tracking.read","quotes.create"])=>({request_id:crypto.randomUUID(),client_id,name:"Synthetic integration",purpose:"Synthetic pilot",scopes});
 const count=table=>sql.prepare("SELECT COUNT(*) n FROM "+table).get().n;
 return {sql,call,req,count,users,kyc:v=>kyc=v,inactive:v=>inactive=v};
}

test("client request, explicit Super Admin review, and one-time atomic claim",async t=>{
 const f=await fixture(t);const r=f.req();const create=await f.call("client","api-access-requests",r);
 assert.equal(create.status,201,JSON.stringify(create));assert.equal(create.body.data.status,"pending");assert.equal(f.count("api_keys"),0);
 assert.equal((await f.call("client","api-access-requests",r)).status,201);assert.equal(f.count("api_access_requests"),1);
 assert.equal((await f.call("client","api-access-requests",f.req())).status,409);
 assert.equal((await f.call("client","api-access-requests/claim",{request_id:r.request_id})).status,409);
 assert.equal((await f.call("client","api-access-requests/review",{request_id:r.request_id,decision:"approve"})).status,403);
 assert.equal((await f.call("staff","api-access-requests")).status,403);
 assert.equal((await f.call("foreign","api-access-requests")).body.data.length,0);
 assert.equal((await f.call("member","api-access-requests")).body.data.length,0);
 assert.equal((await f.call("master","api-access-requests?status=pending")).body.data.length,1);
 f.kyc("pending");assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"approve"})).status,409);
 f.kyc("approved");assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"approve"})).status,200);
 assert.equal(f.count("api_keys"),0);assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"approve"})).status,409);
 assert.equal((await f.call("foreign","api-access-requests/claim",{request_id:r.request_id})).status,404);
 assert.equal((await f.call("member","api-access-requests/claim",{request_id:r.request_id})).status,404);
 assert.equal((await f.call("master","api-access-requests/claim",{request_id:r.request_id})).status,403);
 f.inactive(true);assert.equal((await f.call("client","api-access-requests/claim",{request_id:r.request_id})).status,409);f.inactive(false);
 const results=await Promise.all(Array.from({length:5},()=>f.call("client","api-access-requests/claim",{request_id:r.request_id})));
 assert.deepEqual(results.map(x=>x.status).sort(),[201,409,409,409,409]);const winner=results.find(x=>x.status===201);
 assert.ok(winner.body.data.secret.startsWith("pss_live_"));assert.equal(winner.cache,"no-store");
 assert.equal(f.count("api_keys"),1);assert.equal(f.count("api_key_scopes"),3);assert.equal(f.count("api_key_events"),1);
 const key=f.sql.prepare("SELECT * FROM api_keys").get();assert.equal(key.key_hash,createHash("sha256").update(winner.body.data.secret+"fixture-pepper").digest("hex"));
 assert.ok(!JSON.stringify(f.sql.prepare("SELECT * FROM api_access_requests").all()).includes(winner.body.data.secret));
 assert.equal((await f.call("client","api-access-requests")).body.data[0].status,"claimed");
 assert.ok(!JSON.stringify(await f.call("master","api-access-requests")).includes(winner.body.data.secret));
 assert.equal((await f.call("ApiKey "+winner.body.data.secret,"api-access-requests")).status,403);
});
test("reject bad scope or foreign client, reject/cancel, expire and re-request",async t=>{
 const f=await fixture(t);
 assert.equal((await f.call("client","api-access-requests",f.req("c2"))).status,403);
 assert.equal((await f.call("client","api-access-requests",f.req("c1",["wallet.manage"]))).status,400);
 assert.equal((await f.call("client","api-access-requests",f.req("c1",["shipments.read",42]))).status,400);
 const r=f.req();assert.equal((await f.call("client","api-access-requests",r)).status,201);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"reject"})).status,400);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"reject",note:"Fixture declined"})).status,200);
 assert.equal((await f.call("client","api-access-requests/claim",{request_id:r.request_id})).status,409);
 const r2=f.req();assert.equal((await f.call("client","api-access-requests",r2)).status,201);
 assert.equal((await f.call("client","api-access-requests/cancel",{request_id:r2.request_id})).status,200);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r2.request_id,decision:"approve"})).status,409);
 const r3=f.req();assert.equal((await f.call("client","api-access-requests",r3)).status,201);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r3.request_id,decision:"approve"})).status,200);
 f.sql.prepare("UPDATE api_access_requests SET claim_by='2000-01-01T00:00:00Z' WHERE id=?").run(r3.request_id);
 assert.equal((await f.call("client","api-access-requests/claim",{request_id:r3.request_id})).status,409);
 assert.equal((await f.call("client","api-access-requests?status=expired")).body.data[0].status,"expired");
 assert.equal((await f.call("client","api-access-requests",f.req())).status,201);
 assert.equal(f.count("api_keys"),0);
});

test("withdrawal and audit events are atomic, claimed key state follows revocation",async t=>{
 const f=await fixture(t);const r=f.req();
 assert.equal((await f.call("client","api-access-requests",r)).status,201);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"approve"})).status,200);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r.request_id,decision:"reject",note:"Withdrawn before claim"})).status,200);
 assert.equal((await f.call("client","api-access-requests/claim",{request_id:r.request_id})).status,409);
 assert.deepEqual(f.sql.prepare("SELECT event_type FROM api_access_request_events WHERE request_id=? ORDER BY rowid").all(r.request_id).map(x=>x.event_type),["requested","approved","rejected"]);
 const r2=f.req();assert.equal((await f.call("client","api-access-requests",r2)).status,201);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r2.request_id,decision:"approve"})).status,200);
 const winner=await f.call("client","api-access-requests/claim",{request_id:r2.request_id});assert.equal(winner.status,201);
 assert.equal((await f.call("master","api-access-requests/review",{request_id:r2.request_id,decision:"reject",note:"Too late"})).status,409);
 f.sql.prepare("UPDATE api_keys SET status='revoked' WHERE id=?").run(winner.body.data.id);
 const row=(await f.call("client","api-access-requests")).body.data.find(x=>x.id===r2.request_id);
 assert.equal(row.key_status,"revoked");assert.equal(row.key_prefix,winner.body.data.key_prefix);
 assert.deepEqual(f.sql.prepare("SELECT event_type FROM api_access_request_events WHERE request_id=? ORDER BY rowid").all(r2.request_id).map(x=>x.event_type),["requested","approved","claimed"]);
 assert.equal(f.count("api_keys"),1);
});

test("real local D1 binding serializes concurrent claims and audit triggers",async t=>{
 const {Miniflare}=await import("miniflare");
 const mf=new Miniflare({telemetry:{enabled:false},workers:[{config:{name:"synthetic-api-access-local",compatibilityDate:"2026-09-17",env:{DB:{type:"d1",id:"synthetic-api-access-local",dev:{remote:false}}},manifest:{mainModule:"index.js",modules:{"index.js":{type:"esm",contents:"export default {fetch(){return new Response(1)}}"}},modulesRoot:"/"}}}]});
 t.after(()=>mf.dispose());
 const db=await mf.getD1Database("DB");
 // Keep trigger bodies intact while preparing the migration on actual D1.
 const migration=(text)=>{
   const statements=[];let current="",trigger=false;
   for(const line of text.split(/\r?\n/)){
     const trimmed=line.trim();if(!trimmed||trimmed.startsWith("--"))continue;
     if(!current&&/^CREATE TRIGGER/i.test(trimmed))trigger=true;
     current+=line+"\n";
     if(trigger?trimmed==="END;":trimmed.endsWith(";")){statements.push(current.trim());current="";trigger=false;}
   }
   if(current.trim())statements.push(current.trim());return statements;
 };
 for(const file of ["schema.sql","migrations/20260917_production_contract.sql","migrations/202612280001_api_access_requests.sql"]){
   for(const statement of migration(await readFile(new URL(file,root),"utf8")))await db.prepare(statement).run();
 }
 const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);
 const token=crypto.randomUUID(),client="local-client",member=token+"-client",master=token+"-master";
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));assert.equal(url.origin,"https://isolated.supabase.invalid");
   const bearer=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /,"");
   if(url.pathname.endsWith("get_auth_context"))return Response.json(bearer===member?{user_id:member,audience:"client",roles:[{scope:"client",role_code:"client_user"}],active_client_ids:[client],profile_status:"active"}:bearer===master?{user_id:master,audience:"system",roles:[{scope:"system",role_code:"super_admin"}],active_client_ids:[],profile_status:"active"}:null);
   if(url.pathname.endsWith("client_accounts"))return Response.json([{id:client,status:"active"}]);
   if(url.pathname.endsWith("client_kyc_profiles"))return Response.json([{status:"approved"}]);
   throw Error("Unexpected external request");
 };
 const env={DB:db,SUPABASE_URL:"https://isolated.supabase.invalid",SUPABASE_PUBLISHABLE_KEY:"fixture",API_KEY_PEPPER:"fixture-pepper",ENVIRONMENT:"staging"};
 const call=async(actor,path,body)=>{const response=await worker.fetch(new Request("https://isolated.test/v1/"+path,{method:"POST",headers:{Authorization:"Bearer "+actor,"Content-Type":"application/json"},body:JSON.stringify(body)}),env,{waitUntil(){},passThroughOnException(){}});return{status:response.status,body:await response.json()};};
 const request_id=crypto.randomUUID();
 const req=await call(member,"api-access-requests",{request_id,client_id:client,name:"D1 fixture",purpose:"Local integration",scopes:["shipments.read","tracking.read"]});
 assert.equal(req.status,201,JSON.stringify(req));
 assert.equal((await call(master,"api-access-requests/review",{request_id,decision:"approve"})).status,200);
 const claims=await Promise.all(Array.from({length:8},()=>call(member,"api-access-requests/claim",{request_id})));
 assert.deepEqual(claims.map(c=>c.status).sort(),[201,409,409,409,409,409,409,409]);
 const count=await db.prepare("SELECT COUNT(*) AS n FROM api_keys").first();assert.equal(count.n,1);
 const events=await db.prepare("SELECT event_type FROM api_access_request_events WHERE request_id=? ORDER BY rowid").bind(request_id).all();assert.deepEqual(events.results.map(x=>x.event_type),["requested","approved","claimed"]);
});
