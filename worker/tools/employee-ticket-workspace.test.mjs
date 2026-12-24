import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { fetchEmployeeTicketPages, fetchEmployeeTicketMessagePages } from "../../lib/employee-task-pagination.ts";
import { ticketSla } from "../../lib/employee-workspace-state.ts";
import { createTicketSubmission } from "../../lib/ticket-submission.ts";

const source=new URL("../src/index.ts",import.meta.url);
const adapter=`
authenticate=async request=>{
  const role=request.headers.get("Authorization")?.slice(7);
  if (role === "client" || role==="foreign") return {kind:"user",userId:role,clientIds:new Set([role==="client"?"a":"b"]),roles:new Set(["client"]),audience:"client",system:false,scopes:new Set(),permissions:new Set()};
  if (role==="api") return {kind:"api",clientId:"a",clientIds:new Set(["a"]),roles:new Set(),audience:"client",system:false,scopes:new Set(["tickets.read","tickets.create"]),permissions:new Set()};
  return {kind:"user",userId:"employee",clientIds:new Set(["a"]),roles:new Set(["employee"]),audience:"employee",system:false,scopes:new Set(),permissions:new Set(role==="denied"?[]:["admin.support.view","admin.tickets.reply"])};
};
ensureShipmentInvoiceReferenceSchema=async()=>{};ensureWalletShipmentLinkSchema=async()=>{};rateLimited=async()=>false;supabaseGet=async()=>[];
`;
const bundle=await build({stdin:{contents:await readFile(source,"utf8")+adapter,resolveDir:fileURLToPath(new URL(".",source)),loader:"ts"},write:false,bundle:true,platform:"node",format:"esm"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const schema=await readFile(new URL("../schema.sql",import.meta.url),"utf8");
function fixture(){
 const sql=new DatabaseSync(":memory:");sql.exec(schema);
 const insert=sql.prepare("INSERT INTO support_tickets(id,client_id,title,description,created_by_user_id,priority,status,sla_due_at,created_at,updated_at) VALUES (?,?,'Synthetic','Fixture','fixture','urgent',?,'2026-12-24 10:00:00','2026-12-24 06:00:00','2026-12-24 06:00:00')");
 for(let i=0;i<103;i++)insert.run("ticket-"+String(i).padStart(3,"0"),"a","open");
 insert.run("foreign","b","open");insert.run("closed","a","closed");insert.run("resolved","a","resolved");
 const addMessage=sql.prepare("INSERT INTO support_messages(id,ticket_id,author_user_id,body,created_at) VALUES (?,'ticket-000','fixture','Synthetic message','2026-12-24 06:00:00')");
 for(let i=0;i<601;i++)addMessage.run("message-"+String(i).padStart(3,"0"));
 const prep=(query,args=[])=>({bind:(...next)=>prep(query,next),all:()=>({results:sql.prepare(query).all(...args)}),first:()=>sql.prepare(query).get(...args)??null,run:()=>({success:true,meta:{changes:sql.prepare(query).run(...args).changes}}),execute:()=>/^SELECT/i.test(query.trim())?{results:sql.prepare(query).all(...args)}:{success:true,meta:{changes:sql.prepare(query).run(...args).changes}}});
 let beforeReplyBatch=null;
 const env={DB:{prepare:prep,batch:async rows=>{if(beforeReplyBatch){const hook=beforeReplyBatch;beforeReplyBatch=null;hook()}sql.exec("BEGIN");try{const result=rows.map(r=>r.execute());sql.exec("COMMIT");return result}catch(error){sql.exec("ROLLBACK");throw error;}}},ENVIRONMENT:"staging"};
 const req=async(path,role="employee",method="GET",body,key="fixture-key")=>{
  const response=await worker.fetch(new Request("https://isolated.test/v1"+path,{method,headers:{Authorization:"Bearer "+role,"Content-Type":"application/json","Idempotency-Key":key},body:body?JSON.stringify(body):undefined}),env,{waitUntil(){}});
  return{status:response.status,body:await response.json()};
 };
 return {sql,req,closeDuringBatch:fn=>{beforeReplyBatch=fn}};
}
test("real Worker scoped ticket register exposes all 105 assigned rows over deterministic pages",async()=>{
 const{sql,req}=fixture();try{
  const result=await fetchEmployeeTicketPages(async(offset,limit)=>{const r=await req(`/tickets?offset=${offset}&limit=${limit}`);assert.equal(r.status,200,JSON.stringify(r.body));return r.body});
  assert.equal(result.rows.length,105);assert.equal(new Set(result.rows.map(r=>r.id)).size,105);assert.equal(result.coverage.status,"complete");assert.ok(result.rows.every(r=>r.client_id==="a"));assert.equal(result.rows[102].id,"ticket-102");
  assert.equal(result.rows[0].sla_due_at,"2026-12-24 10:00:00");assert.equal((await req("/tickets","denied")).status,403);
 }finally{sql.close()}
});
test("actual thread endpoint retains legacy 500 and supports latest-first 601-message paging, scoped and bounded",async()=>{
 const{sql,req}=fixture();try{
  const url="/tickets/ticket-000/messages";
  const legacy=await req(url);assert.equal(legacy.status,200);assert.equal(legacy.body.data.length,500);assert.equal(legacy.body.pagination,undefined);
  const result=await fetchEmployeeTicketMessagePages(async(offset,limit)=>{const r=await req(`${url}?offset=${offset}&limit=${limit}`);assert.equal(r.status,200,JSON.stringify(r.body));return r.body});
  assert.equal(result.rows.length,601);assert.equal(result.rows[0].id,"message-600");assert.equal(result.rows.at(-1).id,"message-000");assert.ok(result.rows.every(r=>r.ticket_id==="ticket-000"));
  assert.equal((await req(url+"?limit=100","foreign")).status,404);assert.equal((await req(url+"?limit=100","denied")).status,403);
  for(const query of ["limit=0","limit=101","limit=1.5","offset=-1","offset=100001","offset=x"])assert.equal((await req(url+"?"+query)).status,400);
 }finally{sql.close()}
});
test("actual client reply blocks closed/resolved and concurrent closure, preserves successful replay and staff/API semantics",async()=>{
 const{sql,req,closeDuringBatch}=fixture();try{
  const post=(ticket,role,key,message="Synthetic reply")=>req("/tickets/"+ticket+"/messages",role,"POST",{message},key);
  const saved=await post("ticket-001","client","accepted");assert.equal(saved.status,201,JSON.stringify(saved.body));
  sql.prepare("UPDATE support_tickets SET status='closed' WHERE id='ticket-001'").run();
  assert.deepEqual(await post("ticket-001","client","accepted"),saved);
  const changed=await post("ticket-001","client","accepted","Different");assert.equal(changed.status,409);
  for(const id of ["closed","resolved","ticket-001"]){const blocked=await post(id,"client","new-"+id);assert.equal(blocked.status,409,JSON.stringify(blocked.body));assert.equal(blocked.body.error.code,"TICKET_CLOSED")}
  closeDuringBatch(()=>sql.prepare("UPDATE support_tickets SET status='closed' WHERE id='ticket-002'").run());
  assert.equal((await post("ticket-002","client","race")).status,409);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM idempotency_keys WHERE idempotency_key IN ('race','new-closed','new-resolved','new-ticket-001')").get().n,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id='ticket-002'").get().n,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id='ticket-001'").get().n,1);
  assert.equal((await post("closed","employee","staff")).status,201);
  assert.equal((await post("closed","api","issued-api")).status,201);
  assert.equal((await post("closed","foreign","foreign")).status,404);
  assert.equal((await post("closed","denied","denied")).status,403);
 }finally{sql.close()}
});
test("actual SLA deadline and escalation state control urgent/high labels independent of local timezone",()=>{
 const base={createdAt:"2026-12-24 04:00:00",status:"Open",priority:"Urgent",slaDueAt:"2026-12-24 08:00:00"};
 assert.deepEqual(ticketSla(base,Date.parse("2026-12-24T07:30:00Z")),{state:"Due soon",label:"0h 30m remaining"});
 assert.equal(ticketSla(base,Date.parse("2026-12-24T09:00:00Z")).state,"Escalated");
 assert.equal(ticketSla({...base,status:"Resolved",escalationState:"overdue"},0).label,"Resolved");
 assert.equal(ticketSla({...base,slaDueAt:"2026-12-24T10:00:00+05:30"},Date.parse("2026-12-24T05:00:00Z")).state,"Escalated");
 assert.equal(ticketSla({...base,slaDueAt:null}).label,"SLA date unavailable");
 assert.equal(ticketSla({...base,slaDueAt:undefined,priority:"High"},Date.parse("2026-12-24T09:00:00Z")).label,"3h 0m remaining");
 assert.equal(ticketSla({...base,escalationState:"overdue"},0).state,"Escalated");
});
test("ticket and message pagination rejects changed totals, duplicates and stale pages, explicitly caps 2k",async()=>{
 const page=(offset,limit,total)=>({data:Array.from({length:Math.min(limit,total-offset)},(_,i)=>({id:"id"+(offset+i)})),pagination:{offset,limit,total,next_offset:Math.min(offset+limit,total),has_more:offset+limit<total}});
 for(const fetchPages of [fetchEmployeeTicketPages,fetchEmployeeTicketMessagePages]){
  await assert.rejects(fetchPages(async(o,l)=>page(o,l,o?103:104)),/incomplete pagination/);
  await assert.rejects(fetchPages(async(o,l)=>{const p=page(o,l,104);if(o)p.data[0].id="id0";return p}),/changed while loading/);
  await assert.rejects(fetchPages(async(o,l)=>({...page(o,l,1),stale_data:true})),/incomplete pagination/);
  const capped=await fetchPages(async(o,l)=>page(o,l,2001));assert.equal(capped.coverage.status,"limited");assert.equal(capped.rows.length,2000);
 }
});
test("reply retry signature separates employee, ticket and text; lost response reuses key, success releases key",()=>{
 let count=0;
 const submission=createTicketSubmission(()=>String(++count));
 const a=JSON.stringify(["emp","ticket-1","reply"]),b=JSON.stringify(["emp","ticket-2","reply"]),c=JSON.stringify(["other","ticket-1","reply"]);
 assert.equal(submission.begin(a),"1");assert.equal(submission.begin(b),null);submission.finish(a,false);
 assert.equal(submission.begin(b),"2");submission.finish(b,true);assert.equal(submission.begin(c),"3");submission.finish(c,true);
 assert.equal(submission.begin(a),"1");submission.finish(a,true);assert.equal(submission.begin(a),"4");submission.finish(a,true);
});
