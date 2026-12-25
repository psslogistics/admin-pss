import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createNotificationReadRequests, markDisplayedNotifications, parseNotificationPage, NOTIFICATION_PAGE_SIZE } from "../../lib/employee-notifications.ts";

const source=new URL("../src/index.ts",import.meta.url);
const adapter=`
authenticate=async request=>{
 const role=request.headers.get("Authorization")?.slice(7);
 if(role==="client")return {kind:"user",userId:"client",clientId:"a",clientIds:new Set(["a"]),roles:new Set(["client"]),audience:"client",system:false,scopes:new Set(),permissions:new Set()};
 if(role==="api")return {kind:"api",clientId:"a",clientIds:new Set(["a"]),roles:new Set(),audience:"client",system:false,scopes:new Set(["notifications.read"]),permissions:new Set()};
 const noClients=role==="zero"||role==="denied";
 return {kind:"user",userId:"employee",clientIds:new Set(noClients?[]:["a"]),roles:new Set(["employee"]),audience:"employee",system:false,scopes:new Set(),permissions:new Set(role==="denied"?[]:["admin.notifications.view"])};
};
ensureShipmentInvoiceReferenceSchema=async()=>{};ensureWalletShipmentLinkSchema=async()=>{};rateLimited=async()=>false;supabaseGet=async()=>[];
`;
const bundle=await build({stdin:{contents:await readFile(source,"utf8")+adapter,resolveDir:fileURLToPath(new URL(".",source)),loader:"ts"},write:false,bundle:true,platform:"node",format:"esm"});
const {default:worker}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const schema=(await Promise.all(["schema.sql","client-preferences.sql"].map(file=>readFile(new URL("../"+file,import.meta.url),"utf8")))).join("\n");

function fixture(){
 const sql=new DatabaseSync(":memory:");sql.exec(schema);
 const add=sql.prepare("INSERT INTO notifications(id,recipient_user_id,client_id,shipment_id,category,title,message,is_read,created_at) VALUES (?,?,?,?,?,'Synthetic','Fixture',0,'2026-12-24 00:00:00')");
 for(let i=0;i<53;i++)add.run("own-"+String(i).padStart(2,"0"),"employee",null,null,"Operations");
 for(let i=0;i<52;i++)add.run("assigned-"+String(i).padStart(2,"0"),"client","a",null,"Operations");
 add.run("other-personal","other",null,null,"Operations");
 add.run("other-client","other","b",null,"Operations");
 add.run("empty-recipient-foreign","","b",null,"Operations");
 add.run("own-direct-unassigned","employee","b",null,"Operations");
 add.run("billing-pref-hidden","client","a",null,"Billing");
 sql.prepare("INSERT INTO shipments(id,client_id,is_test) VALUES('synthetic-shipment','a',1)").run();
 add.run("test-shipment","client","a","synthetic-shipment","Operations");
 sql.prepare("INSERT INTO client_preferences(client_id,preferences_json) VALUES('a','{\"notifications\":{\"finance\":false}}')").run();
 const prep=(query,args=[])=>({bind:(...next)=>prep(query,next),all:()=>({results:sql.prepare(query).all(...args)}),first:()=>sql.prepare(query).get(...args)??null,run:()=>({success:true,meta:{changes:sql.prepare(query).run(...args).changes}}),execute:()=>/^SELECT/i.test(query.trim())?{results:sql.prepare(query).all(...args)}:{success:true,meta:{changes:sql.prepare(query).run(...args).changes}}});
 let onBatch=null;
 const env={DB:{prepare:prep,batch:async rows=>{if(onBatch){const hook=onBatch;onBatch=null;hook()}sql.exec("BEGIN");try{const result=rows.map(r=>r.execute());sql.exec("COMMIT");return result}catch(error){sql.exec("ROLLBACK");throw error;}}},ENVIRONMENT:"staging"};
 const req=async(path,role="employee",method="GET",body,key="fixture-key")=>{
  const response=await worker.fetch(new Request("https://isolated.test/v1"+path,{method,headers:{Authorization:"Bearer "+role,"Content-Type":"application/json","Idempotency-Key":key},body:body?JSON.stringify(body):undefined}),env,{waitUntil(){}});
  return {status:response.status,body:await response.json()};
 };
 return {sql,req,beforeBatch:fn=>onBatch=fn};
}

test("zero-assignment staff sees only exact direct recipient and summary/overview agree",async()=>{
 const{sql,req}=fixture();try{
  const direct=await req("/notifications","zero");assert.equal(direct.status,200);assert.equal(direct.body.data.length,54);assert.ok(direct.body.data.every(row=>row.recipient_user_id==="employee"));assert.ok(direct.body.data.some(row=>row.id==="own-direct-unassigned"));
  const first=await req("/notifications?limit=50&offset=0","zero");const a=parseNotificationPage(first.body,0,"employee",[]);
  const second=await req("/notifications?limit=50&offset=50","zero");const b=parseNotificationPage(second.body,50,"employee",[]);
  assert.equal(a.total,54);assert.equal(a.rows.length,50);assert.equal(b.rows.length,4);assert.equal(b.hasMore,false);assert.equal(new Set([...a.rows,...b.rows].map(x=>x.id)).size,54);
  const summary=await req("/dashboard/summary?collections=notifications","zero");assert.equal(summary.status,200);assert.deepEqual(summary.body.data.notifications.map(r=>r.id).sort(),direct.body.data.map(r=>r.id).sort());
  const overview=await req("/dashboard/summary?view=overview&collections=notifications","zero");assert.equal(overview.status,200);assert.equal(overview.body.data.unread_notification_count,54);
  const denied=await req("/notifications","denied");assert.equal(denied.status,403);
 }finally{sql.close()}
});
test("legacy 100 cap, paginated register stable and scoped, client preferences/test isolation preserved",async()=>{
 const{sql,req}=fixture();try{
  const legacy=await req("/notifications");assert.equal(legacy.body.data.length,100);assert.equal(legacy.body.pagination,undefined);
  const rows=[];
  for(let offset=0;;){const response=await req(`/notifications?offset=${offset}&limit=50`);assert.equal(response.status,200);const page=parseNotificationPage(response.body,offset,"employee",["a"]);assert.equal(page.total,108);rows.push(...page.rows);if(!page.hasMore)break;offset=page.nextOffset}
  assert.equal(rows.length,108);assert.equal(new Set(rows.map(r=>r.id)).size,108);assert.ok(!rows.some(r=>["other-personal","other-client","empty-recipient-foreign"].includes(r.id)));
  for(const role of ["client","api"]){const r=await req("/notifications?limit=100&offset=0",role);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.pagination.total,52);assert.ok(r.body.data.every(row=>row.client_id==="a"));assert.ok(!r.body.data.some(row=>["test-shipment","billing-pref-hidden"].includes(row.id)))}
  for(const query of ["limit=101","limit=0","offset=-1","offset=100001","offset=x"])assert.equal((await req("/notifications?"+query)).status,400);
 }finally{sql.close()}
});
test("mark exact own direct and assigned rows, deny foreign and no permission, idempotent concurrency and changed payload",async()=>{
 const{sql,req,beforeBatch}=fixture();try{
  const patch=(id,role,key,is_read=true)=>req("/notifications/"+id,role,"PATCH",{is_read},key);
  const replies=await Promise.all(Array.from({length:8},()=>patch("own-00","zero","mark-same")));
  assert.ok(replies.every(x=>x.status===200),JSON.stringify(replies.map(x=>x.status)));assert.ok(replies.every(x=>JSON.stringify(x)===JSON.stringify(replies[0])));
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM idempotency_keys WHERE endpoint='PATCH /v1/notifications/own-00'").get().n,1);
  assert.equal((await patch("own-00","zero","mark-same",false)).status,409);
  assert.equal((await patch("other-client","zero","denied")).status,404);
  assert.equal((await patch("assigned-00","zero","no-assignment")).status,404);
  assert.equal((await patch("own-01","denied","denied-scope")).status,403);
  assert.equal((await patch("assigned-00","employee","assigned")).status,200);
  assert.equal((await patch("own-direct-unassigned","zero","direct")).status,200);
  beforeBatch(()=>sql.prepare("UPDATE notifications SET recipient_user_id='another' WHERE id='own-02'").run());
  assert.equal((await patch("own-02","zero","race")).status,404);
  assert.equal(sql.prepare("SELECT is_read FROM notifications WHERE id='own-02'").get().is_read,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM idempotency_keys WHERE idempotency_key='race'").get().n,0);
  assert.equal(sql.prepare("SELECT is_read FROM notifications WHERE id='other-client'").get().is_read,0);
 }finally{sql.close()}
});
test("atomic status update failure retains no idempotent success; same key can safely retry",async()=>{
 const{sql,req}=fixture();try{
  sql.exec("CREATE TRIGGER synthetic_fail BEFORE UPDATE ON notifications WHEN NEW.id='own-03' BEGIN SELECT RAISE(ABORT,'synthetic failed update'); END");
  const mark=()=>req("/notifications/own-03","zero","PATCH",{is_read:true},"retry");
  assert.equal((await mark()).status,500);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM idempotency_keys WHERE idempotency_key='retry'").get().n,0);
  assert.equal(sql.prepare("SELECT is_read FROM notifications WHERE id='own-03'").get().is_read,0);
  sql.exec("DROP TRIGGER synthetic_fail");assert.equal((await mark()).status,200);
 }finally{sql.close()}
});
test("UI parser fails closed on scope, stale pages, duplicates and count inconsistency",()=>{
 const row={id:"a",recipient_user_id:"employee",client_id:null,title:"Fixture",message:"Synthetic",is_read:0};
 const response={ok:true,data:[row],pagination:{offset:0,limit:50,total:1,next_offset:1,has_more:false}};
 assert.equal(parseNotificationPage(response,0,"employee",[]).rows[0].read,false);
 for(const bad of [{...response,stale_data:true},{...response,pagination:undefined},{...response,data:[{...row,recipient_user_id:"foreign"}]},{...response,data:[row,row],pagination:{...response.pagination,total:2,next_offset:2}},{...response,pagination:{...response.pagination,total:2}}])assert.throws(()=>parseNotificationPage(bad,0,"employee",[]),/verified|scope/);
});
test("actual display mark helper verifies partial failures and retry keys; no unauthorized ids or misreported success",async()=>{
 let next=0;const confirm=createNotificationReadRequests(()=>String(++next));
 const keys=[];const ids=["a","b","c","d","e"];
 let active=0,maxActive=0;
 const mark=async id=>{active++;maxActive=Math.max(maxActive,active);try{await confirm("emp",id,async key=>{keys.push([id,key]); if(id==="b")throw new Error("lost response");if(id==="c")return{ok:true,data:{id:"wrong",is_read:true}};return{ok:true,data:{id,is_read:true}}});return{}}catch{return{error:"unconfirmed"}}finally{active--}};
 const first=await markDisplayedNotifications(ids,mark);
 assert.deepEqual(first,{confirmedIds:["a","d","e"],failedIds:["b","c"]});assert.ok(maxActive<=4);
 const oldKeys=Object.fromEntries(keys);
 const retry=await markDisplayedNotifications(first.failedIds,async id=>{await confirm("emp",id,async key=>{assert.equal(key,oldKeys[id]);return{ok:true,data:{id,is_read:true}}});return{}});
 assert.deepEqual(retry,{confirmedIds:["b","c"],failedIds:[]});
 await confirm("emp","a",async key=>{assert.notEqual(key,oldKeys.a);return{ok:true,data:{id:"a",is_read:true}}});
 await confirm("different employee","b",async key=>{assert.notEqual(key,oldKeys.b);return{ok:true,data:{id:"b",is_read:true}}});
 await assert.rejects(markDisplayedNotifications(Array.from({length:NOTIFICATION_PAGE_SIZE+1},(_,i)=>String(i)),mark),/valid displayed/);
});

test("lightweight unread count uses exact legacy and paginated visibility without returning message bodies",async()=>{
 const{sql,req}=fixture();try{
   for(const [role,count] of [["zero",54],["employee",108],["client",52],["api",52]]){
     const r=await req("/notifications?view=unread_count",role);
     assert.equal(r.status,200,JSON.stringify(r.body));
     assert.deepEqual(r.body.data,{unread_notification_count:count});
     assert.equal(r.body.pagination,undefined);
   }
   sql.prepare("UPDATE notifications SET is_read=1 WHERE id='own-01'").run();
   assert.deepEqual((await req("/notifications?view=unread_count","zero")).body.data,{unread_notification_count:53});
   assert.equal((await req("/notifications?view=unread_count","denied")).status,403);
 }finally{sql.close()}
});
