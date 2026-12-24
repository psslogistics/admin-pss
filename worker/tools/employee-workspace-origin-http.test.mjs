import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

const root=new URL("../",import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL("src/index.ts",root))],bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
test("actual Worker CORS + fresh employee identity pin preserves shared and API-key traffic",async()=>{
 const sql=new DatabaseSync(":memory:");
 sql.exec(await readFile(new URL("schema.sql",root),"utf8"));
 sql.exec(await readFile(new URL("migrations/20260917_production_contract.sql",root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 const key="synthetic-workspace-api-key";
 sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('api','client-a','fixture','fixture',?,'test','active','fixture')").run(createHash("sha256").update(key).digest("hex"));
 sql.prepare("INSERT INTO api_key_scopes(api_key_id,scope) VALUES('api','shipments.read')").run();
 const staff=slug=>({user_id:"actor-"+slug,profile_status:"active",employment_status:"active",roles:[{role_code:"operations",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:[{permission_key:"admin.shipments.view"}]});
 const contexts={rajesh:staff("rajesh"),meenu:staff("meenu"),client:{...staff("client"),audience:"client",roles:[{role_code:"client_user",scope:"client"}]},master:{...staff("master"),audience:"employee",roles:[{role_code:"super_admin",scope:"system"}]}};
 const employees={rajesh:{user_id:"actor-rajesh",workspace_slug:"rajesh",employment_status:"active"},meenu:{user_id:"actor-meenu",workspace_slug:"meenu",employment_status:"active"}};
 let lookups=0, failLookup=false;
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
   const u=String(url),token=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i,"");
   if(u.includes("/rest/v1/rpc/get_auth_context"))return Response.json(contexts[token]??{});
   if(u.includes("/rest/v1/employee_profiles?")){
     lookups++;
     assert.equal(new URL(u).searchParams.get("user_id"),"eq.actor-"+token);
     if(failLookup)throw Error("synthetic outage");
     return Response.json(employees[token]?[employees[token]]:[]);
   }
   throw Error("Unexpected external fetch");
 };
 const env={DB:db,SUPABASE_URL:"http://isolated.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-local-key",ENABLE_PROVIDER_CALLS:"false",ENVIRONMENT:"production",ALLOWED_ORIGINS:"https://admin-pss.vercel.app,https://client.psslogistics.in"};
 const req=async(actor,origin,method="GET")=>{
   const headers={};
   if(actor)headers.Authorization=actor==="api"?"ApiKey "+key:"Bearer "+actor;
   if(origin!==null)headers.Origin=origin;
   const response=await worker.fetch(new Request("http://isolated.test/v1/me",{method,headers}),env,{waitUntil(p){p?.catch?.(()=>undefined);},passThroughOnException(){}});
   return {status:response.status,cors:response.headers.get("access-control-allow-origin"),credentials:response.headers.get("access-control-allow-credentials"),body:response.status===204?null:await response.json()};
 };
 try{
   const own="https://rajesh.admin.psslogistics.in", other="https://meenu.admin.psslogistics.in";
   let result=await req(null,own,"OPTIONS");assert.equal(result.status,204);assert.equal(result.cors,own);assert.equal(result.credentials,null);
   result=await req("rajesh",own);assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.body.user_id,"actor-rajesh");assert.deepEqual(result.body.client_ids,["client-a"]);assert.equal(result.cors,own);
   assert.equal((await req("rajesh",other)).status,403);
   assert.equal((await req("meenu",own)).status,403);
   assert.equal((await req("meenu",other)).status,200);
   for(const actor of ["client","master","api"])assert.equal((await req(actor,own)).status,403,actor);
   assert.equal((await req(null,own)).status,401);
   let before=lookups;
   for(const origin of ["http://rajesh.admin.psslogistics.in","https://admin.admin.psslogistics.in","https://rajesh.admin.psslogistics.in.evil.net","https://a.b.admin.psslogistics.in","https://rajesh.admin.psslogistics.in:443","https://rajesh.admin.psslogistics.in/","null"]){const r=await req("rajesh",origin,"OPTIONS");assert.equal(r.status,403,origin);assert.equal(r.cors,null);}
   assert.equal(lookups,before);
   // Fresh directory check catches reassignment and deactivation even with cached bearer auth.
   employees.rajesh.workspace_slug="new-rajesh";
   assert.equal((await req("rajesh",own)).status,403);
   employees.rajesh.workspace_slug="rajesh";
   contexts.rajesh.profile_status="disabled";
   assert.equal((await req("rajesh",own)).status,403);
   contexts.rajesh.profile_status="active";
   employees.rajesh.employment_status="disabled";
   assert.equal((await req("rajesh",own)).status,403);
   employees.rajesh.employment_status="active";
   failLookup=true;
   assert.equal((await req("rajesh",own)).status,503);
   failLookup=false;
   assert.equal((await req("rajesh",own)).status,200);
   before=lookups;
   assert.equal((await req("rajesh","https://admin-pss.vercel.app")).status,200);
   assert.equal((await req("client","https://client.psslogistics.in")).status,200);
   assert.equal((await req("api",null)).status,200);
   assert.equal(lookups,before);
 }finally{globalThis.fetch=originalFetch;sql.close();}
});
