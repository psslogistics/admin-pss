// Render actual Employee shipment/tracking components against synthetic fixtures only.
// PSS_UI_TEST_DEPS points to an existing isolated jsdom installation.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const deps=process.env.PSS_UI_TEST_DEPS;
if(!deps) throw Error("Set PSS_UI_TEST_DEPS to an isolated jsdom dependency directory.");
const {JSDOM}=createRequire(resolve(deps,"package.json"))("jsdom");
const root=resolve(process.cwd());
const mocks={
  "employee-provider":`
    const client={id:"one",name:"Assigned fixture",status:"Active"};
    const profile={id:"staff",assignedClientIds:["one"],permissions:["admin.tracking.view","admin.shipments.assigned.view"]};
    const state={profile,getVisibleClients:()=>[client],can:(name)=>profile.permissions.includes(name)};
    export const useEmployee=()=>state;
  `,
  "pss-api":`
    export const getPssErrorDetails=(e,fallback)=>({message:e?.message??fallback});
    const all=Array.from({length:51},(_,i)=>({id:"shipment-"+String(i).padStart(2,"0"),pss_reference:"PSS-FIXTURE-"+String(i).padStart(2,"0"),client_id:"one",origin:"Delhi",destination:"Pune",status:"booked",total_weight_kg:25}));
    export const pssApi=async(path,init)=>{
      const u=new URL(path,"https://fixture.invalid");
      if(u.pathname!=="/v1/shipments")throw Error("Unexpected synthetic request: "+u.pathname);
      window.__calls.push(u.searchParams.get("search")??"");
      if(init?.expectedUserId!=="staff")throw Error("Missing expected actor");
      await new Promise(r=>setTimeout(r,80));
      const query=u.searchParams.get("search")??"";
      const limit=Number(u.searchParams.get("limit")),offset=Number(u.searchParams.get("offset"));
      let matching=query==="missing"?[]:query==="foreign"?[{...all[0],client_id:"two"}]:query?all.filter(row=>row.pss_reference.toLowerCase().includes(query.toLowerCase())):all;
      let data=matching.slice(offset,offset+limit);
      return {ok:true,data,applied_register_filters:true,pagination:{offset,limit,next_offset:offset+data.length,has_more:offset+data.length<matching.length,total:matching.length}};
    };
  `,
  "next/navigation":`
    const params=new URLSearchParams();
    export const useSearchParams=()=>params;
    export const useRouter=()=>({push:()=>{}});
  `
};
const fixture=`
import React from "react";
import {createRoot} from "react-dom/client";
import EmployeeTracking from "./components/dashboard/employee-tracking-client-ui";
import AssignedShipments from "./components/dashboard/assigned-shipments-client-ui";
const Root=()=>{const [tracking,setTracking]=React.useState(true);return <><button onClick={()=>setTracking(x=>!x)}>Switch fixture panel</button>{tracking?<EmployeeTracking/>:<AssignedShipments/>}</>};
createRoot(document.getElementById("root")).render(<Root/>);
`;
const out=await build({stdin:{contents:fixture,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"synthetic-only",setup(b){b.onResolve({filter:/employee-provider$|pss-api$|^next\/navigation$/},args=>({path:args.path.endsWith("employee-provider")?"employee-provider":args.path.endsWith("pss-api")?"pss-api":"next/navigation",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:mocks[args.path],loader:"js"}));}}],logLevel:"silent"});
const dom=new JSDOM('<!doctype html><div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"http://synthetic-fixture.invalid"});
try{
  const {window}=dom,{document}=window;window.__calls=[];window.eval(out.outputFiles[0].text);
  const body=()=>document.body.textContent;
  const button=text=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===text);
  const input=label=>document.querySelector('input[aria-label="'+label+'"]');
  async function until(check){for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error("Synthetic UI did not reach expected state: "+body().slice(0,1200));}
  const setInput=(el,value)=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set.call(el,value);el.dispatchEvent(new window.Event("input",{bubbles:true}));};
  await until(()=>body().includes("Shipment tracking (50 of 51)"));
  assert.ok(body().includes("PSS-FIXTURE-00"));
  const trackingSearch=input("Search shipments in tracking");trackingSearch.focus();
  const before=window.__calls.length;
  setInput(trackingSearch,"PSS-FIXTURE-");setInput(trackingSearch,"PSS-FIXTURE-50");
  await until(()=>body().includes("Loading production tracking"));
  assert.equal(input("Search shipments in tracking"),trackingSearch,"input must not unmount while loading");
  assert.equal(document.activeElement,trackingSearch);
  assert.ok(!body().includes("No assigned shipments match this search."),"loading is not a confirmed empty page");
  assert.ok(!body().includes("PSS-FIXTURE-00"),"stale search rows must not remain selectable");
  await until(()=>body().includes("Shipment tracking (1 of 1)"));
  assert.equal(window.__calls.length,before+1);assert.ok(body().includes("PSS-FIXTURE-50"));
  setInput(trackingSearch,"missing");await until(()=>body().includes("No assigned shipments match this search."));
  assert.equal(document.activeElement,trackingSearch);
  setInput(trackingSearch,"foreign");await until(()=>body().includes("unconfirmed client scope"));
  assert.ok(!body().includes("No assigned shipments match this search."));
  assert.ok(button("Retry tracking records"));
  setInput(trackingSearch,"");await until(()=>body().includes("Shipment tracking (50 of 51)"));
  button("Next").click();await until(()=>body().includes("Shipment tracking (1 of 51)"));assert.equal(button("Next").disabled,true);
  document.querySelector('button[aria-label="Copy shipment reference"]').click();
  await until(()=>body().includes("Could not copy the reference."));
  assert.ok(body().includes("PSS-FIXTURE-50"),"confirmed tracking data remains available after clipboard failure");
  button("Switch fixture panel").click();
  await until(()=>body().includes("Showing 1–50 of 51 matching records"));
  const shipmentSearch=input("Search shipments");shipmentSearch.focus();
  setInput(shipmentSearch,"PSS-FIXTURE-50");
  await until(()=>body().includes("Loading production shipments"));
  assert.equal(document.activeElement,shipmentSearch);assert.ok(!body().includes("PSS-FIXTURE-00"));
  await until(()=>body().includes("Showing 1–1 of 1 matching records"));
  button("Reset filters").click();await until(()=>body().includes("Showing 1–50 of 51 matching records"));assert.equal(shipmentSearch.value,"");assert.match(body(),/No records were changed/);assert.ok(button("Undo"));
  button("Undo").click();await until(()=>body().includes("Showing 1–1 of 1 matching records"));assert.equal(shipmentSearch.value,"PSS-FIXTURE-50");assert.ok(!button("Undo"));
  button("Reset filters").click();await until(()=>body().includes("Showing 1–50 of 51 matching records"));setInput(shipmentSearch,"PSS-FIXTURE-49");await until(()=>body().includes("Showing 1–1 of 1 matching records"));assert.ok(!button("Undo"));
  setInput(shipmentSearch,"foreign");await until(()=>body().includes("unconfirmed client scope"));
  assert.ok(!body().includes("No assigned shipments match this search."));assert.equal(button("Retry").disabled,false);
  console.log("Actual Employee tracking/shipment components passed: 50/1 pagination; single debounced search; focus survives data loading; no stale/false-empty rows; foreign tenant response rejected; retry; truthful clipboard failure; confirmed detail retained.");
}finally{dom.window.close();}
