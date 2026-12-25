import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";

const entry = new URL("../src/index.ts", import.meta.url);
const source = await readFile(entry, "utf8");
const adapters = `
authenticate = async (req) => ({
  kind: req.headers.get("x-test-kind") || "user", userId: "fixture-user", clientId: "a", clientIds: new Set(["a"]),
  system: false, audience: req.headers.get("x-test-audience") || "client",
  roles: new Set([req.headers.get("x-test-audience") === "employee" ? "employee" : "client"]), permissions: new Set(["shipments.read"]), scopes: new Set(["shipments.read"]),
});
ensureShipmentInvoiceReferenceSchema = async () => {};
ensureWalletShipmentLinkSchema = async () => {};
rateLimited = async () => false;
safeProviderRequest = async (env,provider,operation,payload,_id,clientId) => env.syntheticProvider(provider,operation,payload,clientId);
`;
const bundle = await build({stdin:{contents:source+adapters,resolveDir:fileURLToPath(new URL(".",entry)),loader:"ts"},bundle:true,write:false,format:"esm",platform:"node"});
const {default:worker} = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("Client register searches older pages and literal references without leaving its tenant", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE shipments(id PRIMARY KEY, client_id, pss_reference, order_id, invoice_reference, tracking_number, lr_number, master_awb, box_awbs_json, provider_reference, provider_booking_id, provider_pickup_id, provider_sync_status, status, provider, origin, destination, origin_address_json, destination_address_json, consignee, total_weight_kg, weight_override_kg, weight_source, weight_updated_at, pieces, edd, delivered_at, created_at, updated_at, dimensions_json, provider_booking_payload_json, is_test);
    CREATE TABLE pickup_requests(id PRIMARY KEY, shipment_id, client_id, provider_reference, is_test, created_at);
    CREATE TABLE pickup_request_shipments(pickup_id,shipment_id,client_id,PRIMARY KEY(pickup_id,shipment_id));
    CREATE TABLE shipment_documents(id PRIMARY KEY, shipment_id, client_id, original_filename, created_at);
  `);
  const insert = sql.prepare("INSERT INTO shipments (id,client_id,pss_reference,order_id,invoice_reference,box_awbs_json,provider_booking_id,provider_pickup_id,status,origin,origin_address_json,destination_address_json,created_at,provider_booking_payload_json,is_test) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  for(let i=0;i<56;i++) insert.run("item-"+String(i).padStart(2,"0"),"a","PSS-REF-"+i,"ORDER-"+i,i===0?"invoice-100%_'xyz":null,i===0?'["BOX-WAYBILL-0"]':null,i===0?"booking-only":null,i===0?"pickup-only":null,"booked","Test City",i===0?'{"name":"Fixture Consignor"}':null,i===0?'{"name":"Fixture Consignee"}':null,"2026-12-"+String(i<28?i+1:i-27).padStart(2,"0")+" "+(i<28?"00":"12")+":00:00",i===0?'{"invoice_number":"old","secrets":"not-for-return"}':"malformed",0);
  // Make the only matching real row older than the fifty-row first page.
  sql.exec(`UPDATE shipments SET created_at='2026-11-01' WHERE id='item-00';
    INSERT INTO shipments(id,client_id,pss_reference,status,created_at,is_test) VALUES ('other','b','PSS-REF-0','booked','2026-12-20',0),('test','a','PSS-REF-0','booked','2026-12-20',1);
    INSERT INTO pickup_requests VALUES ('right','item-00','a','PUR-unique',0,'2026-11-01'),('foreign','item-00','b','FOREIGN-PUR',0,'2026-12-20'),('hidden','item-00','a','HIDDEN-PUR',1,'2026-12-21');
    INSERT INTO shipment_documents VALUES ('pod','item-00','a','delhivery-pod-item-00.pdf','2026-11-01'),('foreign-pod','item-00','b','delhivery-pod-item-00.pdf','2026-12-21');`);
  const prep=(query,args=[])=>({bind:(...params)=>prep(query,params),all:()=>({results:sql.prepare(query).all(...args)}),first:()=>sql.prepare(query).get(...args)});
  async function get(params, audience = "client") {
    const response = await worker.fetch(new Request("https://fixture.test/v1/shipments?"+new URLSearchParams(params),{headers:{"x-test-audience":audience}}),{DB:{prepare:prep},ENVIRONMENT:"staging"},{waitUntil(){}});
    return {status:response.status, body:await response.json()};
  }
  sql.exec(`INSERT INTO pickup_requests VALUES ('group','item-01','a','GROUP-REF-unique',0,'2026-12-01'),('group-foreign','other','b','FOREIGN-GROUP',0,'2026-12-25'),('group-bad-link','item-02','a','BAD-LINK-GROUP',0,'2026-12-25'),('group-hidden','test','a','QA-GROUP',1,'2026-12-25');
    INSERT INTO pickup_request_shipments VALUES ('group','item-01','a'),('group','item-03','a'),('group','test','a'),('group-foreign','item-03','a'),('group-bad-link','item-03','b'),('group-hidden','item-03','a');`);
  const grouped=await get({view:"client_register",search:"GROUP-REF-unique"});assert.equal(grouped.status,200,JSON.stringify(grouped.body));assert.deepEqual(grouped.body.data.map(r=>r.id).sort(),['item-01','item-03']);assert.ok(grouped.body.data.every(r=>r.pickup_reference==='GROUP-REF-unique'));
  for(const term of ['FOREIGN-GROUP','QA-GROUP'])assert.equal((await get({view:'client_register',search:term})).body.data.length,0);
  const mismatchedLink=await get({view:'client_register',search:'BAD-LINK-GROUP'});assert.deepEqual(mismatchedLink.body.data.map(r=>r.id),['item-02']);
  const page=await get({view:"client_register",status:"booked"});
  assert.equal(page.status,200,JSON.stringify(page.body));
  assert.equal(page.body.data.length,50);
  assert.equal(page.body.pagination.total,56);
  assert.equal(page.body.pagination.has_more,true);
  const second=await get({view:"client_register",offset:String(page.body.pagination.next_offset)});
  assert.equal(second.body.data.length,6);
  assert.equal(second.body.data.at(-1).id,"item-00");
  assert.equal(second.body.data.find(row=>row.id==="item-00").submitted_invoice_reference,"invoice-100%_'xyz");
  assert.equal(second.body.data.find(row=>row.id==="item-01")?.submitted_invoice_reference ?? null,null);
  sql.exec(`UPDATE shipments SET provider_booking_payload_json='{"invoice_number":"FJ-ORIGINAL"}' WHERE id='item-01'`);
  const legacy=await get({view:"client_register",search:"ORDER-1"});
  assert.equal(legacy.body.data.find(row=>row.id==="item-01").submitted_invoice_reference,"FJ-ORIGINAL");
  for(const term of ["PSS-REF-0","invoice-100%_'xyz","ORDER-0","BOX-WAYBILL-0","booking-only","pickup-only","PUR-unique","Fixture Consignor","Fixture Consignee"]) {
    const result=await get({view:"client_register",search:term});
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.deepEqual(result.body.data.map(row=>row.id),["item-00"],term);
    assert.equal(result.body.data[0].pickup_reference,"PUR-unique");
    assert.equal(result.body.data[0].pod_document_id,"pod");
    assert.equal(result.body.data[0].invoice_number,"invoice-100%_'xyz");
    assert.ok(!Object.hasOwn(result.body.data[0],"provider_booking_payload_json"));
  }
  for(const term of ["FOREIGN-PUR","HIDDEN-PUR","%_%","not-for-return"]) {
    assert.equal((await get({view:"client_register",search:term})).body.data.length,0,term);
  }
  assert.equal((await get({search:"BOX-WAYBILL-0"})).body.data.length,0);
  // Generic register uses exactly the same status, search, tenant and QA
  // visibility filter for the page and total, including a past-last-page read.
  const filtered=await get({view:"register",client_id:"a",status:"booked",search:"PSS-REF-0"});
  assert.equal(filtered.status,200,JSON.stringify(filtered.body));
  assert.deepEqual(filtered.body.data.map(row=>row.id),["item-00"]);
  assert.equal(filtered.body.pagination.total,1);
  const filteredPast=await get({view:"register",client_id:"a",status:"booked",search:"PSS-REF-0",offset:"50"});
  assert.equal(filteredPast.status,200,JSON.stringify(filteredPast.body));assert.equal(filteredPast.body.data.length,0);assert.equal(filteredPast.body.pagination.total,1);
  const filteredEmpty=await get({view:"register",client_id:"a",status:"delivered",search:"PSS-REF-0"});
  assert.equal(filteredEmpty.status,200,JSON.stringify(filteredEmpty.body));assert.equal(filteredEmpty.body.pagination.total,0);
  assert.equal((await get({view:"client_register"},"employee")).status,403);
  sql.close();
});

// Exercise the actual shipment detail HTTP handler, not an isolated parser.
test("Client shipment detail exposes only the immutable, tenant-scoped known payment mode; legacy API and staff unchanged", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(`CREATE TABLE shipments(id PRIMARY KEY, client_id, pss_reference, order_id, invoice_reference, tracking_number, lr_number, master_awb, box_awbs_json, provider_reference, provider_booking_id, provider_pickup_id, provider_sync_status, status, provider, provider_account_id, description, origin, destination, origin_address_json, destination_address_json, consignee, declared_value, total_weight_kg, weight_override_kg, weight_source, weight_updated_at, pieces, edd, delivered_at, created_at, updated_at, dimensions_json, provider_booking_payload_json, is_test);
      CREATE TABLE pickup_requests(id PRIMARY KEY,shipment_id,client_id,provider_reference,status,requested_date,requested_time_slot,is_test,created_at);
      CREATE TABLE pickup_request_shipments(pickup_id,shipment_id,client_id,PRIMARY KEY(pickup_id,shipment_id));
      CREATE TABLE pricing_provider_costs(shipment_id,provider_status);
      CREATE TABLE pricing_shipment_snapshots(shipment_id UNIQUE,client_id,original_client_breakdown_json,client_breakdown_json);
      CREATE TABLE api_key_usage(id,api_key_id,client_id,endpoint,method,status_code,bytes_in,bytes_out,request_id);`);
    const ship=sql.prepare("INSERT INTO shipments(id,client_id,pss_reference,provider,status,is_test,provider_booking_payload_json) VALUES(?,?,?,'delhivery','booked',?,?)");
    const snapshot=sql.prepare("INSERT INTO pricing_shipment_snapshots VALUES(?,?,?,?)");
    const cases=[['prepaid','a',0,'{"client_payment_mode":"prepaid","private":"never expose"}','prepaid'],['cod','a',0,'{"client_payment_mode":" COD "}','cod'],['topay','a',0,'{"client_payment_mode":"To-pay"}','to_pay'],['unknown','a',0,'{"client_payment_mode":"other"}',undefined],['blank','a',0,'{"client_payment_mode":""}',undefined],['malformed','a',0,'malformed',undefined],['missing','a',0,null,undefined],['mismatch','a',0,'{"client_payment_mode":"cod"}',undefined],['foreign','b',0,'{"client_payment_mode":"cod"}',undefined],['hidden','a',1,'{"client_payment_mode":"cod"}',undefined]];
    for(const [id,client,hidden,raw] of cases){ship.run(id,client,'REF-'+id,hidden,'{"payment_mode":"cod","secret":"retry payload"}');if(raw!==null)snapshot.run(id,id==='mismatch'?'b':client,raw,'{"client_payment_mode":"prepaid"}');}
    sql.exec(`UPDATE shipments SET provider_booking_id='fixture-job',provider_account_id='fixture-account' WHERE id IN ('cod','prepaid');
      INSERT INTO pickup_requests VALUES ('own','cod','a','PUR-own','requested','2026-12-25','09:00',0,'2026-12-25'),
      ('foreign','cod','b','PUR-foreign','foreign-status','foreign-date','foreign-slot',0,'2026-12-26'),
      ('qa','cod','a','PUR-qa','qa-status','qa-date','qa-slot',1,'2026-12-27'),
      ('foreign-only','unknown','b','PUR-other','foreign-status','foreign-date','foreign-slot',0,'2026-12-25'),
      ('qa-own','hidden','a','PUR-test-own','requested','2026-12-25','09:00',1,'2026-12-25'),
      ('qa-other','hidden','b','PUR-test-other','qa-other','qa-other','qa-other',1,'2026-12-26'),
      ('qa-wrong-class','hidden','a','PUR-wrong-class','wrong-class','wrong-class','wrong-class',0,'2026-12-27');`);
    sql.exec(`INSERT INTO pickup_requests VALUES ('group','cod','a','PUR-group-own','grouped','2026-12-25','10:00',0,'2026-12-24'),
      ('group-foreign','foreign','b','PUR-group-foreign','foreign-status','foreign-date','foreign-slot',0,'2026-12-28'),
      ('group-qa','hidden','a','PUR-group-qa','qa-status','qa-date','qa-slot',1,'2026-12-24 23:00'),
      ('bad-link','blank','a','PUR-group-bad-link','bad-status','bad-date','bad-slot',0,'2026-12-28');
      INSERT INTO pickup_request_shipments VALUES ('group','cod','a'),('group','prepaid','a'),('group-foreign','prepaid','a'),('group-qa','prepaid','a'),('bad-link','prepaid','b'),('group-foreign','unknown','a'),('group-qa','unknown','a'),('bad-link','unknown','b');`);
    const calls=[];
    const syntheticProvider=async(provider,operation,payload,clientId)=>{calls.push({provider,operation,payload,clientId});return {enabled:true,status:'accepted'};};
    const prep=(query,args=[])=>({bind:(...params)=>prep(query,params),all:()=>({results:sql.prepare(query).all(...args)}),first:()=>sql.prepare(query).get(...args),run:()=>sql.prepare(query).run(...args)});
    async function detail(id,audience='client',kind='user',refresh=false){
      const resp=await worker.fetch(new Request('https://fixture.test/v1/shipments/'+id+(refresh?'?refresh_provider=1':''),{headers:{'x-test-audience':audience,'x-test-kind':kind}}),{DB:{prepare:prep},ENVIRONMENT:'staging',syntheticProvider},{waitUntil(){}});
      return {status:resp.status,body:await resp.json()};
    }
    for(const [id,,, ,expected] of cases){const res=await detail(id);if(id==='foreign'||id==='hidden'){assert.equal(res.status,404,id);continue;}assert.equal(res.status,200,JSON.stringify(res.body));assert.equal(res.body.data.payment_mode,expected,id);assert.ok(!Object.hasOwn(res.body.data,'product_type'));assert.ok(!Object.hasOwn(res.body.data,'service_type'));assert.doesNotMatch(JSON.stringify(res.body),/never expose|retry payload|original_client_breakdown_json|provider_booking_payload_json/);}
    for(const [audience,kind] of [['employee','user'],['client','api']]){const res=await detail('cod',audience,kind);assert.equal(res.status,200,JSON.stringify(res.body));assert.ok(!Object.hasOwn(res.body.data,'payment_mode'));}
    for(const [audience,kind] of [['client','user'],['employee','user'],['client','api']]) for(const refresh of [false,true]) {
      const res=await detail('cod',audience,kind,refresh);assert.equal(res.status,200,JSON.stringify(res.body));
      assert.deepEqual([res.body.data.pickup_reference,res.body.data.pickup_status,res.body.data.pickup_scheduled_date,res.body.data.pickup_time_slot],['PUR-own','requested','2026-12-25','09:00']);
      assert.doesNotMatch(JSON.stringify(res.body),/PUR-foreign|PUR-qa|foreign-status|qa-status/);
    }
    for(const [audience,kind] of [['client','user'],['employee','user'],['client','api']]) for(const refresh of [false,true]) {
      const res=await detail('prepaid',audience,kind,refresh);assert.equal(res.status,200,JSON.stringify(res.body));
      assert.deepEqual([res.body.data.pickup_reference,res.body.data.pickup_status,res.body.data.pickup_scheduled_date,res.body.data.pickup_time_slot],['PUR-group-own','grouped','2026-12-25','10:00']);
      assert.doesNotMatch(JSON.stringify(res.body),/PUR-group-foreign|PUR-group-qa|PUR-group-bad-link/);
    }
    assert.equal(calls.length,6,'synthetic provider refresh reached direct/grouped branches for all three actors');
    assert.ok(calls.every(c=>c.provider==='delhivery'&&c.operation==='shipment_status'&&c.clientId==='a'&&['cod','prepaid'].includes(c.payload.shipment_id)&&c.payload.provider_account_id==='fixture-account'));
    const foreignOnly=await detail('unknown');assert.deepEqual([foreignOnly.body.data.pickup_reference,foreignOnly.body.data.pickup_status,foreignOnly.body.data.pickup_scheduled_date,foreignOnly.body.data.pickup_time_slot],[null,null,null,null]);
    const staffQa=await detail('hidden','employee','user');assert.equal(staffQa.status,200);assert.equal(staffQa.body.data.pickup_reference,'PUR-test-own');assert.equal(staffQa.body.data.pickup_status,'requested');
    assert.equal((await detail('hidden','client','api')).status,404);
  }finally{sql.close();}
});