// Run with NODE_PATH set to a directory containing jsdom when not installed locally.
import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import React, {act} from "react";
const require=createRequire(import.meta.url);
let JSDOM;
try{({JSDOM}=require("jsdom"));}catch(e){if(e.code!=="MODULE_NOT_FOUND")throw e;}
if(!JSDOM){test("scoped rendered employee weight desk",{skip:"Install jsdom or set NODE_PATH for DOM verification"},()=>{});}else{

const root=fileURLToPath(new URL("../../",import.meta.url));
const dom=new JSDOM("<div id='root'></div>",{url:"https://synthetic.invalid"});
globalThis.window=dom.window;globalThis.document=dom.window.document;
globalThis.HTMLElement=dom.window.HTMLElement;globalThis.FormData=dom.window.FormData;
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {createRoot}=await import("react-dom/client");
const mount=createRoot(document.getElementById("root"));
const fixture=globalThis.__pssWeightFixture={ids:["A"],allowed:new Set(),rows:[],calls:[],response:null};
const bundle=await build({
 entryPoints:[root+"/components/dashboard/weight-reconciliation-workspace.tsx"],bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",external:["react","react/jsx-runtime"],
 plugins:[{name:"synthetic-api",setup(b){
 b.onResolve({filter:/^@\/(?:lib\/pss-api|components\/dashboard\/employee-provider)$/},args=>({path:args.path,namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({loader:"js",contents:args.path.endsWith("employee-provider")?
 "export const useEmployee=()=>{let f=globalThis.__pssWeightFixture;return {profile:{id:'synthetic-employee',assignedClientIds:f.ids},can:p=>f.allowed.has(p),getVisibleClients:()=>[{id:'A',name:'Account A'},{id:'B',name:'Account B'}]}}":
 "export const getPssErrorDetails=(e,m)=>({message:m});export const pssApi=async(path,opts)=>{let f=globalThis.__pssWeightFixture;f.calls.push({path,opts});return opts?.method==='POST'?{data:f.response}:{data:f.rows}};"}));
 b.onResolve({filter:/^@\//},args=>({path:root+args.path.replace("@","").replaceAll("/","/")+".ts"}));
 }}]});
const componentModule={exports:{}};
new Function("require","module","exports",bundle.outputFiles[0].text)(require,componentModule,componentModule.exports);
const Page=componentModule.exports.default;
const row={id:"r",client_id:"A",shipment_id:"s",shipment_pss_reference:"TEST-001",initial_billable_weight_kg:20,measured_weight_kg:25,courier_billed_weight_kg:30,billable_weight_kg:30,status:"measured",ticket_status:"open",ticket_reason:"Synthetic dispute"};
const text=()=>document.body.textContent;
const buttons=()=>Array.from(document.querySelectorAll('form button')).map(b=>b.textContent);
async function render(key,permissions,rows,ids=["A"]){
 fixture.allowed=new Set(permissions.map(p=>"admin.weight."+p));fixture.rows=rows;fixture.ids=ids;fixture.calls=[];
 await act(async()=>{mount.render(React.createElement(Page,{key}));});
}
async function submit(form,values){
 for(const [k,v] of Object.entries(values)) form.elements.namedItem(k).value=v;
 form.querySelector("input[type=checkbox]").checked=true;
 assert.equal(form.checkValidity(),true);
 await act(async()=>form.dispatchEvent(new dom.window.Event("submit",{bubbles:true,cancelable:true})));
}
test("scoped rendered employee weight desk",async()=>{
 try{
 await render("no-access",[],[row]);assert.equal(text(),"");assert.equal(fixture.calls.length,0);
 await render("read-only",["view"],[row]);assert.match(text(),/TEST-001/);assert.match(text(),/Synthetic dispute/);assert.deepEqual(buttons(),[]);
 await render("manager",["view","manage"],[row]);assert.deepEqual(buttons(),["Save courier weight"]);
 fixture.response={reconciliation_id:"r",shipment_id:"s",status:"measured",invoice_review_required:true};
 await submit(document.querySelector("form"),{measured:"26",billed:"",reason:"Measured at depot"});
 assert.match(text(),/Finance must review the invoice/);
 const post=fixture.calls.find(c=>c.opts?.method==="POST");
 assert.deepEqual(JSON.parse(post.opts.body),{measured_weight_kg:26,reason:"Measured at depot",raise_provider_dispute:true});
 assert.equal(post.path,"/v1/weight-reconciliation/r/provider-update");
 await render("resolver",["view","resolve"],[row]);assert.deepEqual(buttons(),["Resolve client ticket"]);
 fixture.response={reconciliation_id:"r",shipment_id:"s",status:"resolved"};
 const form=document.querySelector("form");fixture.rows=[{...row,status:"resolved",ticket_status:"resolved"}];
 await submit(form,{measured:"25",credit:"10.25",recovery:"20",reason:"Approved correction"});
 assert.match(text(),/Ticket resolved/);assert.deepEqual(buttons(),[]);
 assert.deepEqual(JSON.parse(fixture.calls.find(c=>c.opts?.method==="POST").opts.body),{measured_weight_kg:25,reason:"Approved correction",client_credit_amount:10.25,provider_recovery_amount:20});
 await render("missing",["view","resolve"],[{...row,ticket_status:undefined}]);
 assert.deepEqual(buttons(),["Record courier recovery"]);assert.equal(document.querySelector("input[name=credit]"),null);
 await render("closed",["view","manage","resolve"],[{...row,ticket_status:"resolved",status:"resolved"}]);assert.deepEqual(buttons(),[]);
 await render("foreign",["view","manage","resolve"],[row,{...row,id:"foreign",client_id:"B",shipment_pss_reference:"HIDDEN-001"}]);
 assert.match(text(),/Could not verify/);assert.doesNotMatch(text(),/HIDDEN-001|TEST-001/);assert.deepEqual(buttons(),[]);
 await render("scope-change",["view"],[row]);assert.match(text(),/TEST-001/);
 fixture.ids=["B"];fixture.rows=[{...row,id:"new",client_id:"B",shipment_pss_reference:"NEW-001"}];
 await act(async()=>mount.render(React.createElement(Page,{key:"scope-change"})));
 assert.match(text(),/NEW-001/);assert.doesNotMatch(text(),/TEST-001/);
 }finally{await act(async()=>mount.unmount());dom.window.close();}
});
}
