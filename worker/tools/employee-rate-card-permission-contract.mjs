import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ui = await readFile(new URL("../../components/dashboard/employee-rate-cards-client.tsx", import.meta.url), "utf8");
const page = await readFile(new URL("../../app/dashboard/rate-cards/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../../app/api/rate-cards/route.ts", import.meta.url), "utf8");

const checks = [
  ["UI reads effective rate-card management permission", /const \{ clients, can \} = useEmployee\(\);[\s\S]*canManage = can\("admin\.rate_cards\.manage"\)/],
  ["UI hides upload surface without management permission", /canManage && <section[\s\S]*Save rate card/],
  ["UI explains the read-only boundary", /Rate-card management is restricted to employees with the assigned-client management permission/],
  ["page protects rate-card reads", /requireEmployeePermission\("admin\.rate_cards\.view"\)/],
  ["API protects writes with manage permission", /async function access\(clientId\?\: string, requiredPermission = "admin\.rate_cards\.manage"\)/],
  ["API keeps reads on view permission", /access\(undefined, "admin\.rate_cards\.view"\)/],
];

for (const [label, pattern] of checks) assert.match(`${ui}\n${page}\n${api}`, pattern, label);
console.log(`employee-rate-card-permission-contract: ${checks.length}/${checks.length} passed`);
