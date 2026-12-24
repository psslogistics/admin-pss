// Actual React pickup form with only mock Worker calls.
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const deps=process.env.PSS_UI_TEST_DEPS;if(!deps)throw Error("Set PSS_UI_TEST_DEPS.");
const {JSDOM}=createRequire(resolve(deps,"package.json"))("jsdom");
const root=resolve(process.cwd());
const bundle=await build({stdin:{contents:`
 import React from "react"; import {createRoot} from "react-dom/client";
 import EmployeePickupForm from "./components/dashboard/employee-pickup-form";
 createRoot(document.getElementById("root")!).render(<EmployeePickupForm clientId="client-a" clientName="Synthetic client" onCancel={()=>{}} onSaved={()=>{throw Error("Unexpected save in read-only test")}}/>);
`,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"mock-worker",setup(b){
 b.onResolve({filter:/^@\/lib\/pss-api$/},()=>({path:"api",namespace:"mock"}));b.onLoad({filter:/^api$/,namespace:"mock"},()=>({contents:'export const pssApi=(path,init)=>window.syntheticApi(path,init);export {getPssErrorDetails} from "./lib/pss-error-details.ts";',loader:"js",resolveDir:root}))
}}],logLevel:"silent"});
const account={id:"courier",provider:"delhivery",enabled:true,eligible_for_pickup:true,status:"active",account_name:"Mock courier"};
const warehouse={id:"warehouse",client_id:"client-a",provider:"delhivery",provider_account_id:"courier",name:"Mock warehouse",address:"Main road",city:"Delhi",state:"Delhi",pincode:"110001",contact:"9876543210",contact_name:"Mock contact"};
const slots={data:{dates:[{date:"2099-01-02",slots:["09:00 AM - 11:00 AM"]}],source:"request_windows",timezone:"Asia/Kolkata"}};
const candidates={data:[{id:"s1",awb:"12345001",pss_reference:"Synthetic shipment"}]};
async function run(fn,verify){const dom=new JSDOM('<div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"http://pickup-fixture.invalid"});const{window}=dom,{document}=window;
 window.syntheticApi=(path,init)=>{assert.ok(!init?.method||init.method==="GET","No real or simulated writes");if(path.includes("provider-account-policies"))return Promise.resolve({data:[account]});if(path.includes("/warehouses"))return Promise.resolve({data:[warehouse],pagination:{has_more:false,next_offset:1}});return fn(path)};
 const body=()=>document.body.textContent;
 const select=(label,value)=>{const field=document.querySelector('select[aria-label="'+label+'"]');field.value=value;field.dispatchEvent(new window.Event("change",{bubbles:true}));};
 const button=(label)=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===label);
 async function until(test){for(let i=0;i<100;i++){if(test())return;await new Promise(r=>setTimeout(r,10));}throw Error("UI expected state missing: "+body().slice(0,700));}
 try{window.eval(bundle.outputFiles[0].text);await until(()=>body().includes("Mock courier"));select("Courier account","courier");await until(()=>body().includes("Mock warehouse"));select("Saved warehouse","warehouse");await verify({body,select,button,until,document});}finally{window.close()}
}
test("deselect warehouse while availability request is pending clears loading and ignores stale response",()=>{let release;
 return run(path=>path.includes("/pickup-slots")?new Promise(r=>{release=r}):Promise.resolve(candidates),async({body,select,until})=>{
  await until(()=>body().includes("Checking warehouse and courier")&&release);select("Saved warehouse","");await until(()=>body().includes("Select a saved warehouse first"));
  release(slots);await new Promise(r=>setTimeout(r,60));assert.doesNotMatch(body(),/Checking warehouse and courier|Synthetic shipment/);
 });
});
test("malformed slot response fails closed instead of showing no eligible shipments",()=>run(path=>Promise.resolve(path.includes("/pickup-slots")?{}:candidates),async({body,until,button})=>{
 await until(()=>body().includes("Pickup availability could not be verified")||body().includes("Synthetic shipment"));assert.match(body(),/Pickup availability could not be verified/);assert.doesNotMatch(body(),/Synthetic shipment/);assert.equal(button("Schedule pickup").disabled,true);
}));
test("explicit foreign candidate mismatch or duplicate IDs refuses the entire selection",()=>run(path=>Promise.resolve(path.includes("/pickup-slots")?slots:{data:[{...candidates.data[0],client_id:"other"},candidates.data[0]]}),async({body,until,button})=>{
 await until(()=>body().includes("Pickup availability could not be verified")||body().includes("Synthetic shipment"));assert.match(body(),/Pickup availability could not be verified/);assert.doesNotMatch(body(),/Synthetic shipment/);assert.equal(button("Schedule pickup").disabled,true);
}));
test("valid legacy candidate without scope fields remains available for verified request; no write",()=>run(path=>Promise.resolve(path.includes("/pickup-slots")?slots:candidates),async({body,until,button,document})=>{
 await until(()=>body().includes("Synthetic shipment"));assert.equal(button("Schedule pickup").disabled,true);document.querySelector('input[type="checkbox"]').click();await until(()=>!button("Schedule pickup").disabled);assert.match(body(),/Selected 1 shipment/);
}));
