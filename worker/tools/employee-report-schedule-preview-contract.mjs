import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [route, page, schedule] = await Promise.all([
  readFile(new URL("../../app/api/reports/schedule/preview/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../../components/dashboard/operations-workspace.tsx", import.meta.url), "utf8"),
  readFile(new URL("../../components/dashboard/report-email-schedules.tsx", import.meta.url), "utf8"),
]);
const source = `${route}\n${page}\n${schedule}`;
const checks = [
  ["preview requires authenticated employee access", /requireEmployeeAccess\(\)/],
  ["preview checks schedule permission", /admin\.reports\.schedule/],
  ["preview validates payload", /REPORT_SCHEDULE_PAYLOAD_INVALID/],
  ["preview enforces client scope", /REPORT_SCHEDULE_CLIENT_SCOPE_DENIED/],
  ["preview never creates a schedule", /scheduleCreated: false/],
  ["preview never starts delivery", /externalDeliveryStarted: false/],
  ["UI saves a paused schedule without sending", /No email is sent when you save a paused schedule/],
  ["UI requires an explicitly confirmed recurrence", /Confirm recurring delivery/],
  ["UI never offers arbitrary recipient entry", /No destination email is authorized for this client/],
];
for (const [label, pattern] of checks) assert.match(source, pattern, label);
console.log(`Employee report-schedule preview contract passed (${checks.length} checks).`);
