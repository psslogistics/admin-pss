import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const provider = await readFile(new URL("../../components/dashboard/employee-provider.tsx", import.meta.url), "utf8");
assert.match(provider, /function summaryCollectionsForPath\(pathname: string\)/);
assert.match(provider, /pathname === "\/dashboard"\) return "shipments,tickets,notifications,tasks,activity,preferences"/);
assert.match(provider, /pathname\.startsWith\("\/dashboard\/shipments"\).*return "shipments,notifications"/);
assert.match(provider, /pathname\.startsWith\("\/dashboard\/support"\).*return "tickets,notifications"/);
assert.match(provider, /pathname\.startsWith\("\/dashboard\/myTasks"\).*return "tasks,notifications"/);
assert.match(provider, /summaryCollectionsForPath\(window\.location\.pathname\)/);
console.log("Employee summary-collection contract passed (6 checks).");
