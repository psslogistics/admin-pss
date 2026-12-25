import http from "node:http";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { randomUUID, webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { SOURCE_REVIEW_RULES } from "../worker/src/client-charge-overrides.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const workerTest = await fs.readFile(new URL("../worker/tools/staging-rate-card-http.test.mjs", import.meta.url), "utf8");
// Reuse only the isolated D1 initialization and Worker fixture exports, never its runner.
const testStart = workerTest.indexOf('test("isolated Worker HTTP');
const fakeAuthStart = workerTest.indexOf("function authFetch(");
const fakeAuthEnd = workerTest.indexOf("async function workerForTest()");
assert(fakeAuthStart > 0 && fakeAuthEnd > fakeAuthStart && testStart > fakeAuthEnd);
const fixture = workerTest.slice(0, testStart).replace(workerTest.slice(fakeAuthStart, fakeAuthEnd), "const authFetch = (...args) => globalThis.__PSS_PILOT_AUTH(...args);")
  .replace('const bundlePath = path.join(os.tmpdir(), "pss-staging-worker-test.mjs");','const bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), "pss-local-pilot-")); const bundlePath = path.join(bundleDir, "worker.mjs");')
  .replace('return { db, apiKey, request, restore: () => { globalThis.fetch = originalFetch; } };','return { db, apiKey, request, restore: async () => { globalThis.fetch = originalFetch; db.db.close(); await fs.rm(bundlePath, { force: true }); await fs.rmdir(bundleDir); } };')
  + "\nexport { workerForTest, CLIENT_ID, USER_ID };";
assert(fixture.includes("pss-local-pilot-") && fixture.includes("await fs.rmdir(bundleDir)"), "Worker test fixture contract changed");
const fixturePath = path.join(root, "worker", "tools", "staging-rate-card-http.test.mjs");
const { outputFiles } = await build({
  stdin: { contents: fixture.replaceAll("import.meta.url", JSON.stringify(new URL("../worker/tools/staging-rate-card-http.test.mjs", import.meta.url).href)), sourcefile: fixturePath, resolveDir: root, loader: "js" },
  platform: "node", bundle: true, format: "esm", packages: "external", write: false,
});
// Resolve the bundled fixture's package import explicitly before loading it in memory.
const requireEsbuild = import.meta.resolve("esbuild");
const moduleCode = outputFiles[0].text.replaceAll('from "esbuild"', "from " + JSON.stringify(requireEsbuild));
const {workerForTest, CLIENT_ID, USER_ID} = await import("data:text/javascript;base64," + Buffer.from(moduleCode).toString("base64"));

const master = await fs.readFile(new URL("../../master-pss/app/api/admin/rate-cards/route.ts", import.meta.url), "utf8");
const parser = master.slice(master.indexOf("const allowed"), master.indexOf("export async function GET"));
const upload = master.slice(master.indexOf("export async function POST"), master.indexOf("export async function PATCH"));
assert(parser && upload);
const code = ts.transpileModule(parser + "\n" + upload.replace("export async function POST", "async function POST") + "\nglobalThis.post = POST;", {
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.Script},
}).outputText;

const standard = ["N1","N2","N3","N4","C1","C2","W1","W2","S1","S2","S3","S4","E1","E2","NE1","NE2"];
const legacy = ["N1","N2","E","NE","W1","W2","S1","S2","Central"];
const matrixFor = (zones, amount) => zones.flatMap((origin_zone) => zones.map((destination_zone) => ({origin_zone,destination_zone,rate_per_kg:amount})));
const charges = [
  {code:"docket",label:"Docket",calculation_type:"fixed",value:50,basis:"freight",display_order:10},
  {code:"fuel",label:"Fuel",calculation_type:"percent",value:10,basis:"freight_plus_docket",display_order:20},
  {code:"minimum_freight",label:"Minimum",calculation_type:"minimum",value:350,basis:"freight_plus_docket",display_order:60},
];
const respond=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
let busy=false;
async function run() {
  const cards=new Map(), files=new Map(), audit=[];
  const admin={
    from(table) {
      const filters={}; let pending; let operation="read";
      return {
        select(){return this;},
        eq(key,value){filters[key]=value;return this;},
        async maybeSingle() {
          if(table==="client_accounts") return {data:filters.id===CLIENT_ID?{id:CLIENT_ID}:null};
          if(table==="rate_cards") {
            const current=filters.client_id===CLIENT_ID?cards.get(filters.account_code)??null:null;
            const matched=current && Object.entries(filters).every(([key,value])=>current[key]===value);
            if(operation==="update"){
              assert.equal(pending?.client_id,CLIENT_ID);
              if(!matched)return {data:null};
              const row={...current,...pending};
              cards.set(row.account_code,row);return {data:row};
            }
            assert.equal(operation,"read");
            return {data:matched?current:null};
          }
          throw Error("Unexpected fixture table: "+table);
        },
        update(row){assert.equal(table,"rate_cards");pending=row;operation="update";return this;},
        insert(row){
          if(table==="admin_audit_events"){audit.push(row);return Promise.resolve({});}
          assert.equal(table,"rate_cards");pending=row;operation="insert";return this;
        },
        async single(){
          assert.equal(table,"rate_cards");assert.equal(operation,"insert");assert.equal(pending?.client_id,CLIENT_ID);
          if(cards.has(pending.account_code))return {data:null,error:{code:"23505"}};
          const row={id:randomUUID(),...pending};
          cards.set(row.account_code,row);return {data:row};
        },
      };
    },
    storage:{from(bucket){assert.equal(bucket,"rate-cards");return {
      async upload(key,file){files.set(key,Buffer.from(await file.arrayBuffer()));return {};},
      async remove(keys){for(const key of keys) files.delete(key);return {};},
    };}},
  };
  const context=vm.createContext({TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,Blob,Response,DecompressionStream,File,
    crypto:{randomUUID,subtle:webcrypto.subtle},NextResponse:{json:(body,init)=>respond(body,init?.status??200)},requireSuperAdmin:async()=>({userId:USER_ID}),createAdminClient:()=>admin});
  vm.runInContext(code,context);
  globalThis.__PSS_PILOT_AUTH = (input) => {
    const url=new URL(String(input));
    assert.equal(url.origin,"http://isolated.test","Network calls outside the isolated fixture are forbidden");
    if(url.pathname==="/rest/v1/rpc/get_auth_context") return Promise.resolve(respond({
      user_id:USER_ID,profile_status:"active",employment_status:"active",roles:[{role_code:"super_admin",scope:"system"}],permissions:[],active_client_ids:[CLIENT_ID],audience:"system",
    }));
    if(url.pathname==="/rest/v1/rate_cards"){
      const get = (key) => url.searchParams.get(key)?.replace(/^eq\./,"");
      return Promise.resolve(respond([...cards.values()].filter(row => row.id===get("id") && row.client_id===get("client_id") && row.account_code===get("account_code"))));
    }
    throw Error("Unknown fixture endpoint "+url.pathname);
  };
  let worker;
  function csv(zones,amount,broken=false) {
    return ["From,"+zones.join(","),...zones.map((z,i)=>[z,...zones.map((_,j)=>broken&&i===0&&j===0?"":amount)].join(","))].join("\n");
  }
  async function uploadFixture(account,zones,amount,preview=false,broken=false,invalidReview=false){
    const f=new FormData();
    f.set("clientId",CLIENT_ID);f.set("accountCode",account);
    f.set("validateOnly","true");
    f.set("file",new File([csv(zones,amount,broken)],"PSS-SYNTHETIC-"+account+".csv",{type:"text/csv"}));
    const reviewed=await context.post({formData:async()=>f});
    if(preview || reviewed.status!==200)return reviewed;
    const proof=(await reviewed.json()).preview;
    assert.match(proof.fileHash,/^[a-f0-9]{64}$/);
    assert.match(proof.reviewFingerprint,/^[a-f0-9]{64}$/);
    f.delete("validateOnly");
    f.set("reviewedFileHash",invalidReview?"0".repeat(64):proof.fileHash);
    f.set("reviewedSourceRevision",proof.sourceRevision??"none");
    f.set("reviewedFingerprint",proof.reviewFingerprint);
    return context.post({formData:async()=>f});
  }
  try {
    worker=await workerForTest();
    const preview=await uploadFixture("other",standard,3,true);
    assert.equal(preview.status,200);assert.equal((await preview.json()).preview.laneCount,256);
    assert.equal(cards.size,0);assert.equal(files.size,0);
    const unreviewed=await uploadFixture("other",standard,3,false,false,true);
    assert.equal(unreviewed.status,409,"A different reviewed file cannot be saved");
    assert.equal(cards.size,0);assert.equal(files.size,0);assert.equal(audit.length,0);
    const source=await uploadFixture("other",standard,3);
    assert.equal(source.status,201);const fallback=(await source.json()).rateCard;
    const exactSource=await uploadFixture("04",legacy,11);
    assert.equal(exactSource.status,201);const exact=(await exactSource.json()).rateCard;
    const publish=(rate_matrices,source_rate_card_ids,id)=>worker.request("/v1/pricing/versions",{method:"POST",headers:{"Idempotency-Key":id},body:JSON.stringify({
      client_id:CLIENT_ID,source_rate_card_ids,rate_matrices,charge_rules:charges,status:"active",
    })});
    const fallbackMatrix=fallback.normalized_matrix_json;
    assert.equal(fallbackMatrix.length,256);
    const expected=new Map(matrixFor(standard,3).map((x)=>[x.origin_zone+"->"+x.destination_zone,x.rate_per_kg]));
    for (const x of fallbackMatrix) assert.equal(x.rate_per_kg,expected.get(x.origin_zone+"->"+x.destination_zone));
    assert.equal(exact.normalized_matrix_json.length,81);
    const combined=await publish({other:fallbackMatrix,"04":exact.normalized_matrix_json},{other:fallback.id,"04":exact.id},"local-pilot-combined");
    assert.equal(combined.status,409,"an unreviewed exact workbook must not be activated");
    const baseline=await publish({other:fallbackMatrix},{other:fallback.id},"local-pilot-baseline");
    assert.equal(baseline.status,201,await baseline.clone().text());
    const baselineVersion=(await baseline.json()).data.id;
    async function quote(account,version){
      const response=await worker.request("/v1/pricing/quotes",{method:"POST",body:JSON.stringify({
        client_id:CLIENT_ID,account_code:account,origin_pincode:"110001",destination_pincode:"201301",actual_weight_kg:20,volumetric_weight_kg:0,invoice_value:1000,preview_only:true,
      })});
      assert.equal(response.status,200,await response.clone().text());
      const body=(await response.json()).data;
      assert.equal(body.versionId,version);assert.equal(body.pricing_matrix_scope,account);
      return {freight:body.lines.find((x)=>x.code==="freight").amount,lines:body.lines};
    }
    const shared=await quote("other",baselineVersion);assert.equal(shared.freight,60);
    const reviewed={
      client_id:CLIENT_ID,account_scope:"04",source_rate_card:{id:exact.id,updated_at:exact.updated_at},
      gst_percent:18,minimum_weight_kg:20,volumetric_divisor:5000,
      overrides:SOURCE_REVIEW_RULES.map(code=>{
        const rule=charges.find(x=>x.code===code);
        return rule ? {...rule,enabled:true} : {code,label:code,calculation_type:"fixed",basis:"freight",value:0,enabled:false};
      }),
    };
    const review=(data,id)=>worker.request("/v1/pricing/versions/"+baselineVersion+"/client-charges",{method:"POST",headers:{"Idempotency-Key":id},body:JSON.stringify({...reviewed,...data})});
    const compare=await review({preview_only:true},"local-pilot-compare");
    assert.equal(compare.status,200,await compare.clone().text());
    const comparison=(await compare.json()).data;
    assert.ok(comparison.token);assert.ok(comparison.cases.length>0);
    assert.deepEqual(await quote("other",baselineVersion),shared,"review must not activate a tariff");
    const active=await review({review_token:comparison.token},"local-pilot-activate-exact");
    assert.equal(active.status,201,await active.clone().text());
    const version=(await active.json()).data.id;
    const before=await quote("04",version);assert.equal(before.freight,220);assert.deepEqual(await quote("other",version),shared);
    const bad=await uploadFixture("other",standard,3,false,true);assert.equal(bad.status,400);
    assert.equal(cards.size,2);assert.equal(files.size,2);assert.equal(audit.length,2);
    const invalid=await publish({other:fallbackMatrix.slice(0,-1)},{other:fallback.id},"local-pilot-bad");
    assert.equal(invalid.status,400);assert.deepEqual(await quote("04",version),before);
    return {ok:true,environment:"isolated loopback; temporary synthetic data",
      checks:["256-lane preview changed nothing","Rejected mismatched review digest without saving","Saved two synthetic source cards using exact preview proof","Blocked combined activation without exact-courier review","Activated shared baseline, then compared and activated the exact courier without changing shared pricing","Rejected malformed source and incomplete publication","Exact-account quote was unchanged after rejection"],
      version,standardFreight:60,exactFreight:220};
  } finally {try {await worker?.restore();} finally {delete globalThis.__PSS_PILOT_AUTH;}}
}

const ui=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PSS Isolated Staging</title>
<style>body{font:16px system-ui;color:#142239;background:#f5f7fa;max-width:45rem;margin:7vh auto;padding:0 1.25rem}article{background:white;padding:2rem;border:1px solid #d7e0ee;border-radius:14px}button{background:#114eac;color:#fff;padding:.7rem 1rem;border:0;border-radius:8px;font:inherit}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5}small{color:#475b77}</style>
<article><small>LOOPBACK ONLY · SYNTHETIC DATA</small><h1>PSS Isolated Staging</h1><p>Exercise the rate-card importer and Worker together in disposable storage. This is the staging test console, not the production panel.</p>
<button type="button">Run rate-card pilot</button><pre aria-live="polite">Ready.</pre></article>
<script>const button=document.querySelector("button"),output=document.querySelector("pre");button.onclick=async()=>{button.disabled=true;output.textContent="Running...";try{const result=await fetch("/pilot",{method:"POST",headers:{"x-pss-test":"1"}});const body=await result.json();output.textContent=JSON.stringify(body,null,2);}catch(error){output.textContent=String(error);}finally{button.disabled=false;}};</script></html>`;
const port=Number(process.env.PSS_PILOT_PORT??"8791");
assert(Number.isInteger(port)&&(port===0||port>1023)&&port<65536);
const server=http.createServer(async(req,res)=>{
  const send=(status,type,body)=>{res.writeHead(status,{"content-type":type,"cache-control":"no-store","x-content-type-options":"nosniff","content-security-policy":"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end(body);};
  const json=(status,body)=>send(status,"application/json",JSON.stringify(body));
  const boundPort=server.address().port;
  if(req.headers.host!=="127.0.0.1:"+boundPort) return json(403,{ok:false,error:"Loopback only"});
  if(req.url==="/"&&req.method==="GET") return send(200,"text/html; charset=utf-8",ui);
  if(req.url!=="/pilot"||req.method!=="POST")return json(404,{ok:false});
  if(req.headers.origin!=="http://127.0.0.1:"+boundPort||req.headers["x-pss-test"]!=="1")return json(403,{ok:false,error:"Use the local pilot page"});
  if(busy)return json(409,{ok:false,error:"Pilot already running"});
  busy=true;
  try{const result=await run();console.log(JSON.stringify(result));json(200,result);}
  catch(error){console.error(error);json(500,{ok:false,error:error.message});}
  finally{busy=false;}
});
server.listen(port,"127.0.0.1",()=>console.log("PSS isolated staging: http://127.0.0.1:"+server.address().port));
