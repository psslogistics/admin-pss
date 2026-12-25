import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
const root=new URL("../",import.meta.url);
const bundle=await build({stdin:{contents:'export * from "./provider-health-query.ts";export * from "./webhook-scope.ts";export * from "./integration-workspace.ts";',resolveDir:fileURLToPath(new URL("src/",root))},bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent"});
const {latestProviderHealthQuery,pickLatestProviderHealth,secureDelhiveryAssetUrl,effectiveProviderAvailability,parseIntegrationPage,integrationPageQuery}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("query plan with 12000 synthetic integration rows uses existing provider/status and client indexes; bounded result matches prior sort",()=>{
 const db=new DatabaseSync(":memory:");
 try{
   db.exec(readFileSync(new URL("schema.sql",root),"utf8"));
   db.exec(readFileSync(new URL("migrations/202612240001_integration_workspace_pagination.sql",root),"utf8"));
   const insert=db.prepare("INSERT INTO integration_requests(id,provider,client_id,operation,status,error_code,updated_at) VALUES(?,?,?,?,?,?,?)");
   const providers=["delhivery","ekart","trackon","xpressbees","rivigo"], states=["pending","succeeded","failed","retrying"];
   db.exec("BEGIN");
   for(let i=0;i<12000;i++)insert.run("id-"+String(i).padStart(6,"0"),providers[i%5],"client-"+(i%3),"tracking",states[i%4],states[i%4]==="failed"?"SYNTHETIC":null,"2026-12-25 12:"+String(Math.floor(i/200)%60).padStart(2,"0")+":00");
   db.exec("COMMIT");
   for(const clientId of [undefined,"client-1"]){
     const {sql,args}=latestProviderHealthQuery(clientId);
     const plan=db.prepare("EXPLAIN QUERY PLAN "+sql).all(...args).map(x=>x.detail).join("\n");
     assert.match(plan,/idx_integration_provider_status|idx_integration_workspace_client_page/,plan);
     assert.doesNotMatch(plan,/SCAN integration_requests/,plan);
     const candidates=db.prepare(sql).all(...args);assert.ok(candidates.length<=20);assert.equal(candidates.length,20);
     for(const preferTerminal of [false,true]){
       const old=db.prepare("SELECT id,provider,status,error_code,updated_at FROM integration_requests"+(clientId?" WHERE client_id=?":"")+" ORDER BY updated_at DESC,"+(preferTerminal?" CASE WHEN status='pending' THEN 1 ELSE 0 END ASC,":"")+" id DESC").all(...(clientId?[clientId]:[]));
       const expected=new Map();for(const row of old)if(!expected.has(row.provider))expected.set(row.provider,row);
       const actual=pickLatestProviderHealth(candidates,preferTerminal);
       for(const provider of providers)assert.deepEqual(actual.get(provider),expected.get(provider),provider);
       assert.ok(old.length>1000);
     }
   }
 }finally{db.close()}
});

test("callback URLs require HTTPS and approved origin, no userinfo, nonstandard port or suffix impostors",()=>{
 for(const url of ["https://delhivery.com/a","https://ltl-uploads-mum-prod.s3.amazonaws.com/signed?x=1","https://x.s3.ap-south-1.amazonaws.com/file","https://api.delhivery.com/file"])assert.ok(secureDelhiveryAssetUrl(url,true),url);
 for(const url of ["http://delhivery.com/a","https://delhivery.com.evil.invalid/a","https://name@delhivery.com/a","https://delhivery.com:8080/a","https://s3.amazonaws.com.evil.invalid/a","file://delhivery.com/a","http://127.0.0.1/","https://evil.invalid/a"])assert.equal(secureDelhiveryAssetUrl(url,true),null,url);
 assert.equal(secureDelhiveryAssetUrl("https://x.s3.amazonaws.com/file",false),null);
});

test("feature flags do not advertise disabled live courier operations or disable local tariffs",()=>{
 const flags={ENABLE_PROVIDER_CALLS:"true",DELHIVERY_ENABLE_SHIPMENT_CREATION:"false",XPRESSBEES_ENABLE_SHIPMENT_CREATION:"false",EKART_ENABLE_PROVIDER_CALLS:"false",RIVIGO_ENABLE_PROVIDER_CALLS:"false"};
 const full={booking:true,tracking:true,labels:true,rates:true};
 for(const carrier of ["ekart","rivigo"]){const x=effectiveProviderAvailability(carrier,flags,true,full);assert.equal(x.enabled,false);assert.equal(x.booking_enabled,false);assert.equal(x.tracking_enabled,false);assert.equal(x.rate_enabled,true)}
 const d=effectiveProviderAvailability("delhivery",flags,true,full);assert.equal(d.tracking_enabled,true);assert.equal(d.label_enabled,true);assert.equal(d.booking_enabled,false);
 assert.equal(effectiveProviderAvailability("delhivery",{...flags,DELHIVERY_ENABLE_SHIPMENT_CREATION:"true"},true,full).booking_enabled,true);
 assert.equal(effectiveProviderAvailability("xpressbees",flags,true,full).booking_enabled,false);
 assert.equal(effectiveProviderAvailability("xpressbees",{...flags,XPRESSBEES_ENABLE_SHIPMENT_CREATION:"true"},true,full).booking_enabled,true);
 assert.equal(effectiveProviderAvailability("trackon",flags,true,full).booking_enabled,false);
 assert.equal(effectiveProviderAvailability("trackon",flags,false,full).enabled,false);
 assert.equal(effectiveProviderAvailability("delhivery",{...flags,ENABLE_PROVIDER_CALLS:"false"},true,full).label_enabled,false);
});
test("legacy webhook metadata and search never reveal stored bearer token; new hashed ID remains visible",()=>{
 const db=new DatabaseSync(":memory:");
 try{db.exec(readFileSync(new URL("schema.sql",root),"utf8"));
   const insert=db.prepare("INSERT INTO webhook_events(id,provider,event_id,event_type,payload,signature_valid,status) VALUES(?,?,?,?,?,1,'received')");
   insert.run("one","delhivery","delhivery:label:SYNTHETIC_PRIVATE_TOKEN:job:bodyhash","label_generated","{}");
   insert.run("two","delhivery","delhivery:label:sha256:"+"a".repeat(64)+":job:bodyhash","label_generated","{}");
   const run=(search="")=>{const {sql,args}=integrationPageQuery(parseIntegrationPage(new URLSearchParams({kind:"webhooks",search})));return db.prepare(sql).all(...args)};
   const rows=run();assert.equal(rows.length,2);assert.equal(rows.find(r=>r.id==="one").event_id,"delhivery:label:[redacted]");assert.match(rows.find(r=>r.id==="two").event_id,/^delhivery:label:sha256:/);
   assert.equal(run("SYNTHETIC_PRIVATE_TOKEN").length,0);assert.equal(run("[redacted]").length,1);
 }finally{db.close()}
});
