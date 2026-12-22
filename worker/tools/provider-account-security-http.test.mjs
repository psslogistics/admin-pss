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
class D1 {
  constructor(){this.sql=new DatabaseSync(":memory:");}
  prepare(query){
    const db=this.sql;
    const bind=(...values)=>({
      bind,
      first:async()=>db.prepare(query).get(...values)??null,
      all:async()=>({results:db.prepare(query).all(...values)}),
      run:()=>({success:true,meta:{changes:Number(db.prepare(query).run(...values).changes)}}),
    });
    return bind();
  }
  async batch(statements){if(this.beforeBatch){const hook=this.beforeBatch;this.beforeBatch=null;hook();}this.sql.exec("BEGIN");try{const result=statements.map(s=>s.run());this.sql.exec("COMMIT");return result;}catch(e){this.sql.exec("ROLLBACK");throw e;}}
}
test("provider account HTTP authorization, readiness, credential binding, and atomic request replay",async()=>{
  const db=new D1();
  db.sql.exec(await readFile(new URL("schema.sql",root),"utf8"));
  db.sql.exec(await readFile(new URL("migrations/20260917_production_contract.sql",root),"utf8"));
  db.sql.exec((await readFile(new URL("migrations/20260919_provider_accounts.sql",root),"utf8")).replace("CHECK (provider IN ('delhivery', 'ekart'))",""));
  const policySchema=(await readFile(new URL("migrations/20260925_provider_account_client_policies.sql",root),"utf8")).split("ALTER TABLE shipments")[0];
  db.sql.exec(policySchema);
  db.sql.exec(await readFile(new URL("migrations/20261105_provider_account_readiness.sql",root),"utf8"));
  const seed=db.sql.prepare("INSERT INTO provider_accounts(id,provider,account_name,account_type,credential_secret_name,client_id,status,activation_status,available_for_clients,booking_enabled,tracking_enabled,quotes_enabled,created_by_user_id) VALUES (?,'delhivery',?,'production',?,?,'active',?, ?, ?, 0, 0,'fixture')");
  seed.run("own","Own account","DELHIVERY_TOKEN_OWN","client-a","ready",1,1);
  seed.run("foreign","Foreign account","DELHIVERY_TOKEN_FOREIGN","client-b","ready",1,1);
  seed.run("global","Global account","DELHIVERY_TOKEN_GLOBAL",null,"ready",1,1);
  seed.run("missing","Missing secret","DELHIVERY_TOKEN_MISSING","client-a","ready",1,0);
  seed.run("pending","Pending account","DELHIVERY_TOKEN_OWN","client-a","pending_verification",0,0);
  db.sql.prepare("INSERT INTO provider_account_client_policies(provider_account_id,client_id,enabled) VALUES('foreign','client-b',1)").run();
  const key="synthetic-api-key";
  db.sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('api','client-a','fixture','fixture',?,'test','active','fixture')").run(createHash("sha256").update(key).digest("hex"));
  db.sql.prepare("INSERT INTO api_key_scopes(api_key_id,scope) VALUES('api','provider_accounts.manage')").run();
  const contexts={
    master:{roles:[{role_code:"super_admin",scope:"system"}],active_client_ids:[],audience:"system",permissions:[]},
    admin:{roles:[{role_code:"admin",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:[{permission_key:"admin.integrations.manage"},{permission_key:"admin.couriers.view"}]},
    foreignAdmin:{roles:[{role_code:"admin",scope:"employee"}],active_client_ids:["client-b"],audience:"employee",permissions:[{permission_key:"admin.integrations.manage"}]},
    employee:{roles:[{role_code:"employee",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:[]},
    revoked:{roles:[{role_code:"admin",scope:"employee"}],active_client_ids:["client-a"],audience:"employee",permissions:[{permission_key:"admin.integrations.manage"}],permission_overrides:[{permission_key:"admin.integrations.manage",mode:"revoke"}]},
    client:{roles:[{role_code:"client_user",scope:"client"}],active_client_ids:["client-a"],audience:"client",permissions:[]},
  };
  const originalFetch=globalThis.fetch;
  let providerCalls=0;
  globalThis.fetch=async(url,init)=>{
    const u=String(url), token=new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i,"");
    if(u.includes("/rest/v1/rpc/get_auth_context")){
      const context=contexts[token];return Response.json(context?{...context,user_id:"actor-"+token,profile_status:"active",employment_status:"active"}:{});
    }
    if(u.includes("/rest/v1/client_accounts?")) return Response.json([{id:"client-a",status:"active"}]);
    providerCalls++;throw Error("Unexpected network call in isolated provider-account fixture");
  };
  const env={DB:db,SUPABASE_URL:"http://isolated.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",ENABLE_PROVIDER_CALLS:"false",ENVIRONMENT:"staging",DELHIVERY_TOKEN_OWN:"synthetic-only",DELHIVERY_TOKEN_FOREIGN:"synthetic-only",DELHIVERY_TOKEN_GLOBAL:"synthetic-only"};
  let next=0;
  const req=async(path,actor="admin",method="GET",payload,requestKey="key-"+(++next))=>{
    const response=await worker.fetch(new Request("http://isolated.test/v1/"+path,{
      method,headers:{Authorization:actor==="api"?"ApiKey "+key:"Bearer "+actor,"Content-Type":"application/json","Idempotency-Key":requestKey},...(payload===undefined?{}:{body:JSON.stringify(payload)})
    }),env,{waitUntil(){},passThroughOnException(){}});
    return {status:response.status,body:await response.json()};
  };
  const patch=(name,payload,actor="admin",key)=>req("provider-accounts/"+name,actor,"PATCH",payload,key);
  const policy=(name,payload,actor="admin",key)=>req("provider-account-policies/"+name,actor,"PUT",payload,key);
  const create=(payload,actor="master",key)=>req("provider-accounts",actor,"POST",payload,key);
  const state=(id)=>db.sql.prepare("SELECT * FROM provider_accounts WHERE id=?").get(id);
  try {
    for(const name of ["foreign","global","does-not-exist"]) assert.equal((await patch(name,{status:"disabled"})).status,404,name);
    for(const actor of ["employee","client","api","revoked"]) assert.equal((await patch("own",{status:"disabled"},actor)).status,403,actor);
    assert.equal(state("foreign").status,"active");assert.equal(state("global").status,"active");
    const ownHealth=await req("provider-account-health");assert.equal(ownHealth.status,200,JSON.stringify(ownHealth));assert.ok(ownHealth.body.data.every(row=>["own","missing","pending"].includes(row.id)));assert.equal(ownHealth.body.data.length,3);
    assert.equal((await req("provider-account-health","master")).body.data.length,5);
    assert.equal((await req("provider-accounts")).body.data.length,3);
    assert.equal((await patch("own",{credential_secret_name:"DELHIVERY_TOKEN_FOREIGN"})).status,400);
    assert.equal((await patch("missing",{booking_enabled:true})).status,409);
    assert.equal((await patch("pending",{activation_status:"ready",booking_enabled:true})).status,400);
    assert.equal((await patch("pending",{available_for_clients:true,booking_enabled:true})).status,200);
    const activate=await patch("pending",{activation_status:"ready"});assert.equal(activate.status,200,JSON.stringify(activate));assert.equal(state("pending").activation_status,"ready");
    const first=await patch("own",{tracking_enabled:true},"admin","replay");
    assert.equal(first.status,200,JSON.stringify(first));assert.equal((await patch("own",{tracking_enabled:true},"admin","replay")).body.request_id,first.body.request_id);
    assert.equal((await patch("own",{tracking_enabled:false},"admin","replay")).status,409);
    const races=await Promise.all([patch("own",{quotes_enabled:true},"admin","race"),patch("own",{quotes_enabled:true},"admin","race")]);
    assert.deepEqual(races.map(r=>r.status),[200,200],JSON.stringify(races));assert.equal(races[0].body.request_id,races[1].body.request_id);
    // Between the route's snapshot and transaction, another operator disables
    // availability; stale enabling must not silently overwrite or validate on
    // the old state, and the losing key must not claim a successful response.
    db.beforeBatch=()=>db.sql.prepare("UPDATE provider_accounts SET available_for_clients=0,booking_enabled=0 WHERE id='own'").run();
    const stale=await patch("own",{booking_enabled:true},"admin","stale-race");
    assert.equal(stale.status,409,JSON.stringify(stale));assert.equal(state("own").available_for_clients,0);assert.equal(state("own").booking_enabled,0);
    assert.equal(db.sql.prepare("SELECT count(*) AS n FROM idempotency_keys WHERE idempotency_key='stale-race'").get().n,0);
    assert.equal((await patch("own",{available_for_clients:true,booking_enabled:true},"admin","stale-race")).status,200);
    db.sql.prepare("UPDATE idempotency_keys SET expires_at='2000-01-01' WHERE idempotency_key='replay'").run();
    assert.equal((await patch("own",{tracking_enabled:false},"admin","replay")).status,200);

    assert.equal((await patch("global",{status:"disabled"},"master")).status,200);
    assert.equal((await patch("global",{status:"active"},"master")).status,200);
    assert.equal((await policy("foreign",{client_id:"client-a",enabled:true})).status,404);
    assert.equal((await policy("foreign",{})).status,404);
    assert.equal((await policy("nonexistent",{})).status,404);
    assert.equal((await policy("global",{client_id:"client-b",enabled:true})).status,403);
    const pol=await policy("global",{client_id:"client-a",enabled:true},"admin","policy-1");assert.equal(pol.status,200,JSON.stringify(pol));assert.equal((await policy("global",{client_id:"client-a",enabled:true},"admin","policy-1")).body.request_id,pol.body.request_id);
    assert.equal((await policy("global",{client_id:"client-a",enabled:false},"admin","policy-1")).status,409);
    assert.equal(db.sql.prepare("SELECT enabled FROM provider_account_client_policies WHERE provider_account_id='global' AND client_id='client-a'").get().enabled,1);
    assert.equal((await policy("foreign",{client_id:"client-a",enabled:true},"master")).status,404);
    const body={provider:"delhivery",account_name:"Synthetic new account",credential_secret_name:"DELHIVERY_TOKEN_NEW",client_id:"client-a"};
    assert.equal((await create({...body,credential_secret_name:"SUPABASE_SERVICE_ROLE_KEY"},"master")).status,400);
    assert.equal((await create({...body,credential_secret_name:"DELHIVERY_TOKEN_FOREIGN"},"admin")).status,403);
    assert.equal((await create(body,"admin")).status,403);
    assert.equal((await create({...body,client_id:"client-b"},"admin")).status,403);
    assert.equal((await create({...body,client_id:null},"admin")).status,403);
    const own=await create({...body,account_name:"Own reuse",credential_secret_name:"DELHIVERY_TOKEN_OWN"},"admin","own-create");assert.equal(own.status,201,JSON.stringify(own));
    const created=await create(body,"master","create-1");assert.equal(created.status,201,JSON.stringify(created));assert.equal(state(created.body.data.id).activation_status,"pending_verification");assert.equal(state(created.body.data.id).booking_enabled,0);
    const replay=await create(body,"master","create-1");assert.equal(replay.status,201,JSON.stringify(replay));assert.equal(replay.body.data.id,created.body.data.id);
    assert.equal((await create({...body,account_name:"Different"},"master","create-1")).status,409);
    assert.equal((await create(body,"master","create-2")).status,409);
    const concurrent=await Promise.all([create({...body,account_name:"Concurrent"},"master","create-race"),create({...body,account_name:"Concurrent"},"master","create-race")]);
    assert.deepEqual(concurrent.map(r=>r.status),[201,201],JSON.stringify(concurrent));assert.equal(concurrent[0].body.data.id,concurrent[1].body.data.id);
    assert.equal(db.sql.prepare("SELECT COUNT(*) AS count FROM provider_accounts WHERE account_name='Concurrent'").get().count,1);
    assert.equal(providerCalls,0);
  } finally {globalThis.fetch=originalFetch;}
});
