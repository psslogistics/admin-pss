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

async function fixture(t,racers=0){
 let release;const barrier=new Promise(resolve=>{release=resolve});
 const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close());
 for(const file of ["schema.sql","migrations/20260917_production_contract.sql","migrations/202612280001_api_access_requests.sql"])sql.exec(await readFile(new URL(file,root),"utf8"));
 // Apply again to verify idempotent migration.
 sql.exec(await readFile(new URL("migrations/202612280001_api_access_requests.sql",root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>{const row=sql.prepare(query).get(...values)??null;if(racers && query.startsWith("SELECT response_status, response_body")){if(!--racers)release();await barrier;}return row;},all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(st){sql.exec("BEGIN");try{const x=st.map(s=>s.run());sql.exec("COMMIT");return x;}catch(e){sql.exec("ROLLBACK");throw e;}}};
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
 async function call(actor,path,body,key,method=body===undefined?"GET":"POST"){
   const jobs=[];const result=await worker.fetch(new Request("https://isolated.test/v1/"+path,{method,headers:{"Idempotency-Key":key,Authorization:actor.startsWith("ApiKey ")?actor:"Bearer "+token+"-"+actor,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil(p){jobs.push(p);},passThroughOnException(){}});
   await Promise.all(jobs);return {status:result.status,body:await result.json(),cache:result.headers.get("cache-control")};
 }

 return {sql,patch:(path,status,key)=>call("master",path,{status},key,"PATCH"),post:(path,payload,key="unique")=>call("master",path,{client_id:"c1",amount:12.34,type:"credit",...(path==="billing"?{invoice_number:"TEST/01"}:{}),...payload},key)};
}
for(const [path,table] of [["billing","billing_records"],["wallet","wallet_transactions"]]){
 test(path+" retries create exactly one pending record",async t=>{
   const {post,sql}=await fixture(t,5);
   const replies=await Promise.all(Array.from({length:5},()=>post(path,{})));
   assert.equal(sql.prepare("SELECT COUNT(*) n FROM "+table).get().n,1,JSON.stringify(replies[0]));
   for(const r of replies){assert.equal(r.status,201);assert.deepEqual(r.body,replies[0].body);}
   assert.equal((await post(path,{amount:45})).status,409);
   sql.exec("UPDATE idempotency_keys SET expires_at='2000-01-01'");
   assert.equal((await post(path,{amount:11,invoice_number:"TEST/02"})).status,201);
   assert.equal(sql.prepare("SELECT COUNT(*) n FROM "+table).get().n,2);
 });
 test(path+" rejects fractional paise and malformed requests",async t=>{
   const {post,sql}=await fixture(t);
   for(const amount of [true, [2],1.001,"1e4","0x4","",0,-1])assert.equal((await post(path,{amount})).status,400);
   assert.equal((await post(path,{},"a".repeat(129))).status,400);
   assert.equal(sql.prepare("SELECT COUNT(*) n FROM "+table).get().n,0);
   assert.equal((await post(path,{amount:"0.29"})).status,201);
 });
 test(path+" failed writes do not consume request keys",async t=>{
   const {post,sql}=await fixture(t);
   sql.exec("CREATE TRIGGER simulated_failure BEFORE INSERT ON "+table+" BEGIN SELECT RAISE(ABORT,'STOP'); END;");
   assert.ok((await post(path,{})).status>=500);
   assert.equal(sql.prepare("SELECT COUNT(*) n FROM idempotency_keys").get().n,0);
   sql.exec("DROP TRIGGER simulated_failure");
   assert.equal((await post(path,{})).status,201);
 });
}

test("manual invoice number, due date and client ownership",async t=>{
 const {post,sql}=await fixture(t);
 for(const payload of [{due_date:"2027-02-29"},{invoice_number:"!"},{invoice_number:"INV-PENDING-REFERENCE"}])assert.equal((await post("billing",payload)).status,400);
 const r=await post("billing",{invoice_number:" ab/01 ",due_date:"2027-01-31"});
 assert.equal(r.status,201);
 assert.equal(sql.prepare("SELECT invoice_number FROM billing_records").get().invoice_number,"AB/01");
 assert.equal((await post("billing",{invoice_number:"AB/01"},"other")).status,409);
 assert.equal((await post("billing",{invoice_number:"AB/01",client_id:"c2"},"other")).status,201);
});
test("manual entry cannot duplicate a shipment or pre-empt automatic settlement",async t=>{
 const {post,sql}=await fixture(t);
 sql.exec("ALTER TABLE shipments ADD COLUMN lr_number TEXT; ALTER TABLE shipments ADD COLUMN master_awb TEXT; CREATE TABLE pricing_shipment_snapshots(client_id TEXT,shipment_id TEXT); INSERT INTO shipments(id,client_id,lr_number) VALUES('s','c1','98765'),('x','c1','4567'); INSERT INTO pricing_shipment_snapshots VALUES('c1','x')");
 assert.equal((await post("billing",{shipment_id:" s "})).status,201);
 assert.equal(sql.prepare("SELECT shipment_id FROM billing_records").get().shipment_id,"s");
 assert.equal((await post("billing",{shipment_id:"s"},"two")).status,409);
 assert.equal((await post("billing",{shipment_id:"x"},"three")).status,409);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM billing_records").get().n,1);
});

for(const [path,table,status] of [["wallet","wallet_transactions","posted"],["billing","billing_records","approved"]]){
 test(path+" status and request key commit together on failure and replay",async t=>{
  const {sql,post,patch}=await fixture(t);
  const id=(await post(path,{})).body.data.id;
  const route=path+"/"+id;
  sql.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT,'STOP'); END;");
  assert.equal((await patch(route,status,"approval")).status,500);
  assert.equal(sql.prepare("SELECT status FROM "+table).get().status,"pending");
  sql.exec("DROP TRIGGER fail_receipt");
  const first=await patch(route,status,"approval");
  assert.equal(first.status,200);
  assert.deepEqual((await patch(route,status,"approval")).body,first.body);
  assert.equal((await patch(route,"void","approval")).status,409);
  assert.equal(sql.prepare("SELECT status FROM "+table).get().status,status);
  if(path==="wallet")assert.equal(sql.prepare("SELECT balance_after FROM wallet_transactions").get().balance_after,12.34);
  else assert.equal((await patch(route,"paid","manual-paid")).status,409);
 });
}

test("manual shipment without provider ID stays explicitly pending, never takes a supplied final invoice number",async t=>{
 const {post,sql}=await fixture(t);
 sql.exec("ALTER TABLE shipments ADD COLUMN lr_number TEXT; ALTER TABLE shipments ADD COLUMN master_awb TEXT; CREATE TABLE pricing_shipment_snapshots(client_id TEXT,shipment_id TEXT); INSERT INTO shipments(id,client_id) VALUES('s','c1'),('t','c1')");
 assert.equal((await post("billing",{shipment_id:"s",invoice_number:"FINAL-01"})).status,201);
 assert.equal((await post("billing",{shipment_id:"t",invoice_number:"FINAL-02"},"second")).status,201);
 assert.deepEqual(sql.prepare("SELECT invoice_number,status FROM billing_records ORDER BY shipment_id").all().map(x=>[x.invoice_number,x.status]),[["INV-PENDING-REFERENCE","pending"],["INV-PENDING-REFERENCE","pending"]]);
});
