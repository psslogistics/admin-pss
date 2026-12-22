import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { observeScheduledJob,readScheduledJobs } from "../src/scheduled-job-status.ts";

const schema = readFileSync(new URL("../migrations/202612220002_scheduled_job_status.sql", import.meta.url),"utf8");
function fixture(t) {
  const sql=new DatabaseSync(":memory:"); t.after(()=>sql.close()); sql.exec(schema);
  const db={prepare(q){ const st=sql.prepare(q); const wrap=(params)=>({run:async()=>({meta:{changes:st.run(...params).changes}}),first:async()=>st.get(...params),all:async()=>({results:st.all(...params)}),bind:(...p)=>wrap(p)});return wrap([]); }};
  return {sql,db};
}
test("registry is honest before first run; records actual successful and failed jobs",async t=>{
  const {db}=fixture(t);
  const initial=await readScheduledJobs(db);
  assert.equal(initial.length,3); assert.equal(initial[0].last_status,null); assert.equal(initial[0].run_count,0);
  let ran=0;
  assert.equal(await observeScheduledJob(db,"support_sla",1,async()=>{ran++;return 7}),7);
  await assert.rejects(observeScheduledJob(db,"support_sla",2,async()=>{ran++;throw Error("private error")}),/private error/);
  const [r,m]=await readScheduledJobs(db);
  assert.equal(ran,2);assert.equal(r.last_status,"failed");assert.equal(r.run_count,2);assert.equal(r.success_count,1);assert.equal(r.failure_count,1);assert.ok(r.last_started_at);assert.ok(r.last_finished_at);assert.equal(m.last_status,null);assert.ok(!JSON.stringify(r).includes("private error"));
});
test("overlapping and duplicate ticks never overwrite newer job state",async t=>{
  const {db}=fixture(t);let release;
  const first=observeScheduledJob(db,"shipment_maintenance",1,()=>new Promise(resolve=>{release=resolve}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await readScheduledJobs(db))[1].last_status,"running");
  await observeScheduledJob(db,"shipment_maintenance",2,async()=>{});
  release();await first;
  await assert.rejects(observeScheduledJob(db,"shipment_maintenance",2,async()=>{throw Error("duplicate")}),/duplicate/);
  const r=(await readScheduledJobs(db))[1];assert.equal(r.last_status,"succeeded");assert.equal(r.run_count,2);assert.equal(r.success_count,1);assert.equal(r.failure_count,0);
});
test("missing telemetry table cannot suppress or retry the underlying job",async t=>{
  const {db,sql}=fixture(t); sql.exec("DROP TABLE scheduled_job_status");
  let calls=0; await observeScheduledJob(db,"support_sla",1,async()=>{calls++});
  await assert.rejects(observeScheduledJob(db,"support_sla",2,async()=>{calls++;throw Error("task failed")}),/task failed/);
  assert.equal(calls,2); await assert.rejects(readScheduledJobs(db));
});
const entry=new URL("../src/index.ts",import.meta.url);
const adapters=`
authenticate=async request=>{const role=request.headers.get("authorization")?.replace("Bearer ","");if(!role)return null;const system=role==="system";return {kind:role==="key"?"api":"user",userId:role,clientId:"a",clientIds:new Set(["a"]),roles:new Set(system?["super_admin"]:role==="admin"?["admin"]:["employee"]),permissions:new Set(),scopes:new Set(),system,audience:system?"system":"employee"}};
ensureShipmentInvoiceReferenceSchema=async()=>{};ensureWalletShipmentLinkSchema=async()=>{};rateLimited=async()=>false;audit=async()=>{};idempotentResponse=async()=>null;saveIdempotent=async()=>{};
retryPendingDelhiveryBookings=async env=>env.stage?.("retry");
reconcilePendingDelhiveryReferences=async env=>env.stage?.("references");
reconcileDeferredShipmentBilling=async env=>env.stage?.("billing");
refreshPendingProviderWeights=async env=>env.stage?.("weights");
refreshDelhiveryShipments=async env=>env.stage?.("tracking");
refreshDelhiveryPickupStatuses=async env=>env.stage?.("pickup");
reconcileShipmentLinkedPickupStatuses=async env=>env.stage?.("pickup-links");
`;
const {outputFiles}=await build({stdin:{contents:readFileSync(entry,"utf8")+adapters,resolveDir:fileURLToPath(new URL(".",entry)),loader:"ts"},bundle:true,write:false,format:"esm",platform:"node"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
function getWorker(t){
 const {sql,db}=fixture(t);
 sql.exec("CREATE TABLE master_records(id TEXT PRIMARY KEY,kind TEXT,client_id TEXT,title TEXT,detail TEXT,status TEXT,meta TEXT,payload_json TEXT,created_by_user_id TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)");
 const row=sql.prepare("INSERT INTO master_records(id,kind,client_id,title) VALUES (?,?,?,?)");
 row.run("foreign","crm.note","b","foreign");row.run("global","crm.note",null,"global");row.run("own","crm.note","a","own");
 const send=(path,role,method="GET",body)=>worker.fetch(new Request("https://unit.test/v1/"+path,{method,headers:{...(role?{authorization:"Bearer "+role}:{}),"content-type":"application/json","Idempotency-Key":"synthetic-key"},...(body?{body:JSON.stringify(body)}:{})}),{DB:db},{waitUntil(){}});
 return{sql,db,send};
}
test("actual Worker job-status route allows organization administrator only",async t=>{
 const {send,db,sql}=getWorker(t);
 for(const role of ["admin","employee","key"])assert.equal((await send("ops/scheduled-jobs",role)).status,403);
 assert.equal((await send("ops/scheduled-jobs",null)).status,401);
 await observeScheduledJob(db,"support_sla",1,async()=>{});
 const r=await send("ops/scheduled-jobs","system");assert.equal(r.status,200);assert.equal((await r.json()).data.jobs[0].last_status,"succeeded");
 sql.exec("DROP TABLE scheduled_job_status");assert.equal((await send("ops/scheduled-jobs","system")).status,503);
});
test("actual Worker cannot read globals or overwrite foreign master records",async t=>{
 const {send,sql}=getWorker(t);
 const records=await(await send("master-records?kind=crm.note","admin")).json();assert.deepEqual(records.data.map(r=>r.id),["own"]);
 const all=await(await send("master-records?kind=crm.note","system")).json();assert.equal(all.data.length,3);
 for(const id of ["foreign","global"]){const r=await send("master-records","admin","POST",{id,kind:"crm.note",client_id:"a",title:"tampered"});assert.equal(r.status,404);assert.equal(sql.prepare("SELECT title FROM master_records WHERE id=?").get(id).title,id);}
 assert.equal((await send("master-records","admin","POST",{id:"own",kind:"crm.note",client_id:"a",title:"edited"})).status,200);
 assert.equal((await send("master-records","admin","POST",{id:"own",kind:"system.settings",client_id:"a",title:"wrong kind"})).status,404);
 assert.equal((await send("master-records/foreign","admin","PATCH",{title:"tamper"})).status,404);
 assert.equal((await send("master-records/own","admin","PATCH",{title:"patched"})).status,200);
 assert.equal(sql.prepare("SELECT title FROM master_records WHERE id='own'").get().title,"patched");
});

test("actual Worker scheduled hook leaves SLA and shipment jobs independent",async t=>{
 const {db,sql}=fixture(t);
 sql.exec(readFileSync(new URL("../schema.sql",import.meta.url),"utf8"));
 sql.exec(readFileSync(new URL("../migrations/202612220003_report_email_schedules.sql",import.meta.url),"utf8"));
 sql.exec(readFileSync(new URL("../migrations/202612230001_report_email_schedule_archive.sql",import.meta.url),"utf8"));
 sql.prepare("INSERT INTO support_tickets(id,client_id,title,description,status,escalation_state,sla_due_at,created_by_user_id) VALUES ('sla','synthetic','test','test','open','normal','2020-01-01','qa')").run();
 const stages=[],waits=[];
 await worker.scheduled({scheduledTime:1,cron:"*/5 * * * *"},{DB:db,stage(name){stages.push(name);if(name==="billing"){const e=Error("synthetic stage failure");e.stack="synthetic stage failure";throw e;}}},{waitUntil(p){waits.push(p);}});
 const results=await Promise.allSettled(waits);
 assert.deepEqual(results.map(r=>r.status),["fulfilled","rejected","fulfilled"]);
 assert.deepEqual(stages,["retry","references","billing"]);
 assert.equal(sql.prepare("SELECT escalation_state FROM support_tickets WHERE id='sla'").get().escalation_state,"overdue");
 assert.deepEqual((await readScheduledJobs(db)).map(r=>r.last_status),["succeeded","failed","succeeded"]);
 const next=[];
 await worker.scheduled({scheduledTime:2,cron:"*/5 * * * *"},{DB:db,stage(name){next.push(name);}},{waitUntil(p){waits.push(p);}});
 await Promise.all(waits.slice(3));
 assert.deepEqual(next,["retry","references","billing","weights","tracking","pickup","pickup-links"]);
 assert.deepEqual((await readScheduledJobs(db)).map(r=>r.last_status),["succeeded","succeeded","succeeded"]);
});

test("disabled configuration draft validation is enforced at the actual Worker API",async t=>{
 const {send,sql}=getWorker(t);
 const valid={id:"draft-one",kind:"ops.draft.workflow",title:"Review SLA timing",detail:"Disabled proposal",status:"draft",client_id:null,payload:{version:1,target:"ticket-sla",proposal:"Discuss the current 24-hour SLA",enabled:false}};
 assert.equal((await send("master-records","admin","POST",{...valid,client_id:"a"})).status,403);
 assert.equal((await send("master-records?kind=ops.draft.workflow","admin")).status,403);
 assert.equal((await send("master-records","system","POST",valid)).status,200);
 const data=(await(await send("master-records?kind=ops.draft.workflow","system")).json()).data;
 assert.equal(data.length,1);assert.equal(JSON.parse(data[0].payload_json).enabled,false);
 for(const invalid of [{...valid,payload:{...valid.payload,enabled:true}},{...valid,payload:{...valid.payload,target:"email"}},{...valid,payload:{...valid.payload,extra:"ignored"}},{...valid,status:"active"},{...valid,client_id:"a"},{...valid,kind:"ops.draft.unrecognized"},{...valid,title:"  "},{...valid,payload:{...valid.payload,proposal:"password=syntheticsecret"}},{...valid,payload:{...valid.payload,proposal:"a".repeat(501)}}]){
   assert.equal((await send("master-records","system","POST",invalid)).status,400);
 }
 assert.equal((await send("master-records/draft-one","system","PATCH",{status:"active"})).status,400);
 assert.equal((await send("master-records","system","POST",{...valid,id:"global"})).status,404);
 assert.equal((await send("master-records","system","POST",{...valid,kind:"ops.draft.channels",payload:{...valid.payload,target:"email"}})).status,404);
 assert.equal((await send("master-records","system","POST",{...valid,kind:"crm.note"})).status,404);
 assert.equal((await send("master-records","system","POST",{...valid,status:"archived"})).status,200);
 assert.equal(sql.prepare("SELECT status FROM master_records WHERE id='draft-one'").get().status,"archived");
});

test("only email is accepted for future automated channel configuration", async t=>{
 const {send,sql}=getWorker(t);
 const payload={id:"email-draft",kind:"ops.draft.channels",title:"Report email setup",detail:"Disabled proposal",status:"draft",client_id:null,payload:{version:1,target:"email",proposal:"Review authorized recipient and sender",enabled:false}};
 assert.equal((await send("master-records","system","POST",payload)).status,200);
 for(const target of ["sms","whatsapp","download","SMS","WhatsApp"]){ assert.equal((await send("master-records","system","POST",{...payload,id:"disallowed-"+target,payload:{...payload.payload,target}})).status,400); }
 const insert=sql.prepare("INSERT INTO master_records(id,kind,client_id,title,status,payload_json) VALUES (?, 'ops.draft.channels', NULL, 'Retired historical draft','draft',?)");
 for(const target of ["sms","whatsapp"]){
  const id="legacy-"+target; const previous=JSON.stringify({...payload.payload,target});insert.run(id,previous);
  assert.equal((await send("master-records","system","POST",{...payload,id})).status,404);
  assert.equal(sql.prepare("SELECT payload_json FROM master_records WHERE id=?").get(id).payload_json,previous);
 }
 insert.run("malformed-legacy","not-json");
 assert.equal((await send("master-records","system","POST",{...payload,id:"malformed-legacy"})).status,404);
 assert.equal((await send("master-records","system","POST",{...payload,title:"Updated email draft"})).status,200);
});
