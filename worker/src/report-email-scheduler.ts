import { readBoundedRequestText } from "./bounded-request-body";
type Frequency = "daily" | "weekly" | "monthly";
export type ReportSchedule = {id:string;owner_user_id:string;client_id:string;recipient_email:string;frequency:Frequency;local_time:string;time_zone:string;state:"paused"|"active"|"needs_review";next_run_at:number|null;created_at:number;updated_at:number;archived_at:number|null;request_key:string};
type ReportActor = {kind:"api"|"user";userId?:string;system:boolean;roles:Set<string>;permissions:Set<string>;clientIds:Set<string>};
type EmailMessage = {from:string;to:string;subject:string;text:string;attachments:{content:Uint8Array;filename:string;type:"text/csv";disposition:"attachment"}[]};
export interface ReportEmailEnvironment {DB:D1Database;SUPABASE_URL?:string;SUPABASE_SERVICE_ROLE_KEY?:string;REPORT_EMAIL_ENABLED?:string;REPORT_EMAIL_SENDER?:string;REPORT_EMAIL_APPROVED_RECIPIENTS_JSON?:string;REPORT_EMAIL?:{send(message:EmailMessage):Promise<{messageId:string}>}};
const frequencies=new Set(["daily","weekly","monthly"]);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const requiredPermissions=["admin.reports.view","admin.reports.export","admin.reports.schedule"];
const exportColumns=["pss_reference","lr_number","master_awb","tracking_number","provider","origin","destination","status","total_weight_kg","pieces","created_at","edd","delivered_at","delay_days"];
const MAX_ROWS=5000, MAX_ATTACHMENT_BYTES=4*1024*1024, MAX_PER_OWNER_CLIENT=10;
const STALE_MS=15*60*1000;
function email(value:unknown){if(typeof value!=="string")return "";const normalized=value.trim().toLowerCase();return normalized.length<=254&&/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(normalized)&&!/[\r\n]/.test(normalized)?normalized:"";}
function formatter(timeZone:string){return new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});}
function parts(fmt:Intl.DateTimeFormat,at:number){const fields=Object.fromEntries(fmt.formatToParts(at).filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));return{year:fields.year,month:fields.month,day:fields.day,hour:fields.hour,minute:fields.minute};}
function wallTime(p:ReturnType<typeof parts>){return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);}
export function validReportTimezone(value:unknown):value is string{if(typeof value!=="string"||!value||value.length>64)return false;try{formatter(value);return true;}catch{return false;}}
// Monday-local weekly and first-of-month-local monthly schedules. Nonexistent DST wall times are skipped; a repeated wall time uses its first occurrence only.
export function nextReportOccurrence(frequency:Frequency,localTime:string,timeZone:string,after:number):number {
 if(!frequencies.has(frequency)||!timePattern.test(localTime)||!validReportTimezone(timeZone)||!Number.isFinite(after))throw Error("Invalid report schedule date");
 const fmt=formatter(timeZone),local=parts(fmt,after),[hour,minute]=localTime.split(":").map(Number);const base=Date.UTC(local.year,local.month-1,local.day);
 for(let day=0;day<64;day++){const date=new Date(base+day*86400000);if(frequency==="weekly"&&date.getUTCDay()!==1||frequency==="monthly"&&date.getUTCDate()!==1)continue;const target=Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate(),hour,minute), offsets=new Set<number>();
  for(const delta of [-86400000,-43200000,0,43200000,86400000]){const probe=target+delta;offsets.add(wallTime(parts(fmt,probe))-probe);}
  const matching=[...offsets].map(offset=>target-offset).filter(at=>wallTime(parts(fmt,at))===target).sort((a,b)=>a-b);if(matching.length&&matching[0]>after)return matching[0];
 }
 throw Error("No valid future report occurrence");
}
export function reportEmailConfig(env:ReportEmailEnvironment,clientId:string){let approved:string[]=[];try{const config=JSON.parse(env.REPORT_EMAIL_APPROVED_RECIPIENTS_JSON??"{}") as unknown;if(config&&typeof config==="object"&&!Array.isArray(config)&&Object.hasOwn(config,clientId)){const list=(config as Record<string,unknown>)[clientId];if(Array.isArray(list)&&list.length<=20&&list.every(item=>email(item)))approved=[...new Set(list.map(item=>email(item)))];}}catch{/* malformed allowlist fails closed */}const sender=email(env.REPORT_EMAIL_SENDER);const ready=env.REPORT_EMAIL_ENABLED==="true"&&Boolean(sender&&env.REPORT_EMAIL&&typeof env.REPORT_EMAIL.send==="function"&&env.SUPABASE_URL&&env.SUPABASE_SERVICE_ROLE_KEY&&approved.length);return{approved,sender,ready};}
export async function canDeliverEmployeeReport(env:ReportEmailEnvironment,owner:string,client:string){if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY||!uuid.test(owner)||!uuid.test(client))return false;try{const response=await fetch(`${env.SUPABASE_URL.replace(/\/$/,"")}/rest/v1/rpc/can_deliver_employee_report`,{method:"POST",signal:AbortSignal.timeout(10000),headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,"Content-Type":"application/json"},body:JSON.stringify({target_employee:owner,target_client:client})});return response.ok&&(await response.json())===true;}catch{return false;}}
function changes(result:D1Result<unknown>){return Number(result.meta?.changes??0);}
const columns="id,owner_user_id,client_id,recipient_email,frequency,local_time,time_zone,state,next_run_at,created_at,updated_at,archived_at";
const lookup=(env:ReportEmailEnvironment,id:string)=>env.DB.prepare(`SELECT ${columns},request_key FROM report_email_schedules WHERE id=?`).bind(id).first<ReportSchedule>();
function json(value:unknown,status:number,headers:HeadersInit){return new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...headers}});}
function fail(status:number,code:string,message:string,id:string,headers:HeadersInit){return json({ok:false,error:{code,message,user_safe_message:message,category:status===403?"permission":status>=500?"server":"request",request_id:id,retryable:false,stale_data:false}},status,headers);}
function actorAllowed(actor:ReportActor,client:string){return actor.kind==="user"&&Boolean(actor.userId)&&(actor.system||(actor.roles.has("employee")&&actor.clientIds.has(client)&&requiredPermissions.every(permission=>actor.permissions.has(permission))));}
function safeSchedule(row:ReportSchedule){const {request_key:_key,...safe}=row;return safe;}
async function readBody(request:Request):Promise<Record<string,unknown>|null>{try{const data=await readBoundedRequestText(request,8192);const body=JSON.parse(data);return body&&typeof body==="object"&&!Array.isArray(body)?body:null;}catch(caught){if(caught instanceof Error&&caught.message==="PAYLOAD_TOO_LARGE")throw caught;return null;}}
export async function handleReportEmailSchedules(request:Request,route:string,env:ReportEmailEnvironment,actor:ReportActor,id:string,headers:HeadersInit,audit?: (action:string,recordId:string,details:Record<string,unknown>)=>Promise<void>):Promise<Response>{
 const url=new URL(request.url);const isList=route==="/report-email-schedules";const itemId=route.match(/^\/report-email-schedules\/([^/]+)$/)?.[1];
 let body:Record<string,unknown>|null;try{body=request.method==="POST"||request.method==="PATCH"?await readBody(request):null;}catch{return fail(413,"PAYLOAD_TOO_LARGE","Report scheduling request is too large.",id,headers);}
 if((request.method==="POST"||request.method==="PATCH")&&!body)return fail(400,"REPORT_SCHEDULE_INVALID","Provide a valid report scheduling request.",id,headers);
 const client=String((request.method==="GET"?url.searchParams.get("client_id"):body?.client_id)??"").trim();
 if(!uuid.test(client))return fail(400,"REPORT_SCHEDULE_CLIENT_REQUIRED","Select exactly one client for email reporting.",id,headers);
 if(!actorAllowed(actor,client)||!actor.userId)return fail(403,"REPORT_SCHEDULE_SCOPE_DENIED","Report view, export and schedule permissions for this assigned client are required.",id,headers);
 if(!actor.system&&!(await canDeliverEmployeeReport(env,actor.userId,client)))return fail(403,"REPORT_SCHEDULE_AUTHORIZATION_UNCONFIRMED","Current report delivery authorization could not be confirmed.",id,headers);
 const config=reportEmailConfig(env,client);
 if(isList&&request.method==="GET"){
  const offsetText=url.searchParams.get("offset")??"0";
  if(!/^(0|[1-9]\d{0,6})$/.test(offsetText))return fail(400,"REPORT_SCHEDULE_INVALID","Invalid schedule register page.",id,headers);
  const offset=Number(offsetText);
  const filters=actor.system?"client_id=?":"client_id=? AND owner_user_id=?";const params=actor.system?[client]:[client,actor.userId];
  const rows=await env.DB.prepare(`SELECT ${columns},(SELECT r.state FROM report_email_runs r WHERE r.schedule_id=report_email_schedules.id ORDER BY r.occurrence_at DESC LIMIT 1) AS last_run_state,(SELECT r.occurrence_at FROM report_email_runs r WHERE r.schedule_id=report_email_schedules.id ORDER BY r.occurrence_at DESC LIMIT 1) AS last_occurrence_at,(SELECT r.reason_code FROM report_email_runs r WHERE r.schedule_id=report_email_schedules.id ORDER BY r.occurrence_at DESC LIMIT 1) AS last_reason_code FROM report_email_schedules WHERE ${filters} ORDER BY archived_at IS NOT NULL,updated_at DESC,id LIMIT 501 OFFSET ?`).bind(...params,offset).all();
  return json({ok:true,data:rows.results.slice(0,500),approved_recipients:config.approved,sender_ready:config.ready,limited:rows.results.length>500,offset,next_offset:rows.results.length>500?offset+500:null},200,headers);
 }
 if(isList&&request.method==="POST"){
  if(actor.system)return fail(403,"REPORT_SCHEDULE_EMPLOYEE_REQUIRED","An authorized assigned employee must own the schedule.",id,headers);
  const recipient=email(body?.recipient_email),frequency=String(body?.frequency??""),localTime=String(body?.local_time??""),timeZone=body?.time_zone;
  if(body?.report!=="shipments"||body?.delivery!=="email"||!recipient||!frequencies.has(frequency)||!timePattern.test(localTime)||!validReportTimezone(timeZone))return fail(400,"REPORT_SCHEDULE_INVALID","Choose the shipment report, email recipient, recurrence, local time and timezone.",id,headers);
  if(!config.approved.includes(recipient))return fail(403,"REPORT_RECIPIENT_NOT_APPROVED","This recipient is not approved for this client.",id,headers);
  const key=request.headers.get("Idempotency-Key")??"";if(!key||key.length>128)return fail(400,"IDEMPOTENCY_KEY_REQUIRED","A valid Idempotency-Key is required.",id,headers);
  const replay=await env.DB.prepare(`SELECT ${columns},request_key FROM report_email_schedules WHERE owner_user_id=? AND request_key=?`).bind(actor.userId,key).first<ReportSchedule>();
  if(replay){if(replay.client_id!==client||replay.recipient_email!==recipient||replay.frequency!==frequency||replay.local_time!==localTime||replay.time_zone!==timeZone)return fail(409,"REPORT_SCHEDULE_KEY_CONFLICT","This request key was used for a different schedule.",id,headers);return json({ok:true,data:safeSchedule(replay),message:replay.archived_at!==null?"This request already belongs to an archived schedule. Restore it as paused; no email was sent.":"This request already created a schedule; no new email was sent."},200,headers);}
  const created=Date.now(),scheduleId=crypto.randomUUID();
  const result=await env.DB.prepare(`INSERT INTO report_email_schedules(id,owner_user_id,client_id,recipient_email,frequency,local_time,time_zone,state,next_run_at,created_at,updated_at,request_key) SELECT ?,?,?,?,?,?,?,'paused',NULL,?,?,? WHERE (SELECT COUNT(*) FROM report_email_schedules WHERE owner_user_id=? AND client_id=? AND archived_at IS NULL) < ? ON CONFLICT DO NOTHING`).bind(scheduleId,actor.userId,client,recipient,frequency,localTime,timeZone,created,created,key,actor.userId,client,MAX_PER_OWNER_CLIENT).run();
  if(changes(result)!==1){
   const raced=await env.DB.prepare(`SELECT ${columns},request_key FROM report_email_schedules WHERE owner_user_id=? AND request_key=?`).bind(actor.userId,key).first<ReportSchedule>();
   if(raced&&(raced.client_id!==client||raced.recipient_email!==recipient||raced.frequency!==frequency||raced.local_time!==localTime||raced.time_zone!==timeZone))return fail(409,"REPORT_SCHEDULE_KEY_CONFLICT","This request key was used for a different schedule.",id,headers);
  }
  const existing=changes(result)===1?await lookup(env,scheduleId):await env.DB.prepare(`SELECT ${columns},request_key FROM report_email_schedules WHERE owner_user_id=? AND client_id=? AND recipient_email=? AND frequency=? AND local_time=? AND time_zone=?`).bind(actor.userId,client,recipient,frequency,localTime,timeZone).first<ReportSchedule>();
  if(!existing)return fail(409,"REPORT_SCHEDULE_LIMIT","No more than ten unarchived report schedules per employee and client may be stored. Pause and archive an unused schedule first.",id,headers);
  if(changes(result)===1)await audit?.("report_email_schedule.created",existing.id,{client_id:client,state:"paused"});
  return json({ok:true,data:safeSchedule(existing),message:existing.archived_at!==null?"An identical archived schedule already exists. Restore it as paused from the register; no email was sent.":existing.state==="paused"?"Saved as paused. Enable recurring emails separately when ready.":"An identical schedule already exists."},changes(result)===1?201:200,headers);
 }
 if(itemId&&request.method==="PATCH"){
  if(!uuid.test(itemId))return fail(404,"REPORT_SCHEDULE_NOT_FOUND","Schedule not found.",id,headers);const record=await lookup(env,itemId);
  if(!record||record.client_id!==client||(!actor.system&&record.owner_user_id!==actor.userId))return fail(404,"REPORT_SCHEDULE_NOT_FOUND","Schedule not found.",id,headers);
  const action=body?.action;if(action!=="pause"&&action!=="resume"&&action!=="acknowledge_review"&&action!=="archive"&&action!=="restore")return fail(400,"REPORT_SCHEDULE_INVALID","Choose pause, enable, archive, restore, or administrator review acknowledgement.",id,headers);
  let state:ReportSchedule["state"]="paused",next:number|null=null;
  if(action==="acknowledge_review"){if(!actor.system||record.state!=="needs_review"||body?.reviewed!==true)return fail(403,"REPORT_SCHEDULE_REVIEW_REQUIRED","Only the administrator can acknowledge an ambiguous delivery after review.",id,headers);}
  else if(record.state==="needs_review")return fail(409,"REPORT_SCHEDULE_REVIEW_REQUIRED","Delivery requires administrator review; the schedule stays paused.",id,headers);
  if(record.archived_at!==null&&action!=="restore"){
   if(action==="archive")return json({ok:true,data:safeSchedule(record)},200,headers);
   return fail(409,"REPORT_SCHEDULE_ARCHIVED","Restore this archived schedule as paused before making changes.",id,headers);
  }
  if(action==="archive"||action==="restore"){
   if(record.state!=="paused")return fail(409,"REPORT_SCHEDULE_NOT_PAUSED","Pause a schedule and resolve any delivery review before archiving or restoring it.",id,headers);
   if(action==="restore"&&(actor.system||record.owner_user_id!==actor.userId))return fail(403,"REPORT_SCHEDULE_EMPLOYEE_REQUIRED","Only the authorized employee owner can restore a schedule.",id,headers);
   if(action==="restore"&&record.archived_at===null)return json({ok:true,data:safeSchedule(record)},200,headers);
   const timestamp=Math.max(Date.now(),record.updated_at+1);
   // Archive/restore and the quota check share one atomic statement; no record or occurrence is deleted.
   const result=await env.DB.prepare(`UPDATE report_email_schedules SET archived_at=?,next_run_at=NULL,updated_at=? WHERE id=? AND owner_user_id=? AND client_id=? AND state='paused' AND updated_at=? AND archived_at IS ? AND NOT EXISTS(SELECT 1 FROM report_email_runs WHERE schedule_id=? AND state IN ('claimed','sending')) AND (?='archive' OR (SELECT COUNT(*) FROM report_email_schedules WHERE owner_user_id=? AND client_id=? AND archived_at IS NULL) < ?)`).bind(action==="archive"?timestamp:null,timestamp,record.id,record.owner_user_id,client,record.updated_at,record.archived_at,record.id,action,record.owner_user_id,client,MAX_PER_OWNER_CLIENT).run();
   if(changes(result)!==1)return fail(409,"REPORT_SCHEDULE_CHANGED","Schedule changed, has a delivery in progress, or the ten-schedule limit has been reached. Refresh before retrying.",id,headers);
   await audit?.(`report_email_schedule.${action}`,record.id,{client_id:client,state:"paused",archived:action==="archive"});
   const updated=await lookup(env,record.id);return json({ok:true,data:updated?safeSchedule(updated):null},200,headers);
  }
  if(action==="resume"){
   if(actor.system||record.owner_user_id!==actor.userId)return fail(403,"REPORT_SCHEDULE_EMPLOYEE_REQUIRED","Only the authorized employee owner can enable recurring email.",id,headers);
   if(!config.ready||!config.approved.includes(record.recipient_email))return fail(409,"REPORT_EMAIL_NOT_CONFIGURED","The approved sender, verified recipient or delivery binding is not configured.",id,headers);
   if(record.state==="active")return json({ok:true,data:safeSchedule(record)},200,headers);
   state="active";next=nextReportOccurrence(record.frequency,record.local_time,record.time_zone,Date.now());
  }
  const result=await env.DB.prepare("UPDATE report_email_schedules SET state=?,next_run_at=?,updated_at=? WHERE id=? AND state=? AND updated_at=? AND archived_at IS NULL AND (?='pause' OR NOT EXISTS(SELECT 1 FROM report_email_runs WHERE schedule_id=? AND state IN ('claimed','sending')))").bind(state,next,Math.max(Date.now(),record.updated_at+1),record.id,record.state,record.updated_at,action,record.id).run();
  if(changes(result)!==1)return fail(409,"REPORT_SCHEDULE_CHANGED","The schedule changed. Refresh before retrying.",id,headers);
  await audit?.(`report_email_schedule.${action}`,record.id,{client_id:client,state});const updated=await lookup(env,record.id);return json({ok:true,data:updated?safeSchedule(updated):null},200,headers);
 }
 return fail(405,"METHOD_NOT_ALLOWED","Unsupported scheduling action.",id,headers);
}
function escapedCsv(value:unknown){const raw=String(value??"");const safe=/^[\s\uFEFF]*[=+@-]|^[\t\r]/.test(raw)?`'${raw}`:raw;return `"${safe.replaceAll('"','""')}"`;}
async function buildReport(env:ReportEmailEnvironment,client:string,now:number){
 const days="COALESCE(MAX(0, CAST(julianday(date(COALESCE(delivered_at, ?))) - julianday(date(edd)) AS INTEGER)), 0)";
 const rows=await env.DB.prepare(`SELECT client_id,${exportColumns.filter(c=>c!=="delay_days").join(",")},${days} AS delay_days FROM shipments WHERE client_id=? AND COALESCE(is_test,0)=0 ORDER BY created_at DESC,id DESC LIMIT ${MAX_ROWS+1}`).bind(new Date(now).toISOString(),client).all<Record<string,unknown>>();
 if(rows.results.length>MAX_ROWS||rows.results.some(row=>row.client_id!==client))throw Error("REPORT_SCOPE_OR_SIZE_LIMIT");
 const csv=[exportColumns.join(","),...rows.results.map(row=>exportColumns.map(column=>escapedCsv(row[column])).join(","))].join("\r\n");const bytes=new TextEncoder().encode(csv);if(bytes.length>MAX_ATTACHMENT_BYTES)throw Error("REPORT_SIZE_LIMIT");return{bytes,count:rows.results.length};
}
async function finishRun(env:ReportEmailEnvironment,scheduleId:string,runId:string,state:"blocked"|"sent"|"needs_review",now:number,reason:string|null,count:number|null,messageId:string|null){
 const statements=[env.DB.prepare("UPDATE report_email_runs SET state=?,updated_at=?,reason_code=?,row_count=?,provider_message_id=? WHERE id=? AND state IN ('claimed','sending')").bind(state,now,reason,count,messageId,runId)];
 if(state!=="sent")statements.push(env.DB.prepare("UPDATE report_email_schedules SET state=?,next_run_at=NULL,updated_at=? WHERE id=? AND (state='active' OR (?='needs_review' AND state='paused')) AND EXISTS (SELECT 1 FROM report_email_runs WHERE id=? AND state=?)").bind(state==="needs_review"?"needs_review":"paused",now,scheduleId,state,runId,state));
 await env.DB.batch(statements);
}
export async function runReportEmailSchedules(env:ReportEmailEnvironment,scheduledAt:number,now=Date.now()){
 // Reconcile abandoned claims before looking at new work. Never replay an occurrence after a process stops, even if its external outcome is unknown.
 const stale=await env.DB.prepare("SELECT id,schedule_id FROM report_email_runs WHERE state IN ('claimed','sending') AND updated_at<? ORDER BY updated_at LIMIT 10").bind(now-STALE_MS).all<{id:string;schedule_id:string}>();
 for(const run of stale.results)await finishRun(env,run.schedule_id,run.id,"needs_review",now,"ABANDONED_OCCURRENCE",null,null);
 const due=await env.DB.prepare(`SELECT ${columns},request_key FROM report_email_schedules WHERE state='active' AND archived_at IS NULL AND next_run_at<=? ORDER BY next_run_at,id LIMIT 5`).bind(Math.min(now,scheduledAt)).all<ReportSchedule>();
 for(const schedule of due.results){
  const occurrence=schedule.next_run_at;if(occurrence===null)continue;const runId=crypto.randomUUID();const next=nextReportOccurrence(schedule.frequency,schedule.local_time,schedule.time_zone,Math.max(occurrence,now,scheduledAt));
  const claim=await env.DB.batch([env.DB.prepare("INSERT INTO report_email_runs(id,schedule_id,occurrence_at,state,created_at,updated_at) SELECT ?,id,next_run_at,'claimed',?,? FROM report_email_schedules WHERE id=? AND state='active' AND archived_at IS NULL AND next_run_at=? ON CONFLICT(schedule_id,occurrence_at) DO NOTHING").bind(runId,now,now,schedule.id,occurrence),env.DB.prepare("UPDATE report_email_schedules SET next_run_at=?,updated_at=? WHERE id=? AND state='active' AND archived_at IS NULL AND next_run_at=? AND EXISTS (SELECT 1 FROM report_email_runs WHERE id=? AND state='claimed')").bind(next,now,schedule.id,occurrence,runId)]);
  if(changes(claim[0])!==1||changes(claim[1])!==1)continue;
  const config=reportEmailConfig(env,schedule.client_id);
  if(now-occurrence>86400000){await finishRun(env,schedule.id,runId,"blocked",now,"REPORT_OCCURRENCE_MISSED_WINDOW",null,null);continue;}
  if(!config.ready||!config.approved.includes(schedule.recipient_email)){await finishRun(env,schedule.id,runId,"blocked",now,"SENDER_OR_RECIPIENT_NOT_CONFIGURED",null,null);continue;}
  if(!(await canDeliverEmployeeReport(env,schedule.owner_user_id,schedule.client_id))){await finishRun(env,schedule.id,runId,"blocked",now,"AUTHORIZATION_NOT_CONFIRMED",null,null);continue;}
  let report:{bytes:Uint8Array;count:number};try{report=await buildReport(env,schedule.client_id,now);}catch{await finishRun(env,schedule.id,runId,"blocked",now,"REPORT_UNAVAILABLE_OR_TOO_LARGE",null,null);continue;}
  // Recheck live assignment and permissions again immediately before claiming the irreversible external send.
  if(!(await canDeliverEmployeeReport(env,schedule.owner_user_id,schedule.client_id))){await finishRun(env,schedule.id,runId,"blocked",now,"AUTHORIZATION_REVOKED",report.count,null);continue;}
  const beforeSend=await env.DB.prepare("UPDATE report_email_runs SET state='sending',updated_at=?,row_count=? WHERE id=? AND state='claimed' AND EXISTS (SELECT 1 FROM report_email_schedules WHERE id=? AND state='active' AND archived_at IS NULL AND owner_user_id=? AND client_id=? AND recipient_email=? AND next_run_at=?)").bind(Date.now(),report.count,runId,schedule.id,schedule.owner_user_id,schedule.client_id,schedule.recipient_email,next).run();
  if(changes(beforeSend)!==1){await finishRun(env,schedule.id,runId,"blocked",now,"SCHEDULE_PAUSED_OR_CHANGED",report.count,null);continue;}
  const date=new Date(occurrence).toISOString().slice(0,10);let result:{messageId:string};
  try{result=await env.REPORT_EMAIL!.send({from:config.sender,to:schedule.recipient_email,subject:`PSS Logistics shipment report — ${date}`,text:`Attached is the scoped shipment CSV, excluding test shipments. ${report.count} shipment records. Scheduled occurrence: ${new Date(occurrence).toISOString()}; snapshot generated: ${new Date(now).toISOString()}. This recurring report was configured by an authorized employee.`,attachments:[{filename:`pss-shipment-report-${date}.csv`,type:"text/csv",disposition:"attachment",content:report.bytes}]});}
  catch(caught){const code=typeof caught==="object"&&caught!==null&&"code" in caught?String(caught.code):"";const definitive=new Set(["E_RECIPIENT_NOT_ALLOWED","E_RECIPIENT_PLAN_RESTRICTED","E_SENDER_NOT_ALLOWED","E_INVALID_RECIPIENT","E_INVALID_SENDER"]);await finishRun(env,schedule.id,runId,definitive.has(code)?"blocked":"needs_review",Date.now(),definitive.has(code)?code:"EMAIL_SEND_OUTCOME_UNCERTAIN",report.count,null);continue;}
  if(typeof result?.messageId!=="string"||!result.messageId.trim()){await finishRun(env,schedule.id,runId,"needs_review",Date.now(),"EMAIL_RECEIPT_MISSING",report.count,null);continue;}
  // If this write fails after send, the sending occurrence stays durable and is reconciled to review, never sent again.
  await finishRun(env,schedule.id,runId,"sent",Date.now(),null,report.count,result.messageId.slice(0,256));
 }
}
