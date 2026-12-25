import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from "miniflare";

// Keep the rehearsal wholly local. Do not read Wrangler or dotenv config, or
// pass through environment variables/secrets to the Worker. Every binding is
// ephemeral and outbound HTTP fails closed.
const origin = "https://pilot-panel.invalid";
const api = "https://pss-pilot.invalid";
const schema = (await Promise.all([
  "schema.sql", "client-preferences.sql", "migrations/20260917_production_contract.sql", "migrations/20260919_provider_accounts.sql", "migrations/20260925_provider_account_client_policies.sql", "migrations/20260930_delhivery_b2b_pricing.sql", "migrations/20260930_weight_reconciliation_provider_timestamp.sql", "migrations/20261012_explicit_provider_references.sql", "migrations/20261013_shipment_weight_provenance.sql", "migrations/20261014_fujiyama_tracking_refresh.sql", "migrations/202612220002_scheduled_job_status.sql", "migrations/202612220003_report_email_schedules.sql", "migrations/202612230001_report_email_schedule_archive.sql", "migrations/202612230002_staged_invoice_uploads.sql", "migrations/202612230003_staged_invoice_booking_reservations.sql",
].map((file) => readFile(new URL("../worker/" + file, import.meta.url), "utf8")))).join("\n").replace("ALTER TABLE shipments ADD COLUMN provider_sync_status TEXT;", ""); // Already in the baseline.
const [{ text: script }] = (await build({
  entryPoints: [fileURLToPath(new URL("../worker/src/index.ts", import.meta.url))],
  bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
})).outputFiles;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const doc = "pilot-recovery-document";
const key = "test-only/pilot-recovery.txt";
const bytes = Buffer.from("PSS SYNTHETIC PILOT RECOVERY ONLY\n", "utf8");
const tokens = [
  ["pilot-owner", "pilot-a", "synthetic-owner-key", true],
  ["pilot-other", "pilot-b", "synthetic-other-key", true],
  ["pilot-limited", "pilot-a", "synthetic-no-doc-scope-key", false],
];
let attemptedOutbound = 0;
function runtime() {
  return new Miniflare(convertV4MiniflareOptions({
    modules: true, script, host: "127.0.0.1", port: 0, unsafeTriggerHandlers: true, log: new Log(LogLevel.DEBUG),
    compatibilityDate: "2026-09-17", compatibilityFlags: ["nodejs_compat"],
    bindings: {
      ENVIRONMENT: "staging",
      KYC_TEST_MODE: "true",
      ALLOWED_ORIGINS: origin,
      ENABLE_PROVIDER_CALLS: "false",
      DELHIVERY_ENABLE_SHIPMENT_CREATION: "false",
      DELHIVERY_ENABLE_PICKUP_CREATION: "false",
    },
    d1Databases: { DB: "pilot-db" }, d1Persist: false,
    r2Buckets: { FILES: "pilot-private" }, r2Persist: false,
    outboundService() {
      attemptedOutbound++;
      return new Response("External HTTP is forbidden in the PSS pilot rehearsal", { status: 502 });
    },
  }));
}

async function initialize(mf) {
  const db = await mf.getD1Database("DB");
  const statements = schema.replace(/^\s*--[^\r\n]*/gm, "").split(";")
    .map((s) => s.trim()).filter(Boolean);
  // Keep bootstrap batches small so D1 does not have to prepare the whole schema at once.
  for (let i = 0; i < statements.length; i += 16) {
    await db.batch(statements.slice(i, i + 16).map((statement) => db.prepare(statement)));
  }
  for (const [id, client, token, scope] of tokens) {
    await db.prepare("INSERT INTO api_keys (id, client_id, name, key_prefix, key_hash, environment, created_by_user_id) VALUES (?,?,?,?,?,'test',?)")
      .bind(id, client, "TEST ONLY", "test", digest(token), "pilot-fixture").run();
    if (scope) await db.prepare("INSERT INTO api_key_scopes (api_key_id, scope) VALUES (?,'documents.read')").bind(id).run();
  }
  return { db, bucket: await mf.getR2Bucket("FILES") };
}

async function putMetadata(db, row) {
  await db.prepare("INSERT INTO shipment_documents (id, client_id, object_key, original_filename, content_type, file_size_bytes, uploaded_by_user_id) VALUES (?,?,?,?,?,?,?)")
    .bind(row.id, row.client_id, row.object_key, row.original_filename, row.content_type, row.file_size_bytes, row.uploaded_by_user_id).run();
}

function get(mf, pathname, token, callerOrigin = origin) {
  return mf.dispatchFetch(api + pathname, {
    headers: { Origin: callerOrigin, ...(token ? { Authorization: "ApiKey " + token } : {}) },
  });
}

async function verifyDocument(mf) {
  const pathname = "/v1/documents/" + doc;
  const response = await get(mf, pathname, tokens[0][2]);
  const payload = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, 200, payload.toString("utf8"));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("content-disposition"), "attachment");
  assert.equal(response.headers.get("content-type"), "text/plain");
  assert.equal(digest(payload), digest(bytes));
  assert.equal((await get(mf, pathname)).status, 401);
  assert.equal((await get(mf, pathname, tokens[1][2])).status, 404, "another tenant cannot infer document existence");
  assert.equal((await get(mf, pathname, tokens[2][2])).status, 403, "same tenant without scope cannot read");
}

const source = runtime();
let receiver;
try {
  const first = await initialize(source);
  const health = await get(source, "/health");
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), origin);
  assert.deepEqual(await health.json(), { ok: true, environment: "staging" });
  assert.equal((await get(source, "/health", undefined, "https://not-allowed.invalid")).status, 403);

  await first.db.prepare("INSERT INTO api_key_scopes (api_key_id, scope) VALUES ('pilot-owner','tickets.read')").run();
  await first.db.prepare("INSERT INTO support_tickets (id, client_id, title, description, status, sla_due_at, created_by_user_id, assigned_to_user_id) VALUES ('pilot-due-ticket','pilot-a','Synthetic SLA','Test only','open','2020-01-01 00:00:00','fixture','pilot-operator')").run();
  const beforeSweep = await get(source, "/v1/tickets", tokens[0][2]);
  assert.equal(beforeSweep.status, 200);
  assert.equal((await beforeSweep.json()).data[0].escalation_state, "normal", "a read must not update the ticket");
  const scheduled = await source.dispatchFetch(api + "/cdn-cgi/local/scheduled?format=json&cron=" + encodeURIComponent("*/5 * * * *") );
  assert.equal(scheduled.status, 200, await scheduled.text());
  const jobs = await first.db.prepare("SELECT job_key,last_status FROM scheduled_job_status ORDER BY job_key").all();
  assert.deepEqual(jobs.results, [
    {job_key:"report_email_dispatch",last_status:"succeeded"},
    {job_key:"shipment_maintenance",last_status:"succeeded"},
    {job_key:"support_sla",last_status:"succeeded"},
  ]);
  assert.equal((await first.db.prepare("SELECT COUNT(*) AS total FROM report_email_runs").first()).total, 0, "synthetic scheduled sweep must send nothing");

  const afterSweep = await get(source, "/v1/tickets", tokens[0][2]);
  assert.equal(afterSweep.status, 200);
  const ticket = (await afterSweep.json()).data[0];
  assert.equal(ticket.escalation_state, "overdue");
  assert.equal(ticket.assigned_to_user_id, "pilot-operator");
  assert.equal(ticket.status, "open");

  // An employee-side retry after a lost response must refer to the same ticket.
  await first.db.prepare("INSERT INTO api_key_scopes (api_key_id, scope) VALUES ('pilot-owner','tickets.create')").run();
  const retryTitle = "Synthetic retry after lost response";
  const submitTicket = (key = "pilot-create-ticket-retry", extra = {}, token = tokens[0][2]) => source.dispatchFetch(api + "/v1/tickets", {
    method: "POST",
    headers: { Origin: origin, Authorization: "ApiKey " + token, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ client_id: "pilot-a", title: retryTitle, description: "Synthetic pilot retry", priority: "normal", ...extra }),
  });
  const tickets = await Promise.all(Array.from({length:16},()=>submitTicket()));
  const ticketStatuses = tickets.map(r=>r.status);
  console.log("16 concurrent identical support-ticket submissions:",JSON.stringify(ticketStatuses));
  assert.ok(tickets.every(r=>r.status===201), JSON.stringify(ticketStatuses));
  const persistedTickets = await first.db.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE title=?").bind(retryTitle).first();
  console.log("Persisted tickets under stress:",persistedTickets.total);
  assert.equal(persistedTickets.total,1);
  const ticketPayloads=await Promise.all(tickets.map(r=>r.json()));
  assert.ok(ticketPayloads.every(row=>JSON.stringify(row)===JSON.stringify(ticketPayloads[0])));
  const replayTicket = await submitTicket();
  assert.equal(replayTicket.status, 201);
  const replayId = (await replayTicket.json()).data.id;
  assert.equal(replayId,ticketPayloads[0].data.id);
  const saved = await first.db.prepare("SELECT id FROM support_tickets WHERE title = ?").bind(retryTitle).all();
  assert.deepEqual(saved.results.map(row => row.id), [replayId]);
  const messages = await first.db.prepare("SELECT COUNT(*) AS total FROM support_messages WHERE ticket_id = ?").bind(replayId).first();
  assert.equal(messages.total, 1, "ticket replay does not duplicate its first message");
  const respond = (key, message, token=tokens[0][2]) => source.dispatchFetch(api + "/v1/tickets/"+replayId+"/messages", {
    method:"POST",headers:{Origin:origin,Authorization:"ApiKey "+token,"Content-Type":"application/json","Idempotency-Key":key},
    body:JSON.stringify({message})
  });
  const replies=await Promise.all(Array.from({length:16},()=>respond("pilot-reply-race","One reply only")));
  assert.ok(replies.every(r=>r.status===201),JSON.stringify(replies.map(r=>r.status)));
  const replyPayloads=await Promise.all(replies.map(r=>r.json()));
  assert.ok(replyPayloads.every(row=>JSON.stringify(row)===JSON.stringify(replyPayloads[0])));
  assert.equal((await first.db.prepare("SELECT COUNT(*) AS total FROM support_messages WHERE ticket_id=?").bind(replayId).first()).total,2);
  console.log("16 concurrent identical ticket replies returned one response and saved one reply.");
  assert.equal((await respond("pilot-reply-race","Changed reply")).status,409);
  assert.equal((await submitTicket("pilot-create-ticket-retry",{description:"Changed title or message"})).status,409);
  assert.equal((await submitTicket("x".repeat(129))).status,400);
  assert.equal((await respond("x".repeat(129),"Too-long key")).status,400);
  await first.db.prepare("INSERT INTO api_key_scopes (api_key_id,scope) VALUES ('pilot-other','tickets.create')").run();
  assert.equal((await respond("pilot-reply-race","One reply only",tokens[1][2])).status,404);
  const otherTenantTicket=await submitTicket("pilot-create-ticket-retry",{client_id:"pilot-b"},tokens[1][2]);
  assert.equal(otherTenantTicket.status,201);
  const otherTicket=(await otherTenantTicket.json()).data;
  assert.equal(otherTicket.client_id,"pilot-b");
  assert.notEqual(otherTicket.id,replayId);
  // A failed atomic write must not leave a ticket or a success response behind.
  await first.db.prepare("CREATE TRIGGER pilot_ticket_message_failure BEFORE INSERT ON support_messages WHEN NEW.body='synthetic rollback' BEGIN SELECT RAISE(ABORT,'synthetic failed message'); END").run();
  assert.equal((await submitTicket("pilot-ticket-failure",{title:"Rollback fixture",description:"synthetic rollback"})).status,500);
  assert.equal((await first.db.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE title='Rollback fixture'").first()).total,0);
  assert.equal((await first.db.prepare("SELECT COUNT(*) AS total FROM idempotency_keys WHERE idempotency_key='pilot-ticket-failure'").first()).total,0);
  await first.db.prepare("DROP TRIGGER pilot_ticket_message_failure").run();
  assert.equal((await submitTicket("pilot-ticket-failure",{title:"Rollback fixture",description:"synthetic rollback"})).status,201);
  // Existing scoped expired rows may be reused without deleting another endpoint's data.
  await first.db.prepare("UPDATE idempotency_keys SET expires_at='2000-01-01 00:00:00' WHERE idempotency_key='pilot-ticket-failure' AND endpoint='POST /v1/tickets'").run();
  assert.equal((await submitTicket("pilot-ticket-failure",{title:"New ticket after expiry",description:"New request after 24h"})).status,201);
  assert.equal((await first.db.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE title='New ticket after expiry'").first()).total,1);
  console.log("Ticket/reply payload conflicts, foreign-client denial, rollback, retry and expired key reuse passed.");
  // Real Miniflare D1 notification transaction and replay, using only fixture keys.
  await first.db.prepare("INSERT INTO api_key_scopes (api_key_id,scope) VALUES ('pilot-owner','notifications.read')").run();
  await first.db.prepare("INSERT INTO api_key_scopes (api_key_id,scope) VALUES ('pilot-other','notifications.read')").run();
  await first.db.prepare("INSERT INTO notifications (id,recipient_user_id,client_id,category,title,message) VALUES ('pilot-notification','fixture-recipient','pilot-a','Operations','Synthetic','Synthetic fixture')").run();
  const markRead = (idempotencyKey, isRead = true, token = tokens[0][2]) => source.dispatchFetch(api + "/v1/notifications/pilot-notification", {
    method: "PATCH",
    headers: { Origin: origin, Authorization: "ApiKey " + token, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({is_read:isRead}),
  });
  const markReplies = await Promise.all(Array.from({length:8},()=>markRead("pilot-notification-mark")));
  assert.ok(markReplies.every(response=>response.status===200),JSON.stringify(markReplies.map(response=>response.status)));
  const markPayloads = await Promise.all(markReplies.map(response=>response.json()));
  assert.ok(markPayloads.every(row=>JSON.stringify(row)===JSON.stringify(markPayloads[0])));
  assert.equal((await first.db.prepare("SELECT is_read FROM notifications WHERE id='pilot-notification'").first()).is_read,1);
  assert.equal((await first.db.prepare("SELECT COUNT(*) AS total FROM idempotency_keys WHERE endpoint='PATCH /v1/notifications/pilot-notification'").first()).total,1);
  assert.equal((await markRead("pilot-notification-mark",false)).status,409);
  assert.equal((await markRead("pilot-notification-mark",false,tokens[1][2])).status,404);
  const pagedNotifications = await get(source,"/v1/notifications?limit=50&offset=0",tokens[0][2]);
  assert.equal(pagedNotifications.status,200);
  const notifResult=await pagedNotifications.json();
  assert.equal(notifResult.pagination.total,1);
  assert.equal(notifResult.data[0].id,"pilot-notification");
  console.log("Eight concurrent notification marks returned one confirmed response; one D1 idempotent record and exact read state; foreign client denied.");



  // Exercise the actual Miniflare R2 conditional PUT implementation, not only
  // the synthetic HTTP adapter used by the full booking fixture.
  await first.db.prepare("INSERT INTO api_key_scopes (api_key_id,scope) VALUES ('pilot-owner','shipments.create')").run();
  const stageDoc={name:"pilot-stage.pdf",content_type:"application/pdf",body_base64:"JVBERi0xLjQKJSVFT0Y="};
  const stage=(uploadKey,extra={})=>source.dispatchFetch(api+"/v1/shipments/documents/stage",{
    method:"POST",headers:{Origin:origin,Authorization:"ApiKey "+tokens[0][2],"Content-Type":"application/json","Idempotency-Key":uploadKey},
    body:JSON.stringify({documents:[stageDoc],...extra})
  });
  const stages=await Promise.all(Array.from({length:24},()=>stage("pilot-stage-race")));
  console.log("24 concurrent identical stage submissions:",JSON.stringify(stages.map(r=>r.status)));
  assert.ok(stages.some(res=>res.status===201));
  assert.ok(stages.every(res=>[201,409].includes(res.status)));
  const staged=(await (await stage("pilot-stage-race")).json()).data.documents[0];
  assert.equal((await first.bucket.list({prefix:"staged/clients/pilot-a/v2/"})).objects.length,1);
  const firstStage=await first.bucket.get(staged.object_key);assert.equal(digest(Buffer.from(await firstStage.arrayBuffer())),digest(Buffer.from(stageDoc.body_base64,"base64")));
  assert.equal((await stage("pilot-stage-race",{client_id:"pilot-b"})).status,403);
  assert.equal((await stage("pilot-stage-race",{documents:[{...stageDoc,name:"different.pdf"}]})).status,409);
  await first.db.prepare("CREATE TRIGGER pilot_fail_stage_ready BEFORE UPDATE OF stage_status ON staged_invoice_uploads WHEN NEW.stage_status='ready' BEGIN SELECT RAISE(ABORT,'synthetic finalization failure'); END").run();
  assert.equal((await stage("pilot-stage-d1-failure")).status,503);
  await first.db.prepare("DROP TRIGGER pilot_fail_stage_ready").run();
  const afterFailure=await first.bucket.list({prefix:"staged/clients/pilot-a/v2/"});
  assert.equal(afterFailure.objects.length,2);
  const failedObject=afterFailure.objects.find(item=>item.key!==staged.object_key);
  const repaired=await stage("pilot-stage-d1-failure");assert.equal(repaired.status,201,await repaired.clone().text());
  const repairedKey=(await repaired.json()).data.documents[0].object_key;
  assert.equal(repairedKey,failedObject.key);
  const repairedObject=await first.bucket.head(repairedKey);
  assert.equal(repairedObject.uploaded.getTime(),failedObject.uploaded.getTime(),"conditional create must not overwrite a previously committed object");
  assert.equal((await first.bucket.list({prefix:"staged/clients/pilot-a/v2/"})).objects.length,2);
  await first.db.prepare("UPDATE staged_invoice_uploads SET expires_at=? WHERE stage_id=?").bind(Date.now()-7200000,repairedKey.split("/")[4]).run();
  assert.equal((await stage("pilot-stage-d1-failure")).status,410);
  assert.ok(await first.bucket.head(repairedKey),"retention gate off: no live-like expired object deletion");

  await putMetadata(first.db, {
    id: doc, client_id: "pilot-a", object_key: key, original_filename: "pilot-recovery.txt",
    content_type: "text/plain", file_size_bytes: bytes.length, uploaded_by_user_id: "pilot-fixture",
  });
  await first.bucket.put(key, bytes, { httpMetadata: { contentType: "text/plain" }, customMetadata: { classification: "synthetic" } });
  await verifyDocument(source);
  // Launch all 36 calls at once, but consume each response in its own task
  // rather than holding a batch of open Undici/Miniflare streams and reading
  // them one by one after the last response arrives. This keeps the exact
  // concurrent workload and validates all private/denied response bytes.
  const mixed = await Promise.all(Array.from({length:36},async(_,i)=>{
    const response=await get(source, "/v1/documents/"+doc,tokens[i%3][2]);
    return {status:response.status,body:Buffer.from(await response.arrayBuffer())};
  }));
  const statuses = mixed.map(r=>r.status);
  assert.deepEqual(statuses,Array.from({length:36},(_,i)=>[200,404,403][i%3]));
  for (let i=0;i<mixed.length;i++) {
    if(i%3===0) assert.equal(digest(mixed[i].body),digest(bytes));
    else {
      assert.equal(mixed[i].body.includes(bytes),false,"denial must not contain private document bytes");
      assert.notEqual(digest(mixed[i].body),digest(bytes));
    }
  }
  // Basic delayed-read behavior must still work for one owner response.
  const delayedOwner=await get(source, "/v1/documents/"+doc,tokens[0][2]);
  assert.equal(delayedOwner.status,200);
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(digest(Buffer.from(await delayedOwner.arrayBuffer())),digest(bytes));
  console.log("36 concurrent mixed-tenant private document reads, drained denials and delayed owner read passed: exact content for owner; foreign and unscoped denied.");
  const metadata = await first.db.prepare("SELECT * FROM shipment_documents WHERE id = ?").bind(doc).first();
  const object = await first.bucket.get(metadata.object_key);
  assert.ok(object);
  const savedBytes = await object.arrayBuffer();

  receiver = runtime();
  const restored = await initialize(receiver);
  await putMetadata(restored.db, metadata);
  assert.equal(await restored.bucket.get(key), null, "receiver has no access to source storage");
  assert.equal((await get(receiver, "/v1/documents/" + doc, tokens[0][2])).status, 404);
  await restored.bucket.put(metadata.object_key, savedBytes, {
    httpMetadata: object.httpMetadata, customMetadata: object.customMetadata,
  });
  assert.equal((await restored.bucket.head(key)).customMetadata.classification, "synthetic");
  await verifyDocument(receiver);
  assert.equal(attemptedOutbound, 0);
  console.log("Local Worker pilot recovery passed: health, CORS, private document, cross-tenant denial, scope denial, missing-object handling, SHA-256 recovery, scheduled ticket SLA, and retry-safe ticket creation.");
} finally {
  await Promise.allSettled([source.dispose(), ...(receiver ? [receiver.dispose()] : [])]);
}
