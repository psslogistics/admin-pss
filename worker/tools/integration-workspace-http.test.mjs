import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
const root=new URL("../",import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL("src/index.ts",root))],bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
test("Integration history HTTP authorization, pagination, metadata-only and legacy compatibility",async()=>{
 const sql=new DatabaseSync(":memory:");
 sql.exec(await readFile(new URL("schema.sql",root),"utf8"));
 sql.exec(await readFile(new URL("migrations/20260917_production_contract.sql",root),"utf8"));
 sql.exec(await readFile(new URL("migrations/202612240001_integration_workspace_pagination.sql",root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 const key="synthetic-goodx-test-key";const hash=createHash("sha256").update(key).digest("hex");
 sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('api','client-a','fixture','fixture',?,'live','active','fixture')").run(hash);
 for(const scope of ["shipments.create","shipments.read","tracking.read","quotes.create","api_keys.read","webhooks.read","integrations.read"])sql.prepare("INSERT INTO api_key_scopes(api_key_id,scope) VALUES('api',?)").run(scope);
 for(let i=0;i<52;i++)sql.prepare("INSERT INTO webhook_events(id,provider,event_id,event_type,payload,signature_valid,status) VALUES(?, 'delhivery', ?, 'scan','SECRET_PAYLOAD',1,'processed')").run("w"+String(i).padStart(3,"0"),"event"+i);
 for(let i=0;i<52;i++)sql.prepare("INSERT INTO integration_requests(id,provider,client_id,operation,status,attempt_count,error_message) VALUES(?,'delhivery',?,'tracking','failed',1,'SECRET_RAW_ERROR')").run("r"+String(i).padStart(3,"0"),i%2?"client-a":"client-b");
 const staff={roles:[{role_code:"employee",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:["api_keys.read","webhooks.read","integrations.read"].map(permission_key=>({permission_key}))};
 const client={roles:[{role_code:"client_user",scope:"client"}],active_client_ids:["client-a"],audience:"client",permissions:[{permission_key:"shipments.read"}]};
 const master={roles:[{role_code:"super_admin",scope:"system"}],active_client_ids:[],audience:"system",permissions:[]};
 const contexts={staff,client,master};
 const originalFetch=globalThis.fetch;globalThis.fetch=async(url,init)=>{const u=String(url);const token=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i,"");if(u.includes("/rest/v1/rpc/get_auth_context"))return Response.json(contexts[token]?{...contexts[token],user_id:"actor-"+token,profile_status:"active",employment_status:"active"}:{});throw new Error("Unexpected external fetch");};
 const env={DB:db,SUPABASE_URL:"http://isolated.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",SUPABASE_SERVICE_ROLE_KEY:"synthetic-service",ENABLE_PROVIDER_CALLS:"false",ENVIRONMENT:"production"};
 const req=async(actor,path)=>{const response=await worker.fetch(new Request("http://isolated.test/v1/"+path,{headers:{Authorization:actor==="api"?"ApiKey "+key:"Bearer "+actor}}),env,{waitUntil(){},passThroughOnException(){}});return {status:response.status,body:await response.json()};};
 try{
  for(const actor of ["staff","client","api"])for(const kind of ["keys","webhooks","requests"])assert.equal((await req(actor,"integration-workspace?kind="+kind)).status,403,actor+" "+kind);
  const k=await req("master","integration-workspace?kind=keys");assert.equal(k.status,200,JSON.stringify(k));assert.equal(k.body.data.length,1);assert.ok(!JSON.stringify(k).includes(hash));
  const first=await req("master","integration-workspace?kind=webhooks");assert.equal(first.status,200);assert.equal(first.body.data.length,50);assert.ok(!JSON.stringify(first).includes("SECRET_PAYLOAD"));
  const next=await req("master","integration-workspace?kind=webhooks&cursor="+encodeURIComponent(first.body.pagination.next_cursor));assert.equal(next.status,200);assert.equal(next.body.data.length,2);assert.equal(new Set([...first.body.data,...next.body.data].map(x=>x.id)).size,52);
  const filtered=await req("master","integration-workspace?kind=requests&client_id=client-a&status=failed");assert.equal(filtered.status,200);assert.equal(filtered.body.data.length,26);assert.ok(filtered.body.data.every(x=>x.client_id==="client-a"));assert.ok(!JSON.stringify(filtered).includes("SECRET_RAW_ERROR"));
  assert.equal((await req("master","integration-workspace?kind=unknown")).status,400);
  assert.equal((await req("master","webhook-events")).body.data.length,52);
  assert.equal((await req("master","integration-requests")).body.data.length,52);
 } finally{globalThis.fetch=originalFetch;sql.close();}
});
