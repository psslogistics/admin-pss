// Local synthetic DOM rehearsal. No live services or production dependencies.
// Install jsdom@26.1.0 in a separate folder; see candidate README.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const deps = process.env.PSS_UI_TEST_DEPS;
if (!deps) throw new Error("PSS_UI_TEST_DEPS must point to an isolated jsdom test dependency folder.");
const { JSDOM } = createRequire(resolve(deps, "package.json"))("jsdom");
const fixture = `
import React from "react";
import {createRoot} from "react-dom/client";
import {EmployeeNotificationsRegister} from "./components/dashboard/employee-notifications-register";
const state=Array.from({length:53},(_,idx)=>({id:"fixture-"+String(idx).padStart(2,"0"),recipient_user_id:"fixture-employee",client_id:null,title:"Fixture "+String(idx).padStart(2,"0"),message:"Synthetic data only",type:"info",is_read:0}));
let lostOnce=true;let badPage=false;
const scope:string[]=[];
const fetchPage=async(offset:number,limit:number)=>({ok:true,data:state.slice(offset,offset+limit).map((row,i)=>badPage&&i===0?{...row,recipient_user_id:"foreign"}:{...row}),pagination:{offset,limit,total:state.length,next_offset:Math.min(offset+limit,state.length),has_more:offset+limit<state.length}});
const markRead=async(id:string)=>{const row=state.find(r=>r.id===id);if(!row)return{error:"Unknown"};if(id==="fixture-01"&&lostOnce){lostOnce=false;return{error:"Synthetic partial refusal"}}row.is_read=1;return{}};
function App(){return <><h1>Employee notifications isolated fixture</h1><button onClick={()=>{badPage=true}}>Inject foreign page</button><button onClick={()=>{badPage=false}}>Restore valid page</button><EmployeeNotificationsRegister employeeId="fixture-employee" assignedClientIds={scope} fetchPage={fetchPage} markRead={markRead}/></>}
createRoot(document.getElementById("root")!).render(<App/>);
`;
const root=resolve(process.cwd());
const bundle=await build({stdin:{contents:fixture,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},logLevel:"silent"});
const dom=new JSDOM('<!doctype html><div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"http://local-fixture.invalid"});
try {
 const {window}=dom,{document}=window;window.eval(bundle.outputFiles[0].text);
 const body=()=>document.body.textContent;
 const button=text=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===text);
 const row=label=>[...document.querySelectorAll("section > button")].find(b=>b.textContent.includes(label));
 async function until(check){for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10))}throw new Error("UI did not reach expected state: "+body().slice(0,500))}
 await until(()=>body().includes("Showing 1–50 of 53"));
 assert.match(body(),/50 unread/);assert.ok(row("Fixture 49"));assert.ok(!row("Fixture 50"));
 button("Mark shown read").click();await until(()=>body().includes("49 displayed notifications confirmed read; 1 could not be confirmed."));
 assert.match(body(),/1 unread/);assert.match(row("Fixture 01").textContent,/Unread/);assert.match(row("Fixture 00").textContent,/Read/);assert.equal(row("Fixture 00").disabled,true);assert.equal(button("Mark shown read").disabled,false);
 button("Mark shown read").click();await until(()=>body().includes("1 displayed notification confirmed read."));assert.match(body(),/0 unread/);assert.equal(button("Mark shown read").disabled,true);
 button("Next").click();await until(()=>body().includes("Showing 51–53 of 53"));assert.match(body(),/3 unread/);assert.ok(!row("Fixture 01"));assert.equal(button("Next").disabled,true);
 button("Inject foreign page").click();button("Refresh").click();await until(()=>body().includes("Notification register could not be verified"));assert.equal(button("Mark shown read").disabled,true);assert.equal(document.querySelectorAll("section > button").length,0);assert.ok(!body().includes("No notifications in this register"));
 button("Restore valid page").click();button("Refresh").click();await until(()=>body().includes("Showing 51–53 of 53"));assert.match(body(),/3 unread/);assert.equal(button("Mark shown read").disabled,false);
 button("Previous").click();await until(()=>body().includes("Showing 1–50 of 53"));assert.match(body(),/0 unread/);
 console.log("Actual rendered Employee notification component DOM QA passed: 50/3 paging, 49/1 partial write, retry 1/1, no false bulk success, unchanged page 2, foreign scope denial, retry restores valid page.");
} finally { dom.window.close(); }
