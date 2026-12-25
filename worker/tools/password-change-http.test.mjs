import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import {createHash,randomUUID} from "node:crypto";
const root = new URL("../",import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL("src/index.ts",root))],bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
test("actual Worker password change supports own employee, client, and system; denies keys, cross-actor and session mismatches; no clear without real update",async()=>{
 const sql=new DatabaseSync(":memory:");sql.exec(await readFile(new URL("schema.sql",root),"utf8"));sql.exec(await readFile(new URL("migrations/20260917_production_contract.sql",root),"utf8"));
 const db={prepare(query){const bind=(...values)=>({bind,first:async()=>sql.prepare(query).get(...values)??null,all:async()=>({results:sql.prepare(query).all(...values)}),run:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...values).changes)}})});return bind();},async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 const service="synthetic-service-key", key="synthetic-password-change-api-key";
 sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,environment,status,created_by_user_id) VALUES('api','client-a','fixture','fixture',?,'test','active','fixture')").run(createHash("sha256").update(key).digest("hex"));
 const fixtures=new Map(), byId=new Map();
 function fixture(kind="employee",flag=true,mode="ok"){
  const id=randomUUID(),sessionId=randomUUID(); const token=[{alg:"HS256",typ:"JWT"},{sub:id,session_id:sessionId,exp:Math.floor(Date.now()/1000)+3600}].map(x=>Buffer.from(JSON.stringify(x)).toString("base64url")).join(".")+".fixture-signature";
  const role=kind==="system"?{scope:"system",role_code:"super_admin"}:kind==="client"?{scope:"client",role_code:"client_user"}:{scope:"employee",role_code:"operations"};
  const actor={id,sessionId,token,context:{user_id:id,profile_status:"active",employment_status:kind==="employee"?"active":null,audience:kind==="system"?"employee":kind,roles:[role],active_client_ids:["client-a"]},profile:{id,status:"active",must_change_password:flag,updated_at:"2026-12-24T17:00:00Z"},mode,mutations:0,patches:0};
  fixtures.set(token,actor);byId.set(id,actor);return actor;
 }
 const oldFetch=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
  const u=new URL(String(url)),headers=new Headers(init?.headers),token=headers.get("Authorization")?.replace(/^Bearer /,""),actor=fixtures.get(token);
  const method=init?.method??"GET";
  if(u.pathname==="/rest/v1/rpc/get_auth_context")return Response.json(actor?.context??{});
  if(u.pathname==="/auth/v1/user"&&method==="GET")return actor?Response.json({id:actor.id}):new Response("",{status:401});
  if(u.pathname==="/auth/v1/user"&&method==="PUT"){
    assert.ok(actor);assert.equal(headers.get("apikey"),"synthetic-publishable");assert.deepEqual(Object.keys(JSON.parse(init.body)),["password"]);actor.mutations++;
    if(actor.mode==="nonce")return Response.json({code:"reauthentication_needed",message:"RAW_PROVIDER_DATA_MUST_NOT_LEAK"},{status:400});
    if(actor.mode==="weak")return Response.json({code:"weak_password",message:"RAW_PROVIDER_DATA_MUST_NOT_LEAK"},{status:422});
    if(actor.mode==="network")throw Error("RAW_PROVIDER_DATA_MUST_NOT_LEAK");
    if(actor.mode==="malformed")return Response.json({id:"other-user"});
    if(actor.mode==="cas-stale"||actor.mode==="flag-reasserted"){actor.profile.updated_at="2026-12-24T17:01:00Z";actor.profile.must_change_password=true;}
    return Response.json({id:actor.id});
  }
  if(u.pathname==="/rest/v1/profiles"){
    const id=u.searchParams.get("id")?.replace(/^eq\./,""), row=byId.get(id);
    if(!row)return Response.json([]);
    if(method==="GET"){
      assert.ok(token===service||actor?.id===id);
      return Response.json([row.profile]);
    }
    if(method==="PATCH"){
      assert.equal(token,service);assert.equal(headers.get("apikey"),service);
      assert.equal(u.searchParams.get("status"),"eq.active");assert.equal(u.searchParams.get("must_change_password"),"eq.true");
      assert.deepEqual(Object.keys(JSON.parse(init.body)).sort(),["must_change_password","updated_at"]);
      row.patches++;
      if(row.mode==="patch-transient"&&row.patches===1)return new Response("",{status:503});
      if(row.mode==="patch-failed")return new Response("",{status:503});
      if(row.profile.updated_at!==u.searchParams.get("updated_at")?.replace(/^eq\./,"")||!row.profile.must_change_password)return Response.json([]);
      Object.assign(row.profile,JSON.parse(init.body));
      if(row.mode==="patch-lost")throw Error("temporary network loss after commit");
      return Response.json([{id:row.id,must_change_password:false}]);
    }
  }
  throw Error("Unexpected synthetic upstream request");
 };
 const env={DB:db,SUPABASE_URL:"http://isolated.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable",SUPABASE_SERVICE_ROLE_KEY:service,ENVIRONMENT:"production",ENABLE_PROVIDER_CALLS:"false",ALLOWED_ORIGINS:"https://client.psslogistics.in,https://admin-pss.vercel.app,https://master-pss.vercel.app"};
 const req=async(actor,patch={},authorization,options={})=>{
  const auth=authorization??(actor?"Bearer "+actor.token:"");
  const body={password:"SYNTHETIC-password-123",expected_user_id:actor?.id,expected_session_id:actor?.sessionId,required:actor?.profile.must_change_password??false,...patch};
  const result=await worker.fetch(new Request("http://isolated.test/v1/auth/password-change",{method:"POST",headers:{Authorization:auth,"Content-Type":"application/json",...(options.origin?{Origin:options.origin}:{})},body:JSON.stringify(body)}),env,{waitUntil(p){p?.catch?.(()=>undefined);},passThroughOnException(){}});
  const json=await result.json();
  assert.ok(!JSON.stringify(json).includes("SYNTHETIC-password")&&!JSON.stringify(json).includes("RAW_PROVIDER_DATA_MUST_NOT_LEAK"));
  return {status:result.status,body:json};
 };
 try{
  for(const kind of ["employee","client","system"]){
    const actor=fixture(kind,true),result=await req(actor);
    assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.body.ok,true);assert.equal(result.body.setup_complete,true);assert.equal(result.body.password_changed,true);assert.equal(result.body.user_id,actor.id);
    assert.equal(actor.mutations,1);assert.equal(actor.patches,1);assert.equal(actor.profile.must_change_password,false);
  }
  let a=fixture("client",false);assert.equal((await req(a,{required:false})).status,200);assert.equal(a.mutations,1);assert.equal(a.patches,0);
  a=fixture();assert.equal((await req(a,{expected_user_id:randomUUID()})).status,409);assert.equal(a.mutations,0);
  a=fixture();assert.equal((await req(a,{expected_session_id:randomUUID()})).status,403);assert.equal(a.mutations,0);
  a=fixture();assert.equal((await req(a,{other_user_id:randomUUID()})).status,400);assert.equal(a.mutations,0);
  a=fixture();assert.equal((await req(a,{password:"short"})).status,400);assert.equal(a.mutations,0);
  a=fixture("employee",false);assert.equal((await req(a,{required:true})).status,409);assert.equal(a.mutations,0);
  a=fixture();a.context.employment_status="disabled";assert.equal((await req(a)).status,401);assert.equal(a.mutations,0);
  a=fixture();a.context.roles=[];assert.equal((await req(a)).status,403);assert.equal(a.mutations,0);
  a=fixture();assert.equal((await req(a,{},"ApiKey "+key)).status,403);assert.equal(a.mutations,0);
  a=fixture();assert.equal((await req(a,{},"Bearer unknown")).status,401);assert.equal(a.mutations,0);
  a=fixture("employee",true,"nonce");assert.equal((await req(a)).body.error.code,"PASSWORD_CHANGE_REAUTH_REQUIRED");assert.equal(a.mutations,1);assert.equal(a.patches,0);assert.equal(a.profile.must_change_password,true);
  a=fixture("employee",true,"weak");assert.equal((await req(a)).body.error.code,"PASSWORD_CHANGE_WEAK");assert.equal(a.patches,0);
  a=fixture("employee",true,"network");let r=await req(a);assert.equal(r.status,503);assert.equal(r.body.password_changed,null);assert.equal(a.patches,0);assert.equal(a.mutations,1);
  const lockedRetry=await req(a);assert.equal(lockedRetry.status,429);assert.equal(lockedRetry.body.error.code,"PASSWORD_CHANGE_BUSY");assert.equal(a.mutations,1);
  a=fixture("employee",true,"malformed");r=await req(a);assert.equal(r.status,503);assert.equal(r.body.password_changed,null);assert.equal(a.patches,0);
  a=fixture("employee",true,"patch-transient");r=await req(a);assert.equal(r.status,200);assert.equal(a.mutations,1);assert.equal(a.patches,2);
  a=fixture("employee",true,"patch-lost");r=await req(a);assert.equal(r.status,200);assert.equal(a.mutations,1);assert.equal(a.patches,1);
  a=fixture("employee",true,"patch-failed");r=await req(a);assert.equal(r.status,409);assert.equal(r.body.password_changed,true);assert.equal(r.body.setup_complete,false);assert.equal(a.mutations,1);assert.equal(a.patches,2);assert.equal(a.profile.must_change_password,true);
  a=fixture("employee",true,"cas-stale");r=await req(a);assert.equal(r.status,409);assert.equal(r.body.password_changed,true);assert.equal(a.mutations,1);assert.equal(a.patches,1);assert.equal(a.profile.must_change_password,true);
  a=fixture("client",false,"flag-reasserted");r=await req(a,{required:false});assert.equal(r.status,409);assert.equal(r.body.password_changed,true);assert.equal(a.patches,0);assert.equal(a.profile.must_change_password,true);
  // Both concurrent callers submit the same required=true context. Depending
  // on scheduling, the loser either reaches the atomic lock while the flag is
  // still set, or reads the flag after the winner has already cleared it.
  // Both must deny the mutation with the exact safe code; never allow two PUTs.
  a=fixture();
  const concurrent=await Promise.all([req(a,{required:true}),req(a,{required:true})]);
  const successes=concurrent.filter(x=>x.status===200);
  const failures=concurrent.filter(x=>x.status!==200);
  assert.equal(successes.length,1,JSON.stringify(concurrent));
  assert.equal(failures.length,1,JSON.stringify(concurrent));
  assert.equal(successes[0].body.password_changed,true);
  assert.equal(successes[0].body.setup_complete,true);
  assert.equal(failures[0].body.ok,false);
  assert.ok(
    (failures[0].status===429&&failures[0].body.error?.code==="PASSWORD_CHANGE_BUSY")||
    (failures[0].status===409&&failures[0].body.error?.code==="PASSWORD_CHANGE_NOT_REQUIRED"),
    JSON.stringify(failures[0])
  );
  assert.equal(a.mutations,1);assert.equal(a.patches,1);
  assert.equal(a.profile.must_change_password,false);
  const staleReplay=await req(a,{required:true});
  assert.equal(staleReplay.status,409);
  assert.equal(staleReplay.body.error.code,"PASSWORD_CHANGE_NOT_REQUIRED");
  assert.equal(a.mutations,1);assert.equal(a.patches,1);
 }finally{globalThis.fetch=oldFetch;sql.close();}
});
