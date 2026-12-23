import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
const root=new URL("../",import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL("src/index.ts",root))],bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
function fixtureDB(){
 const sql=new DatabaseSync(":memory:");
 return {sql,prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
}
test("actual KYC status and booking routes preserve employee permissions, tenant scope and existing credential methods",async()=>{
 const db=fixtureDB();
 db.sql.exec(await readFile(new URL("schema.sql",root),"utf8"));
 db.sql.exec(await readFile(new URL("migrations/20260917_production_contract.sql",root),"utf8"));
 const key="synthetic-api-key";
 db.sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('api','client-a','fixture','fixture',?,'test','active','fixture')").run(createHash("sha256").update(key).digest("hex"));
 db.sql.prepare("INSERT INTO api_key_scopes(api_key_id,scope) VALUES('api','shipments.create')").run();
 const role=(permissions=[],others={})=>({roles:[{role_code:"employee",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:permissions.map(permission_key=>({permission_key})),...others});
 const contexts={
  viewer:role(["admin.clients.kyc.view"]), booker:role(["admin.booking.create"]),
  revoked:role(["admin.clients.kyc.view"],{permission_overrides:[{permission_key:"admin.clients.kyc.view",mode:"revoke"}]}),
  employee:role(), stranger:role(["admin.clients.kyc.view"],{active_client_ids:["client-b"]}),
  client:{roles:[{role_code:"client_user",scope:"client"}],active_client_ids:["client-a"],audience:"client",permissions:[{permission_key:"shipments.create"}]},
  master:{roles:[{role_code:"super_admin",scope:"system"}],active_client_ids:[],audience:"system",permissions:[]},
 };
 const service="synthetic-service-key", publishable="synthetic-publishable-key";
 const env={DB:db,SUPABASE_URL:"http://isolated.test",SUPABASE_PUBLISHABLE_KEY:publishable,SUPABASE_SERVICE_ROLE_KEY:service,ENABLE_PROVIDER_CALLS:"false",ENVIRONMENT:"production"};
 const profile={status:"approved",gst_number:"MOCKGST",pan_number:"MOCKPAN",aadhaar_number:"000000000000",kyc_version:1};
 let result=profile,upstream=200,lookups=[];
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
  const u=String(url),headers=new Headers(init?.headers),token=headers.get("authorization")?.replace(/^Bearer /i,"");
  if(u.includes("/rest/v1/rpc/get_auth_context")){
   const context=contexts[token];return Response.json(context?{...context,user_id:"actor-"+token,profile_status:"active",employment_status:"active"}:{});
  }
  if(u.includes("/rest/v1/client_kyc_profiles?")){
   const clientId=new URL(u).searchParams.get("client_id");
   lookups.push({token,apikey:headers.get("apikey"),clientId});
   // Simulate tightened RLS: direct staff JWT cannot retrieve raw KYC.
   if(contexts[token]?.audience==="employee")return Response.json([]);
   if(upstream!==200)return new Response("synthetic upstream failure",{status:upstream});
   return Response.json(result===null?[]:[result]);
  }
  if(u.includes("/rest/v1/client_accounts?"))return Response.json([{id:"client-a",status:"active"}]);
  throw Error("Unexpected external request in isolated KYC privacy fixture");
 };
 const request=async(actor,route="kyc-status?client_id=client-a",payload)=>{
  const res=await worker.fetch(new Request("http://isolated.test/v1/"+route,{
   method:payload?"POST":"GET",headers:{Authorization:actor==="api"?"ApiKey "+key:"Bearer "+actor,"Content-Type":"application/json"},...(payload?{body:JSON.stringify(payload)}:{})
  }),env,{waitUntil(){},passThroughOnException(){}});
  return {status:res.status,body:await res.json()};
 };
 const address={name:"Test",line:"Test road",city:"Delhi",state:"Delhi",phone:"0000000000",pincode:"110001"};
 const shipment={client_id:"client-a",order_id:"TEST-CREDIT-BOOK",invoice_reference:"TEST-INV",description:"test",origin:"Delhi",destination:"Delhi",origin_address:address,destination_address:address,total_weight_kg:20,pieces:1,declared_value:100};
 try{
  const authorized=await request("viewer");
  assert.equal(authorized.status,200,JSON.stringify(authorized));
  assert.deepEqual(authorized.body.data,{status:"approved",approved:true,missing_fields:[]});
  assert.deepEqual(lookups.at(-1),{token:service,apikey:service,clientId:"eq.client-a"});
  for(const actor of ["employee","revoked","stranger","booker","api"]){
   const before=lookups.length;
   assert.equal((await request(actor)).status,403,actor);assert.equal(lookups.length,before,actor);
  }
  const before=lookups.length;
  assert.equal((await request("viewer","kyc-status?client_id=client-b")).status,403);
  assert.equal((await request("client","kyc-status?client_id=client-b")).status,403);
  assert.equal(lookups.length,before);
  for(const actor of ["client","master"]){
   assert.equal((await request(actor)).status,200,actor);
   assert.deepEqual(lookups.at(-1),{token:actor,apikey:publishable,clientId:"eq.client-a"});
  }
  // Staff booking without KYC-view permission can still use approved client
  // identity server-side. Missing idempotency intentionally stops before a
  // draft, invoice, wallet change or provider call.
  for(const actor of ["booker","api","client","master"]){
   const out=await request(actor,"shipments",shipment);
   assert.equal(out.body.error?.code,"IDEMPOTENCY_KEY_REQUIRED",JSON.stringify(out));
   const expected=actor==="booker"||actor==="api"?service:actor;
   assert.deepEqual(lookups.at(-1),{token:expected,apikey:expected===service?service:publishable,clientId:"eq.client-a"});
  }
  assert.equal(db.sql.prepare("SELECT COUNT(*) as n FROM shipments").get().n,0);
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  let out=await request("viewer");assert.equal(out.status,503);assert.equal(out.body.error.code,"KYC_LOOKUP_UNAVAILABLE");
  out=await request("booker","shipments",shipment);assert.equal(out.status,503);assert.equal(out.body.error.code,"KYC_LOOKUP_UNAVAILABLE");
  assert.equal((await request("client")).status,200);
  env.SUPABASE_SERVICE_ROLE_KEY=service;
  upstream=502;out=await request("viewer");assert.equal(out.status,503);assert.equal(out.body.error.code,"KYC_LOOKUP_UNAVAILABLE");
  upstream=200;result=null;out=await request("viewer");assert.equal(out.status,200);assert.equal(out.body.data.approved,false);
  result={...profile,aadhaar_number:123};out=await request("viewer");assert.equal(out.status,503);
  assert.ok(!JSON.stringify(authorized.body).includes("MOCK"));
  assert.equal(db.sql.prepare("SELECT COUNT(*) as n FROM shipments").get().n,0);
 }finally{globalThis.fetch=originalFetch;db.sql.close();}
});
