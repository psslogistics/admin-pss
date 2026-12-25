// Synthetic-only actual React Pickup desk and form stale-response checks.
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const deps=process.env.PSS_UI_TEST_DEPS;if(!deps)throw Error("Set PSS_UI_TEST_DEPS to isolated JSDOM dependency directory");
const {JSDOM}=createRequire(resolve(deps,"package.json"))("jsdom");
const root=resolve(process.cwd());
const bundle=await build({stdin:{contents:`
 import React from "react"; import {createRoot} from "react-dom/client";
 import EmployeePickupDesk from "./components/dashboard/employee-pickup-desk";
 import EmployeePickupForm from "./components/dashboard/employee-pickup-form";
 createRoot(document.getElementById("root")!).render(window.fixtureMode==="desk"?<EmployeePickupDesk/>:<EmployeePickupForm clientId="client-a" clientName="Synthetic client" onCancel={()=>{}} onSaved={()=>{throw Error("Unexpected save in read-only test")}}/>);
`,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"mock-worker",setup(b){
 b.onResolve({filter:/^@\/lib\/pss-api$|employee-provider$/},args=>({path:args.path.endsWith("employee-provider")?"provider":"api",namespace:"mock"}));
 b.onLoad({filter:/.*/,namespace:"mock"},args=>({contents:args.path==="api"?'export const pssApi=(path,init)=>window.syntheticApi(path,init);export {getPssErrorDetails} from "./lib/pss-error-details.ts";':`const profile={id:"synthetic-staff",assignedClientIds:["client-a","client-b"]};const clients=[{id:"client-a",name:"Fixture Client A"},{id:"client-b",name:"Fixture Client B"}];export const useEmployee=()=>({profile,getVisibleClients:()=>clients,can:()=>true});`,loader:"js",resolveDir:root}));
}}],logLevel:"silent"});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function run(mode,api,verify){const dom=new JSDOM('<div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"http://pickup-state-fixture.invalid"});const{window}=dom,{document}=window;
 window.fixtureMode=mode;window.syntheticApi=(path,init)=>{assert.ok(!init?.method||init.method==="GET","No real or simulated writes allowed");return api(path,init)};
 const body=()=>document.body.textContent;
 const select=(label,value)=>{const el=document.querySelector('select[aria-label="'+label+'"]');el.value=value;el.dispatchEvent(new window.Event("change",{bubbles:true}));};
 const button=label=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===label);
 async function until(check){for(let i=0;i<150;i++){if(check())return;await delay(10)}throw Error("Fixture did not reach expected state: "+body().slice(0,1000));}
 try{window.eval(bundle.outputFiles[0].text);await verify({body,select,button,until,document});}finally{window.close()}
}
const pickup=(id,client_id)=>({id,client_id,status:"requested",pickup_address:"Synthetic Road"});
test("desk filters hide old rows immediately; A→B→A and late failed requests cannot overwrite current scope",async()=>{const pending=[];
 await run("desk",(path,init)=>{assert.equal(init.expectedUserId,"synthetic-staff");assert.match(path,/^\/v1\/pickups/);return new Promise((resolve,reject)=>pending.push({path,resolve,reject}))},async({body,select,until,button})=>{
  await until(()=>pending.length===1);pending[0].resolve({data:[pickup("old-A","client-a"),pickup("old-B","client-b"),pickup("FOREIGN","client-z")]});await until(()=>body().includes("old-A"));assert.doesNotMatch(body(),/FOREIGN/);
  select("Assigned client","client-a");await until(()=>pending.length===2&&body().includes("Loading pickup requests"));assert.doesNotMatch(body(),/old-A|old-B/);
  select("Assigned client","client-b");await until(()=>pending.length===3);select("Assigned client","client-a");await until(()=>pending.length===4);assert.match(body(),/Loading pickup requests/);
  pending[3].resolve({data:[pickup("current-A","client-a"),pickup("FOREIGN-B","client-b")]});await until(()=>body().includes("current-A"));
  pending[1].resolve({data:[pickup("late-A","client-a")]});pending[2].reject(Error("late B failed"));await delay(60);assert.match(body(),/current-A/);assert.doesNotMatch(body(),/late-A|late B failed|FOREIGN-B/);
  button("Refresh").click();await until(()=>pending.length===5&&body().includes("Loading pickup requests"));assert.doesNotMatch(body(),/current-A|No pickup requests/);pending[4].reject(Error("Current fixture unavailable"));await until(()=>body().includes("Production data is temporarily unavailable"));assert.doesNotMatch(body(),/No pickup requests match/);
 });
});
const account={id:"courier",provider:"delhivery",enabled:true,eligible_for_pickup:true,status:"active",account_name:"Mock courier"};
const warehouse=(id,pincode)=>({id,client_id:"client-a",provider:"delhivery",provider_account_id:"courier",name:`Fixture ${id}`,address:"Mock road",city:"Delhi",state:"Delhi",pincode,contact:"9876543210",contact_name:"Mock contact"});
const slotData={data:{dates:[{date:"2099-01-02",slots:["09:00 AM - 11:00 AM"]}],source:"request_windows",timezone:"Asia/Kolkata"}};
const candidate=id=>({data:[{id,awb:`awb-${id}`,pss_reference:`Shipment-${id}`}]});
test("pickup form never reuses old warehouse dates or candidates after A→B→A, including late responses",async()=>{const pending=[];
 await run("form",path=>{if(path.includes("provider-account-policies"))return Promise.resolve({data:[account]});if(path.includes("/warehouses"))return Promise.resolve({data:[warehouse("a","110001"),warehouse("b","110002")],pagination:{has_more:false,next_offset:2}});return new Promise((resolve,reject)=>pending.push({path,resolve,reject}))},async({body,select,until,button,document})=>{
  await until(()=>body().includes("Mock courier"));select("Courier account","courier");await until(()=>body().includes("Fixture a"));select("Saved warehouse","a");await until(()=>pending.length===2);assert.match(body(),/Checking warehouse and courier/);
  select("Saved warehouse","b");await until(()=>pending.length===4);select("Saved warehouse","a");await until(()=>pending.length===6);assert.match(body(),/Checking warehouse and courier/);assert.equal(button("Schedule pickup").disabled,true);
  for(const p of pending.slice(4))p.resolve(p.path.includes("pickup-slots")?slotData:candidate("current"));await until(()=>body().includes("Shipment-current"));document.querySelector('input[type="checkbox"]').click();await until(()=>!button("Schedule pickup").disabled);
  for(const p of pending.slice(0,4))p.resolve(p.path.includes("pickup-slots")?slotData:candidate("stale"));await delay(60);assert.match(body(),/Shipment-current/);assert.doesNotMatch(body(),/Shipment-stale/);
  select("Saved warehouse","b");await until(()=>pending.length===8&&body().includes("Checking warehouse and courier"));assert.equal(button("Schedule pickup").disabled,true);assert.doesNotMatch(body(),/Shipment-current/);
  for(const p of pending.slice(6))p.resolve(p.path.includes("pickup-slots")?slotData:candidate("second"));await until(()=>body().includes("Shipment-second"));assert.equal(button("Schedule pickup").disabled,true);assert.match(body(),/Selected 0 shipment/);
 });
});

