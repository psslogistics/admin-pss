import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const source = new URL("../src/index.ts", import.meta.url);
const adapter = `
authenticate = async (request) => ({
  kind: "user", userId: "synthetic", clientIds: new Set(["fixture"]),
  roles: new Set(["client"]), system: false, audience: "client",
  permissions: new Set(["reports.read","reports.export","shipments.read"]),
  scopes: new Set()
});
ensureShipmentInvoiceReferenceSchema = async () => {};
ensureWalletShipmentLinkSchema = async () => {};
rateLimited = async () => false;
`;
const bundled = await build({ stdin: {contents: await readFile(source,"utf8") + adapter,
  resolveDir: fileURLToPath(new URL(".",source)), loader:"ts"},
  write:false,bundle:true,platform:"node",format:"esm"});
const { default:worker } = await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));

test("employee totals, CSV, and client complete report agree on existing UTC date convention", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE shipments(id,client_id,pss_reference,lr_number,master_awb,provider_reference,tracking_number,provider,origin,destination,status,total_weight_kg,pieces,declared_value,created_at,edd,delivered_at,consignee,dimensions_json,is_test);
  CREATE TABLE pickup_requests(id,client_id,shipment_id,provider_reference,requested_date,requested_time_slot,pickup_address,contact_name,contact_phone,city,state,pincode,country,pieces,total_weight_kg,assigned_to_user_id,status,notes,is_test,created_at);
  CREATE TABLE billing_records(id,client_id,shipment_id,invoice_number,amount,currency,status,due_date,created_at);
  CREATE TABLE ndr_cases(id,client_id,shipment_id,reason,attempt,deadline,status,notes,created_at);
  CREATE TABLE exception_cases(id,client_id,shipment_id,category,severity,title,details,status,created_at);
  CREATE TABLE weight_reconciliations(id,client_id,shipment_id,measured_weight_kg,billable_weight_kg,status,updated_at,created_at);`);
  // Freeze SQLite CURRENT_TIMESTAMP for the undelivered case.
  const fixedSql = query => query.replaceAll("CURRENT_TIMESTAMP","'2026-12-21 09:00:00'");
  const prepare = (query,args=[]) => ({
    bind:(...next)=>prepare(query,next),
    all:()=>({results:sql.prepare(fixedSql(query)).all(...args)})
  });
  const DB = {prepare, batch:async statements=>statements.map(s=>s.all())};
  const fixtures = [
    ["cross-midnight","2026-12-20T12:00:00Z","2026-12-21T09:00:00Z",1],
    ["date-only","2026-12-20","2026-12-21T00:00:00Z",1],
    ["offset","2026-12-21T01:00:00+05:30","2026-12-21T01:00:00Z",1],
    ["same-utc-date","2026-12-21","2026-12-21T23:00:00Z",0],
    ["early","2026-12-22","2026-12-21T09:00:00Z",0],
    ["unknown",null,"2026-12-21T09:00:00Z",0],
    ["invalid","not-a-date","2026-12-21T09:00:00Z",0],
    ["open","2026-12-20T12:00:00Z",null,1],
  ];
  const insert=sql.prepare("INSERT INTO shipments(id,client_id,status,created_at,edd,delivered_at,is_test) VALUES (?,'fixture','booked','2026-12-19',?,?,0)");
  for (const [id,edd,delivered] of fixtures) insert.run(id,edd,delivered);
  sql.exec("INSERT INTO shipments(id,client_id,status,edd,delivered_at,is_test) VALUES ('foreign','other','booked','2026-12-20','2026-12-21',0),('test','fixture','booked','2026-12-20','2026-12-21',1)");
  async function get(path) {
    const response=await worker.fetch(new Request("https://isolated.test/v1"+path,{headers:{Authorization:"Bearer synthetic"}}),{DB,ENVIRONMENT:"staging"},{waitUntil(){}});
    const body=await response.json(); assert.equal(response.status,200,JSON.stringify(body)); return body;
  }
  const emp=await get("/reports/shipments?format=csv");
  const client=(await get("/reports/client-complete")).data;
  assert.equal(emp.details.length,fixtures.length);
  assert.equal(client.shipment_report.details.length,fixtures.length);
  assert.ok(client.shipments.every(row => !Object.hasOwn(row,"report_delay_days")));
  assert.equal(emp.data[0].delayed,fixtures.filter(r=>r[3]>0).length);
  const byId=rows=>Object.fromEntries(rows.map(row=>[row.id,row.delay_days]));
  const expected=Object.fromEntries(fixtures.map(([id,,,delay])=>[id,delay]));
  assert.deepEqual(byId(emp.details),expected);
  const csv=Object.fromEntries(emp.csv.split("\n").slice(1).map(line=>{const cells=line.split(",").map(s=>s.replace(/^"|"$/g,""));return[cells[0],Number(cells.at(-1))]}));
  assert.deepEqual(csv,expected);
  assert.deepEqual(byId(client.shipment_report.details),expected);
  sql.close();
});
