import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
const bundle = await build({stdin:{contents:'export * from "./bounded-ttl-cache.ts";export * from "./upstream-deadline.ts";export * from "./provider-response-body.ts";export * from "./provider-read-circuit.ts";export * from "./cloudflare-usage.ts";',resolveDir:fileURLToPath(new URL("../src/",import.meta.url))},bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent"});
const { BoundedTtlCache, dashboardCacheKey, UpstreamTimeoutError, withUpstreamDeadline, readProviderResponseBytes, ProviderReadCircuit, providerReadCircuitKey, providerReadOutcome, readCloudflareD1Usage } = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("bounded cache expires entries at their original TTL, never extends on read, and caps churn", () => {
  let now = 100;
  const cache = new BoundedTtlCache(2, () => now);
  cache.set("tenant-a", { expiresAt: 105, count: 1 });
  cache.set("tenant-b", { expiresAt: 120, count: 2 });
  assert.equal(cache.get("tenant-a")?.count, 1);
  cache.set("tenant-c", { expiresAt: 121, count: 3 });
  assert.equal(cache.get("tenant-b"), undefined);
  assert.equal(cache.size, 2);
  now = 105;
  assert.equal(cache.get("tenant-a"), undefined);
  for (let i = 0; i < 10000; i++) cache.set("random-" + i, { expiresAt: 120, count: i });
  assert.equal(cache.size, 2);
  assert.equal(cache.get("random-9999").count, 9999);
  now = 120;
  assert.equal(cache.get("random-9999"), undefined);
  cache.clear();
  assert.equal(cache.size, 0);
});

test("dashboard cache partitions tenants, API credentials, roles, scopes and revoked permissions", () => {
  const auth = { userId: "user", audience: "employee", system: false, clientIds: ["tenant-b", "tenant-a"], roles:["employee","ops"], scopes:["authenticated"], permissions:["read","report"], revokedPermissions:[] };
  const key = (a, c = ["shipments", "wallet"]) => dashboardCacheKey(a, "overview", c);
  assert.equal(key(auth), key({...auth, clientIds:["tenant-a","tenant-b"], permissions:["report","read"]}, ["wallet","shipments"]));
  for (const altered of [
    {...auth,clientIds:["other"]}, {...auth,apiKeyId:"other-key"}, {...auth,roles:["employee"]},
    {...auth,scopes:["authenticated","shipments.read"]}, {...auth,revokedPermissions:["read"]},
    {...auth,permissions:["report"]}, {...auth,userId:"other"}, {...auth,system:true},
  ]) assert.notEqual(key(auth), key(altered));
  assert.notEqual(key({...auth,clientIds:["a,b"]}),key({...auth,clientIds:["a","b"]}));
});

test("upstream deadline aborts even when transport ignores signals, successful read is unchanged", async () => {
  let signal;
  await assert.rejects(withUpstreamDeadline(10, s => {signal=s; return new Promise(()=>{});}), UpstreamTimeoutError);
  assert.equal(signal.aborted,true);
  assert.equal(await withUpstreamDeadline(100,async()=>42),42);
  await assert.rejects(withUpstreamDeadline(100, async()=>{throw Error("synthetic failure")}), /synthetic failure/);
});

test("provider body deadline cancels stalled binary stream and never returns partial bytes", async () => {
  let cancelled;
  const body = new ReadableStream({start(controller){controller.enqueue(new Uint8Array([1,2]));},cancel(reason){cancelled=reason; return new Promise(()=>{});}});
  await assert.rejects(readProviderResponseBytes(new Response(body),1024,10),/provider_timeout/);
  assert.equal(cancelled,"provider_timeout");
});

test("carrier byte limits reject both declared and streamed oversize, preserving normal bytes", async () => {
  assert.deepEqual([...await readProviderResponseBytes(new Response(new Uint8Array([1,2,3])),3,100)],[1,2,3]);
  let rejected=false;
  const declared = new ReadableStream({cancel(){rejected=true;}});
  await assert.rejects(readProviderResponseBytes(new Response(declared,{headers:{"content-length":"11"}}),10,100),/provider_response_too_large/);
  assert.equal(rejected,true);
  let streamed=false;
  const body = new ReadableStream({start(controller){controller.enqueue(new Uint8Array(11));},cancel(){streamed=true;return new Promise(()=>{});}});
  await assert.rejects(readProviderResponseBytes(new Response(body),10,100),/provider_response_too_large/);
  assert.equal(streamed,true);
});

test("circuit breaker scopes tenant/account/operation, trips only transient transport failure, and probes recovery",()=>{
 let now=100;
 const c=new ProviderReadCircuit(4,3,20,()=>now);
 const key=providerReadCircuitKey("delhivery","tracking","tenant-a","account-a");
 const other=providerReadCircuitKey("delhivery","tracking","tenant-b","account-a");
 const differentAccount=providerReadCircuitKey("delhivery","tracking","tenant-a","account-b");
 const differentOperation=providerReadCircuitKey("delhivery","serviceability","tenant-a","account-a");
 for(const operation of ["shipments","pickups","warehouse_prepare","shipment_status","document","labels","lr_copy","cancel"])assert.equal(providerReadCircuitKey("delhivery",operation,"tenant-a","account-a"),null);
 assert.equal(providerReadCircuitKey("delhivery","tracking","tenant-a"),null);
 assert.equal(providerReadOutcome({status:"failed",providerStatus:429}),"transient");
 assert.equal(providerReadOutcome({status:"failed",providerStatus:503}),"transient");
 assert.equal(providerReadOutcome({status:"failed",providerStatus:0,error:"provider_timeout"}),"transient");
 assert.equal(providerReadOutcome({status:"failed",providerStatus:200,error:"provider_timeout"}),"transient");
 assert.equal(providerReadOutcome({status:"failed",providerStatus:404}),"completed");
 assert.equal(providerReadOutcome({status:"not_configured"}),"neutral");
 const stale=c.begin(key).ticket;
 for(let i=0;i<3;i++) {const decision=c.begin(key);assert.equal(decision.allowed,true);c.finish(decision.ticket,"transient")}
 c.finish(stale,"completed"); // in flight before the trip cannot close it
 assert.equal(c.begin(key).allowed,false);
 for(const k of [other,differentAccount,differentOperation])assert.equal(c.begin(k).allowed,true);
 now+=20;
 const probe=c.begin(key);assert.equal(probe.allowed,true);
 assert.equal(c.begin(key).allowed,false);
 c.finish(probe.ticket,"transient");assert.equal(c.begin(key).allowed,false);
 now+=20;
 const retry=c.begin(key);assert.equal(retry.allowed,true);
 c.finish(retry.ticket,"completed");
 assert.equal(c.begin(key).allowed,true);
 for(let i=0;i<100;i++)c.begin("random-"+i);
 assert.ok(c.size<=4);
});

test("actual carrier dispatch wrapper rejects repeated transient scoped reads, not writes, and redacts thrown details",async()=>{
 const {readFile}=await import("node:fs/promises");
 const source=new URL("../src/index.ts",import.meta.url);
 const code=await readFile(source,"utf8");
 const result=await build({stdin:{contents:code+'\nproviderRequest=async(env,provider,operation,payload,requestId,clientId)=>env.synthetic(provider,operation,payload,clientId);\nexport { safeProviderRequest };',loader:"ts",resolveDir:fileURLToPath(new URL(".",source))},bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent"});
 const {safeProviderRequest}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
 let now=Date.now();const originalNow=Date.now;
 let mode="failed",calls=0;const env={DB:{prepare(){return {bind(){return {run(){return {}}}}}}},synthetic:async()=>{calls++;if(mode==="throw")throw Error("SYNTHETIC_PRIVATE_TRANSPORT_DIAGNOSTIC");return mode==="failed"?{enabled:true,status:"failed",providerStatus:503,error:"provider_http_503"}:{enabled:true,status:"accepted",providerStatus:200}}};
 const invoke=(operation,clientId="tenant-a",account="account-a")=>safeProviderRequest(env,"delhivery",operation,{provider_account_id:account},"fixture-id",clientId);
 const originalLog=console.error;const logs=[];console.error=(...args)=>logs.push(args.join(" "));Date.now=()=>now;
 try{
   for(let i=0;i<3;i++)assert.equal((await invoke("tracking")).providerStatus,503);
   assert.equal((await invoke("tracking")).error,"provider_circuit_open");assert.equal(calls,3);
   assert.equal((await invoke("tracking","tenant-b")).providerStatus,503);
   assert.equal((await invoke("tracking","tenant-a","account-b")).providerStatus,503);
   for(let i=0;i<4;i++)assert.equal((await invoke("shipments")).providerStatus,503);
   now+=20000;mode="ok";
   assert.equal((await invoke("tracking")).status,"accepted");
   assert.equal((await invoke("tracking")).status,"accepted");
   mode="throw";
   const failure=await invoke("tracking");
   assert.equal(failure.error,"provider_request_failed");
   assert.equal(JSON.stringify(failure).includes("SYNTHETIC_PRIVATE"),false);
   assert.equal(logs.join(" ").includes("SYNTHETIC_PRIVATE"),false);
 }finally{Date.now=originalNow;console.error=originalLog}
});

test("usage analytics reads are scoped to account/database/period, preserve valid usage, and timeout without leaking provider diagnostics",async()=>{
 const originalFetch=globalThis.fetch,originalTimer=globalThis.setTimeout;
 let calls=0,aborted=false,mode="ok";
 globalThis.fetch=async(input,init)=>{
   assert.equal(String(input),"https://api.cloudflare.com/client/v4/graphql");
   calls++;
   if(mode==="stall")return new Promise(()=>{init.signal.addEventListener("abort",()=>{aborted=true},{once:true})});
   if(mode==="error")return Response.json({errors:[{message:"SYNTHETIC_PRIVATE_DIAGNOSTIC"}]});
   const vars=JSON.parse(init.body).variables;
   return Response.json({data:{viewer:{accounts:[{d1AnalyticsAdaptiveGroups:[{sum:{rowsRead:vars.databaseId==="A"?100:200,rowsWritten:1}}]}]}}});
 };
 globalThis.setTimeout=(fn,ms,...args)=>originalTimer(fn,ms===10000?10:ms,...args);
 const env=(id)=>({CLOUDFLARE_ACCOUNT_ID:"test-account",CLOUDFLARE_D1_DATABASE_ID:id,CLOUDFLARE_API_TOKEN:"synthetic-only"});
 try{
   const a=await readCloudflareD1Usage(env("A"),new Date("2026-12-25"));assert.equal(a.rows_read,100);assert.equal(a.state,"healthy");
   assert.equal((await readCloudflareD1Usage(env("A"),new Date("2026-12-26"))).rows_read,100);assert.equal(calls,1);
   assert.equal((await readCloudflareD1Usage(env("B"),new Date("2026-12-25"))).rows_read,200);assert.equal(calls,2);
   assert.equal((await readCloudflareD1Usage(env("B"),new Date("2027-01-01"))).billing_period_start,"2027-01-01");assert.equal(calls,3);
   mode="error";const e=await readCloudflareD1Usage(env("C"));assert.equal(e.state,"error");assert.ok(!JSON.stringify(e).includes("SYNTHETIC_PRIVATE"));
   mode="stall";const t=await readCloudflareD1Usage(env("D"));assert.equal(t.state,"error");assert.match(t.message,/timed out/);assert.equal(aborted,true);
 }finally{globalThis.fetch=originalFetch;globalThis.setTimeout=originalTimer}
});
