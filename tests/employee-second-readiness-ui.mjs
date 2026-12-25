// Synthetic rendered Employee theme and form/feedback entrypoints.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { EMPLOYEE_THEME_INITIALIZER } from "../lib/employee-theme.ts";
const dep=process.env.PSS_UI_TEST_DEPS;
if(!dep)throw Error("Set PSS_UI_TEST_DEPS to isolated jsdom dependency directory");
const {JSDOM}=createRequire(resolve(dep,"package.json"))("jsdom");
const root=resolve(process.cwd());
const mocks={
 "employee-provider":`
 import {useState} from "react";
 const profile={id:"staff",name:"Fixture staff",initials:"FS",role:"Employee",employeeId:"fixture",workspace:"fixture",email:"staff@fixture.invalid",phone:"",assignedClientIds:["one"]};
 const clients=[{id:"one",name:"Fixture client"}];
 const coverage={status:"complete",loaded:0,total:0};
 const delay=()=>new Promise(r=>setTimeout(r,45));
 export const formatSla=()=>({state:"Healthy",label:"Healthy"});
 export function useEmployee(){
   const [settings,setSettings]=useState({emailNotifications:false,taskReminders:false,compactLayout:false});
   return {can:()=>true,profile,clients,settings,tasks:[],taskCoverage:coverage,ticketCoverage:coverage,getVisibleTickets:()=>[],updateSettings:async patch=>{window.__settingsCalls++;await delay();if(window.__failSettings)return {error:"Settings fixture denied"};setSettings(s=>({...s,...patch}));return{};},updateProfile:async()=>{window.__profileCalls++;await delay();return window.__failProfile?{error:"Profile fixture denied"}:{};},saveTask:async()=>{window.__taskCalls++;await delay();return window.__failTask?{error:"Task fixture denied"}:{};},updateTask:async()=>({}),addActivity:async()=>({}),saveTicket:async()=>({}),updateTicket:async()=>({}),replyToTicket:async()=>({})};
 }
 `,
 "next/link":`import React from "react";export default function Link({prefetch,children,...p}){return <a {...p}>{children}</a>}`,
 "next/dynamic":`export default function dynamic(){return ()=>null;}`,
 "pss-api":`export const pssApi=()=>{throw Error("Unexpected network request");};`,
};
const fixture=`
import React from "react";
import {createRoot} from "react-dom/client";
import WorkspacePage from "./components/dashboard/workspace-page";
import {useEmployeeTheme} from "./hooks/use-employee-theme";
function Theme(){const theme=useEmployeeTheme();return <><button disabled={!theme.ready} onClick={theme.toggle}>Toggle fixture theme</button><button onClick={()=>theme.setPreference(null)}>Use system fixture theme</button><span id="current-theme">{theme.theme}</span></>;}
function App(){const [kind,setKind]=React.useState("settings");return <><Theme/>{["settings","profile","tasks","support"].map(k=><button key={k} onClick={()=>setKind(k)}>Open {k}</button>)}<WorkspacePage key={kind} kind={kind}/></>}
createRoot(document.getElementById("root")).render(<App/>);
`;
const out=await build({stdin:{contents:fixture,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"synthetic-only",setup(b){b.onResolve({filter:/employee-provider$|pss-api$|^next\/(?:link|dynamic)$/},args=>({path:args.path.endsWith("employee-provider")?"employee-provider":args.path.endsWith("pss-api")?"pss-api":args.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:mocks[args.path],loader:"jsx",resolveDir:root}));}}],logLevel:"silent"});
const dom=new JSDOM('<!doctype html><div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"https://employee-fixture.invalid"});
try{
 const {window}=dom,{document}=window;
 window.__settingsCalls=0;window.__profileCalls=0;window.__taskCalls=0;window.__failSettings=true;window.__failProfile=true;window.__failTask=true;
 let dark=true;const callbacks=new Set();
 window.matchMedia=()=>({get matches(){return dark;},addEventListener:(_,fn)=>callbacks.add(fn),removeEventListener:(_,fn)=>callbacks.delete(fn)});
 const os=value=>{dark=value;for(const fn of callbacks)fn({matches:value});};
 window.eval(EMPLOYEE_THEME_INITIALIZER);assert.equal(document.documentElement.classList.contains("dark"),true);
 window.eval(out.outputFiles[0].text);
 const body=()=>document.body.textContent;
 const button=text=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===text);
 const setInput=(el,value)=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set.call(el,value);el.dispatchEvent(new window.Event("input",{bubbles:true}));};
 async function until(check){for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error("Fixture failed: "+body().slice(0,1600));}
 const kind=()=>document.querySelector("#current-theme")?.textContent;
 await until(()=>kind()==="dark"&&button("Toggle fixture theme")?.disabled===false);
 button("Toggle fixture theme").click();await until(()=>kind()==="light");assert.equal(window.localStorage.getItem("pss-theme"),"light");
 os(true);await new Promise(r=>setTimeout(r,15));assert.equal(kind(),"light");
 window.localStorage.setItem("pss-theme","dark");window.dispatchEvent(new window.StorageEvent("storage",{key:"pss-theme",newValue:"dark"}));await until(()=>kind()==="dark");
 Object.defineProperty(window,"localStorage",{configurable:true,get(){throw Error("Storage disabled");}});
 button("Toggle fixture theme").click();await until(()=>kind()==="light");assert.equal(document.documentElement.classList.contains("dark"),false);
 button("Use system fixture theme").click();await until(()=>kind()==="dark");os(false);await until(()=>kind()==="light");
 // Confirmed vs denied settings: no optimistic switch and no green false-success.
 const toggle=()=>document.querySelector('button[aria-label="Task reminders"]');
 toggle().click();toggle().click();await until(()=>body().includes("Settings fixture denied"));
 assert.equal(window.__settingsCalls,1);assert.equal(toggle().getAttribute("aria-checked"),"false");assert.match(document.querySelector('[role="alert"]').textContent,/Settings fixture denied/);
 window.__failSettings=false;toggle().click();await until(()=>body().includes("Workspace setting saved to production."));assert.equal(toggle().getAttribute("aria-checked"),"true");assert.match(document.querySelector('[role="status"]').textContent,/saved to production/i);
 document.querySelector('[aria-label="Dismiss workspace notification"]').click();await until(()=>!body().includes("Workspace setting saved to production."));
 // Profile form: no success on denied response; local save lock, visible error, retained fields.
 button("Open profile").click();await until(()=>button("Edit profile"));button("Edit profile").click();await until(()=>button("Save profile"));
 const name=document.querySelector('label').querySelector('input');setInput(name,"   ");button("Save profile").click();await until(()=>body().includes("Enter your full name."));assert.equal(window.__profileCalls,0);
 setInput(name,"Fixture name");const saveProfileButton=button("Save profile");saveProfileButton.click();saveProfileButton.click();await until(()=>body().includes("Profile fixture denied"));assert.equal(window.__profileCalls,1);assert.equal(name.value,"Fixture name");assert.ok(!body().includes("Profile changes confirmed."));
 window.__failProfile=false;button("Save profile").click();await until(()=>body().includes("Profile changes confirmed."));assert.equal(window.__profileCalls,2);
 // Task draft does not permit whitespace-only title or false-success on denied result.
 button("Open tasks").click();await until(()=>button("Add task"));button("Add task").click();await until(()=>button("Save task"));
 const task=document.querySelector('#task-title');setInput(task,"   ");button("Save task").click();await until(()=>body().includes("Enter a task title."));assert.equal(window.__taskCalls,0);
 setInput(task,"Fixture task");button("Save task").click();await until(()=>body().includes("Task fixture denied"));assert.equal(window.__taskCalls,1);assert.ok(document.querySelector('[role="dialog"]'));assert.ok(!body().includes("Task created saved to production."));
 window.__failTask=false;button("Save task").click();await until(()=>body().includes("Task created saved to production."));assert.ok(!document.querySelector('[role="dialog"]'));
 // Support ticket field labels remain explicit even when fields are empty.
 button("Open support").click();await until(()=>button("New ticket"));button("New ticket").focus();button("New ticket").click();await until(()=>button("Create ticket"));
 for(const id of ["support-ticket-client","support-ticket-subject","support-ticket-description","support-ticket-priority"]){assert.ok(document.querySelector("#"+id));assert.ok(document.querySelector('label[for="'+id+'"]'));}
 const modal=document.querySelector('[role="dialog"]');
 await until(()=>document.activeElement===modal);
 assert.equal(document.getElementById(modal.getAttribute("aria-labelledby")).textContent,"Create support ticket");
 const key=(target,key,shiftKey=false)=>target.dispatchEvent(new window.KeyboardEvent("keydown",{key,shiftKey,bubbles:true,cancelable:true}));
 const closeModal=modal.querySelector('[aria-label="Close dialog"]');
 const submitModal=button("Create ticket");
 key(modal,"Tab");assert.equal(document.activeElement,closeModal);
 key(closeModal,"Tab",true);assert.equal(document.activeElement,submitModal);
 key(submitModal,"Tab");assert.equal(document.activeElement,closeModal);
 key(closeModal,"Escape");await until(()=>!document.querySelector('[role="dialog"]'));
 assert.equal(document.activeElement,button("New ticket"));

 console.log("Actual Employee theme and workspace page UI passed: prepaint/system/storage, blocked storage, persisted selection, controlled confirmed/denied feedback, locked profile/task submissions and whitespace validation, labelled ticket controls.");
}finally{dom.window.close();}
