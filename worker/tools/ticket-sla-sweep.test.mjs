import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { OVERDUE_TICKET_SWEEP_SQL } from "../src/ticket-sla.ts";
import { TICKET_ATTENTION_SQL } from "../src/ticket-attention.ts";

const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const insert = db.prepare("INSERT INTO support_tickets (id, client_id, title, description, status, escalation_state, sla_due_at, assigned_to_user_id, created_by_user_id) VALUES (?, ?, 'Ticket', 'Synthetic', ?, ?, ?, 'operator', 'fixture-user')");
  return { db, insert };
}

test("SLA sweep sends overdue active tickets to Super Admin attention without reassigning", () => {
  const { db, insert } = fixture();
  try {
    insert.run("due", "client-a", "open", "normal", "2020-01-01 00:00:00");
    insert.run("resolved", "client-a", "resolved", "normal", "2020-01-01 00:00:00");
    insert.run("closed", "client-a", "closed", "normal", "2020-01-01 00:00:00");
    insert.run("manual", "client-b", "escalated", "escalated", "2020-01-01 00:00:00");
    insert.run("future", "client-b", "open", "normal", "2099-01-01 00:00:00");
    insert.run("unknown", "client-b", "open", "normal", null);
    assert.equal(db.prepare(OVERDUE_TICKET_SWEEP_SQL).run().changes, 1);
    assert.equal(db.prepare(OVERDUE_TICKET_SWEEP_SQL).run().changes, 0);
    const state = db.prepare("SELECT status, escalation_state, assigned_to_user_id FROM support_tickets WHERE id = 'due'").get();
    assert.equal(state.status, "open");
    assert.equal(state.escalation_state, "overdue");
    assert.equal(state.assigned_to_user_id, "operator");
    assert.deepEqual(db.prepare(`SELECT id FROM support_tickets WHERE status NOT IN ('closed','resolved') AND ${TICKET_ATTENTION_SQL} ORDER BY id`).all().map(row => row.id), ["due", "manual"]);
    const normal = db.prepare("SELECT id FROM support_tickets WHERE escalation_state = 'normal' ORDER BY id").all().map(row => row.id);
    assert.deepEqual(normal, ["closed", "future", "resolved", "unknown"]);
  } finally { db.close(); }
});

test("SLA sweep is indexed, bounded, and leaves excess for the next scheduled run", () => {
  const { db, insert } = fixture();
  try {
    for (let i = 0; i < 104; i++) insert.run(`batch-${i}`, "client", "open", "normal", "2020-01-01 00:00:00");
    const plan = db.prepare("EXPLAIN QUERY PLAN " + OVERDUE_TICKET_SWEEP_SQL).all();
    assert.ok(plan.some(row => /idx_tickets_sla_state.*sla_due_at/.test(row.detail)), JSON.stringify(plan));
    assert.equal(db.prepare(OVERDUE_TICKET_SWEEP_SQL).run().changes, 100);
    assert.equal(db.prepare(OVERDUE_TICKET_SWEEP_SQL).run().changes, 4);
    assert.equal(db.prepare(OVERDUE_TICKET_SWEEP_SQL).run().changes, 0);
  } finally { db.close(); }
});

test("Worker runs the SLA sweep independently on schedule, not on a ticket read", () => {
  assert.match(source, /async scheduled\([\s\S]{0,300}ctx\.waitUntil\(observeScheduledJob\(env\.DB, "support_sla", controller\.scheduledTime, \(\) => env\.DB\.prepare\(OVERDUE_TICKET_SWEEP_SQL\)\.run\(\)/);
  assert.equal((source.match(/prepare\(OVERDUE_TICKET_SWEEP_SQL\)/g) ?? []).length, 1);
});
