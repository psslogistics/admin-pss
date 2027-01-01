import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const source=readFileSync(new URL("../src/index.ts",import.meta.url),"utf8");
const statements=Array.from(source.matchAll(/env\.DB\.prepare\("(UPDATE weight_reconciliations SET measured_weight_kg = [^"]+provider_weight_received_at[^"]+)"\)\.bind/g),m=>m[1]);
assert.equal(statements.length,2,"both provider receipt paths must use the same window semantics");
function fixture() {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE weight_reconciliations(id TEXT, shipment_id TEXT, client_id TEXT, measured_weight_kg REAL, courier_billed_weight_kg REAL, billable_weight_kg REAL, provider_weight_received_at TEXT, client_dispute_deadline_at TEXT, provider_dispute_status TEXT, status TEXT NOT NULL, updated_at TEXT)");
  db.exec("INSERT INTO weight_reconciliations(id,shipment_id,client_id,status) VALUES ('r','s','c','pending')");
  return db;
}
const read=db=>db.prepare("SELECT * FROM weight_reconciliations WHERE id='r'").get();
const apply=(db,ix,kg=23)=>db.prepare(statements[ix]).run(...(ix===0?[kg,kg,kg,"s","c"]:[kg,kg,kg,"received","r"]));
for(const ix of [0,1]) {
 test(`provider path ${ix+1}: initializes a single 24-hour window`,()=>{
  const db=fixture();
  apply(db,ix);
  const r=read(db);
  assert.equal(r.status,"measured");
  assert.equal(Date.parse(r.client_dispute_deadline_at.replace(" ","T")+"Z")-Date.parse(r.provider_weight_received_at.replace(" ","T")+"Z"),86400000);
  db.close();
 });
 test(`provider path ${ix+1}: preserves historical receipt, deadline and resolved/dispute state`,()=>{
  const db=fixture();
  db.exec("UPDATE weight_reconciliations SET provider_weight_received_at='2026-11-02 12:00:00',client_dispute_deadline_at='2026-11-03 12:00:00',status='resolved',provider_dispute_status='recovered'");
  if (ix===1) assert.throws(()=>apply(db,ix,40),/NOT NULL constraint failed: weight_reconciliations.status/);
  else apply(db,ix,40);
  const r=read(db);
  assert.equal(r.provider_weight_received_at,"2026-11-02 12:00:00");
  assert.equal(r.client_dispute_deadline_at,"2026-11-03 12:00:00");
  assert.equal(r.status,"resolved");
  assert.equal(r.provider_dispute_status,"recovered");
  assert.equal(r.measured_weight_kg,null);
  db.close();
 });
 test(`provider path ${ix+1}: missing historical deadline derives from existing receipt, not refresh`,()=>{
  const db=fixture();
  db.exec("UPDATE weight_reconciliations SET provider_weight_received_at='2026-11-02 12:00:00'");
  apply(db,ix);
  const r=read(db);
  assert.equal(r.provider_weight_received_at,"2026-11-02 12:00:00");
  assert.equal(r.client_dispute_deadline_at,"2026-11-03 12:00:00");
  db.close();
 });
 test(`provider path ${ix+1}: a legacy deadline alone remains unchanged`,()=>{
  const db=fixture();
  db.exec("UPDATE weight_reconciliations SET client_dispute_deadline_at='2026-11-03 12:00:00'");
  apply(db,ix);
  assert.equal(read(db).client_dispute_deadline_at,"2026-11-03 12:00:00");
  db.close();
 });
}
test("provider update returns recorded dates; malformed dispute deadlines fail closed",()=>{
 assert.match(source,/SELECT provider_weight_received_at, client_dispute_deadline_at, status, provider_dispute_status FROM weight_reconciliations WHERE id = \? AND client_id = \?/);
 assert.match(source,/provider_weight_received_at: weightTimestampIso\(recordedWindow\?\.provider_weight_received_at\)/);
 assert.match(source,/client_dispute_deadline_at: weightTimestampIso\(recordedWindow\?\.client_dispute_deadline_at\)/);
 assert.match(source,/const deadlineIso = weightTimestampIso\(deadline.deadline_at\)/);
 assert.match(source,/!deadlineIso \|\| Date.parse\(deadlineIso\) <= Date.now\(\)/);
 assert.doesNotMatch(source,/provider_weight_received_at: new Date\(\).toISOString\(\)/);
});
