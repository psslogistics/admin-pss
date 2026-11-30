import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ui = await readFile(new URL("../../components/dashboard/operations-workspace.tsx", import.meta.url), "utf8");
const worker = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");

const checks = [
  ["booking header control requires booking-create permission", /mode === "booking" && can\("admin\.booking\.create"\)/],
  ["booking card control requires booking-create permission", /mode !== "booking" \|\| can\("admin\.booking\.create"\)/],
  ["pickup card control requires pickup-create permission", /mode !== "pickup" \|\| can\("admin\.pickup\.create"\)/],
  ["worker maps shipment creation to booking-create permission", /shipments\.create[\s\S]*admin\.booking\.create/],
];

for (const [label, pattern] of checks) assert.match(`${ui}\n${worker}`, pattern, label);
console.log(`employee-booking-create-ui-permission-contract: ${checks.length}/${checks.length} passed`);
