import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { summaryCollectionsForPath, ticketStatus, ticketPriority, ticketSla, dueDateInput, recordedShipmentWeight, validScheduleTimezone } from "../../lib/employee-workspace-state.ts";

test("each route requests its actual operational collections, including settings and client detail tickets", () => {
  assert.equal(summaryCollectionsForPath("/dashboard/reports"), "notifications,preferences");
  assert.match(summaryCollectionsForPath("/dashboard/support"), /tickets/);
  assert.match(summaryCollectionsForPath("/dashboard/myTasks"), /tasks/);
  assert.match(summaryCollectionsForPath("/dashboard/settings"), /preferences/);
  assert.match(summaryCollectionsForPath("/dashboard/myClients/42"), /tickets/);
});
test("support status follows persisted vocabulary and elapsed SLA", () => {
  assert.equal(ticketStatus("in_progress"), "In progress"); assert.equal(ticketStatus("waiting_for_client"), "Waiting");
  assert.equal(ticketStatus("resolved"), "Resolved"); assert.equal(ticketStatus("escalated"), "Escalated"); assert.equal(ticketPriority("urgent"), "Urgent");
  const createdAt = "2026-12-20T00:00:00Z", now = Date.parse("2026-12-21T01:00:00Z");
  assert.equal(ticketSla({ createdAt,status:"Open" },now).state,"Escalated"); assert.equal(ticketSla({ createdAt,status:"Resolved" },now).label,"Resolved");
});
test("dates, recorded weight and timezone never invent a minimum or use free-form invalid values", () => {
  assert.equal(dueDateInput("2026-12-20T20:00:00Z"), "2026-12-21"); assert.equal(dueDateInput("Due today"), "");
  assert.equal(recordedShipmentWeight({ total_weight_kg:3 }),3); assert.equal(recordedShipmentWeight({total_weight_kg:25,weight_override_kg:12}),12); assert.equal(recordedShipmentWeight({}),null);
  assert.equal(validScheduleTimezone("Asia/Kolkata"),true); assert.equal(validScheduleTimezone("nonsense"),false);
});

const source = new URL("../src/index.ts", import.meta.url);
const adapter = `
authenticate = async (request) => {
  const role = request.headers.get("Authorization")?.slice(7);
  return { kind:"user", userId:"worker-1", clientIds:new Set(role === "none" ? [] : ["a","b"]), roles:new Set(["employee"]), system:false, audience:"employee", permissions:new Set(role === "no-read" ? [] : ["admin.shipments.assigned.view", "admin.shipments.sensitive.view", "admin.tasks.view", "admin.tasks.edit", "admin.tickets.view"]), scopes:new Set() };
};
ensureShipmentInvoiceReferenceSchema = async () => {}; ensureWalletShipmentLinkSchema = async () => {}; rateLimited = async () => false; supabaseGet = async () => [];
`;
const bundle = await build({ stdin:{contents:await readFile(source,"utf8")+adapter,resolveDir:fileURLToPath(new URL(".",source)),loader:"ts"},write:false,bundle:true,platform:"node",format:"esm" });
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
function fixture(){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE shipments(id,pss_reference,order_id,invoice_reference,client_id,tracking_number,lr_number,master_awb,status,provider,origin,destination,total_weight_kg,weight_override_kg,weight_source,weight_updated_at,pieces,edd,delivered_at,created_at,updated_at,dimensions_json,provider_reference,consignee,is_test);
 CREATE TABLE tasks(id,client_id,shipment_id,status,priority,due_at,assigned_to_user_id,title,description,updated_at);
 CREATE TABLE support_tickets(id,client_id);
 INSERT INTO support_tickets VALUES('ticket','a');
 INSERT INTO tasks VALUES('personal','',NULL,'pending','medium',NULL,'worker-2','Private','',NULL),('private',NULL,NULL,'pending','medium',NULL,'worker-2','Private','',NULL),('own',NULL,NULL,'pending','medium',NULL,'worker-1','Own','',NULL),('foreign','c',NULL,'pending','medium',NULL,'worker-1','Revoked client','',NULL),('linked','a','shipment','pending','medium',NULL,'worker-1','Linked','',NULL),('movable','a',NULL,'pending','medium',NULL,'worker-1','Movable','',NULL);`);
 const insert=sql.prepare("INSERT INTO shipments(id,pss_reference,client_id,status,origin,destination,total_weight_kg,created_at,is_test) VALUES(?,?,?,?,?,?,?,?,0)");
 for(let i=0;i<55;i++)insert.run('a'+i,'PSS-A'+i,'a',i===0?'delivered':'booked','Delhi','Noida',1+i,'2026-12-20');
 insert.run('b','PSS-B','b','booked','Jaipur','Delhi',2,'2026-12-20'); insert.run('c','PSS-C','c','booked','Nagpur','Delhi',3,'2026-12-20');
 const prep=(query,args=[])=>({bind:(...next)=>prep(query,next),all:()=>({results:sql.prepare(query).all(...args)}),first:()=>sql.prepare(query).get(...args)??null,run:()=>({success:true,meta:{changes:sql.prepare(query).run(...args).changes}})});
 const env={DB:{prepare:prep,batch:async stmts=>Promise.all(stmts.map(s=>s.all()))},ENVIRONMENT:"staging"};
 const req=async(path,role="employee",method="GET",payload)=>{
  const response=await worker.fetch(new Request("https://isolated.test/v1"+path,{method,headers:{Authorization:"Bearer "+role,"Content-Type":"application/json","Idempotency-Key":"fixture-only"},body:payload?JSON.stringify(payload):undefined}),env,{waitUntil(){}});return {status:response.status,body:await response.json()};
 };
 return{sql,req};
}
test("register paging/search/sort operates over all authorized rows and rejects foreign filters",async()=>{
 const{sql,req}=fixture();try{
 const first=await req("/shipments?view=register&client_id=a&sort=weight&direction=asc"); assert.equal(first.status,200,JSON.stringify(first.body)); assert.equal(first.body.applied_register_filters,true); assert.equal(first.body.pagination.total,55); assert.equal(first.body.data.length,50); assert.equal(first.body.data[0].id,"a0"); assert.equal(first.body.pagination.has_more,true);
 const second=await req("/shipments?view=register&client_id=a&sort=weight&direction=asc&offset=50"); assert.equal(second.status,200); assert.equal(second.body.data.length,5); assert.equal(second.body.data[0].id,"a50"); assert.equal(second.body.pagination.has_more,false);
 const city=await req("/shipments?view=register&search=Jaipur");assert.equal(city.status,200);assert.equal(city.body.pagination.total,1);assert.deepEqual(city.body.data.map(r=>r.id),["b"]);
 const status=await req("/shipments?view=register&client_id=a&status=delivered");assert.equal(status.status,200);assert.equal(status.body.pagination.total,1);assert.equal(status.body.data[0].id,"a0");
 const invalidSort=await req("/shipments?view=register&sort=__proto__");assert.equal(invalidSort.status,200);
 assert.equal((await req("/shipments?view=register&client_id=c")).status,403);assert.equal((await req("/shipments?view=register","no-read")).status,403);
 }finally{sql.close();}
});
test("private or revoked-client tasks cannot be read or edited; linked task cannot move clients",async()=>{
 const {sql,req}=fixture();try{
 const result=await req("/tasks");assert.equal(result.status,200);assert.deepEqual(result.body.data.map(r=>r.id).sort(),["linked","movable","own"]);
 const none=await req("/tasks","none");assert.equal(none.status,200);assert.deepEqual(none.body.data.map(r=>r.id),["own"]);
 for(const id of ["private","foreign"])assert.equal((await req("/tasks/"+id,"employee","PATCH",{title:"Does not change"})).status,404);
 assert.equal((await req("/tasks/linked","employee","PATCH",{client_id:"b"})).status,400);
 assert.equal((await req("/tasks/movable","employee","PATCH",{client_id:"b"})).status,403);
 const ticket=await req("/tickets/ticket","employee","PATCH",{status:"waiting_for_client"}); assert.equal(ticket.status,403);assert.equal(sql.prepare("SELECT title FROM tasks WHERE id='private'").get().title,"Private");
 }finally{sql.close();}
});

test("task pagination is stable, tenant scoped and backwards compatible",async()=>{
 const{sql,req}=fixture();try{
 const insert=sql.prepare("INSERT INTO tasks VALUES(?, ?,NULL,'pending','medium','2026-12-22','worker-1','Task','',NULL)");
 for(let i=0;i<103;i++)insert.run("task-"+String(i).padStart(3,"0"),"a");
 insert.run("task-foreign","c");
 const legacy=await req("/tasks");assert.equal(legacy.status,200);assert.equal(legacy.body.data.length,100);assert.equal(legacy.body.pagination,undefined);
 const first=await req("/tasks?limit=100&offset=0");assert.equal(first.status,200);assert.equal(first.body.pagination.total,106);assert.equal(first.body.pagination.has_more,true);assert.equal(first.body.pagination.next_offset,100);
 const next=await req("/tasks?limit=100&offset=100");assert.equal(next.status,200);assert.equal(next.body.data.length,6);assert.equal(next.body.pagination.has_more,false);
 const ids=[...first.body.data,...next.body.data].map(r=>r.id);assert.equal(new Set(ids).size,106);assert.ok(!ids.includes("task-foreign"));
 const empty=await req("/tasks?limit=100&offset=0","none");assert.equal(empty.body.pagination.total,1);assert.equal(empty.body.data[0].id,"own");
 for(const path of ["/tasks?limit=0","/tasks?limit=101","/tasks?offset=-1","/tasks?offset=1.1","/tasks?limit=not-number","/tasks?offset=100001"])assert.equal((await req(path)).status,400);
 assert.equal((await req("/tasks?limit=100&offset=0","no-read")).status,403);
 }finally{sql.close();}
});
