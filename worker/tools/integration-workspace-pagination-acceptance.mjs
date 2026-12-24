import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { parseIntegrationPage, integrationPageQuery, shapeIntegrationPage } from "../src/integration-workspace.ts";
const db = new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE api_keys (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, name TEXT NOT NULL, key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL, environment TEXT NOT NULL, status TEXT NOT NULL, expires_at TEXT, last_used_at TEXT, created_at TEXT NOT NULL, revoked_at TEXT);
CREATE TABLE webhook_events(id TEXT PRIMARY KEY, provider TEXT NOT NULL,event_id TEXT NOT NULL,event_type TEXT NOT NULL,signature_valid INTEGER NOT NULL,status TEXT NOT NULL,processed_at TEXT,created_at TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE integration_requests(id TEXT PRIMARY KEY,provider TEXT NOT NULL,client_id TEXT,operation TEXT NOT NULL,provider_request_id TEXT,status TEXT NOT NULL,attempt_count INTEGER NOT NULL,error_code TEXT,error_message TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
`);
db.exec(readFileSync(new URL("../migrations/202612240001_integration_workspace_pagination.sql", import.meta.url), "utf8"));
const putW=db.prepare("INSERT INTO webhook_events VALUES(?,?,?,?,?,?,?,?,?)");
const putR=db.prepare("INSERT INTO integration_requests VALUES(?,?,?,?,?,?,?,?,?,?,?)");
const putK=db.prepare("INSERT INTO api_keys VALUES(?,?,?,?,?,?,?,?,?,?,?)");
db.exec("BEGIN");
for(let i=0;i<131285;i++){
 const id=String(i).padStart(7,"0");
 const at=new Date(Date.UTC(2026,11,24,0,0,Math.floor(i/4))).toISOString();
 if(i<90000)putR.run("r"+id,"delhivery",i%2?"client-a":"client-b","tracking","ref"+id,i%11?"succeeded":"failed",1,i%11?null:"ERR_%_", "PRIVATE_RAW_ERROR",at,at);
 else putW.run("w"+id,"delhivery","event"+id,"scan",1,i%13?"processed":"received",null,at,"PRIVATE_WEBHOOK_BODY");
}
for(let i=0;i<125;i++) putK.run("k"+String(i).padStart(3,"0"),i%2?"client-a":"client-b","Credential "+i,"prefix"+i,"SECRET_HASH", "live",i%4?"active":"revoked",null,null,new Date(Date.UTC(2026,11,24,0,0,Math.floor(i/4))).toISOString(),null);
db.exec("COMMIT");
const page=(kind,extra={})=>{const parsed=parseIntegrationPage(new URLSearchParams({kind,...extra}));assert.ok(parsed);const q=integrationPageQuery(parsed);const raw=db.prepare(q.sql).all(...q.args);assert.ok(raw.length<=51);return shapeIntegrationPage(raw,q.time);};
for(const kind of ["keys","webhooks","requests"]){
 const first=page(kind);
 assert.equal(first.data.length,50);assert.equal(first.pagination.has_more,true);assert.ok(first.pagination.next_cursor);
 const second=page(kind,{cursor:first.pagination.next_cursor});
 assert.equal(second.data.length,50);assert.equal(new Set([...first.data,...second.data].map(r=>r.id)).size,100);
 assert.ok(!JSON.stringify(first).includes("SECRET_HASH"));assert.ok(!JSON.stringify(first).includes("PRIVATE_RAW_ERROR"));assert.ok(!JSON.stringify(first).includes("PRIVATE_WEBHOOK_BODY"));
 const query=integrationPageQuery(parseIntegrationPage(new URLSearchParams({kind})));
 const plan=db.prepare("EXPLAIN QUERY PLAN "+query.sql).all(...query.args).map(x=>x.detail).join(" ");
 assert.match(plan,/idx_.*workspace_page/);
 console.log(kind, "bounded results, indexed order, secret-free metadata and disjoint next page passed");
}
const a=page("keys",{client_id:"client-a",status:"active"});assert.ok(a.data.every(r=>r.client_id==="client-a"&&r.status==="active"));
const old=page("requests",{search:"ref0000000"});assert.equal(old.data[0].id,"r0000000");
assert.equal(page("requests",{search:"ERR_%_"}).data.length,50);
assert.equal(page("requests",{search:"%"}).data.length,50);
assert.equal(page("requests",{search:"' OR 1=1 --"}).data.length,0);
assert.equal(page("webhooks",{search:"event0090000"}).data[0].id,"w0090000");
for(const extra of [{kind:"bad"},{kind:"webhooks",client_id:"client-a"},{kind:"keys",status:"failed"},{kind:"keys",cursor:"no"},{kind:"keys",search:"x".repeat(121)}]) assert.equal(parseIntegrationPage(new URLSearchParams(extra)),null);
let keys=page("keys"), seen=keys.data.length;
while(keys.pagination.has_more){keys=page("keys",{cursor:keys.pagination.next_cursor});seen+=keys.data.length;}assert.equal(seen,125);
const first=page("requests");const cursor=first.pagination.next_cursor;putR.run("new","delhivery","client-a","tracking","newref","succeeded",1,null,null,"2027-01-01T00:00:00.000Z","2027-01-01T00:00:00.000Z");assert.ok(!page("requests",{cursor}).data.some(r=>r.id==="new"));assert.equal(page("requests").data[0].id,"new");
const src=readFileSync(new URL("../src/index.ts",import.meta.url),"utf8");const route=src.slice(src.indexOf('if (route === "/integration-workspace"'),src.indexOf('if (route === "/integration-requests"'));assert.match(route,/if \(!auth\.system\)/);assert.match(route,/api_keys\.read/);assert.match(route,/webhooks\.read/);assert.match(route,/integrations\.read/);assert.match(route,/hasScope\(auth, scope\)/);assert.match(route,/bind\(\.\.\.query.args\)/);
console.log("131,285 log fixtures; old-history search, literal special characters, exact client/status isolation, full key traversal, current arrivals, permission contract passed.");