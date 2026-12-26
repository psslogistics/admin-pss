// Render actual provider and email-schedule UI against deterministic synthetic
// deferred responses. Neither the Supabase nor Worker network is reachable.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const deps=process.env.PSS_UI_TEST_DEPS;
if(!deps)throw Error("Set PSS_UI_TEST_DEPS to isolated jsdom deps");
const {JSDOM}=createRequire(resolve(deps,"package.json"))("jsdom");
const root=resolve(process.cwd());
const mocks={
 "next/navigation":`export const usePathname=()=>window.__path;`,
 "supabase/client":`
 export function createClient(){return {auth:{getSession:async()=>({data:{session:null}})},from:table=>{
 const data=table==="profiles"?{id:"staff",display_name:"Fixture Staff",email:"staff@fixture.invalid"}:table==="employee_profiles"?{employee_code:"EMP",workspace_slug:"fixture"}:table==="employee_client_assignments"?[{client_id:"a",client_accounts:{id:"a",legal_name:"Fixture A",status:"active"}}]:[];
 const result={data,error:null}; const q={select:()=>q,eq:()=>q,in:()=>q,maybeSingle:async()=>result,then:(accept,reject)=>Promise.resolve(result).then(accept,reject)};return q;
 }};}
 `,
 "pss-api":`
 export const bindPssWorkspaceActor=id=>window.__bound.push(id);
 export const getPssErrorDetails=(reason,fallback)=>({message:reason?.message??fallback,category:"fixture"});
 export function pssApi(path,options){
 const url=new URL(path,"https://fixture.invalid"),method=options?.method??"GET";
 if(url.pathname==="/v1/dashboard/summary"){
   if(options?.expectedUserId!=="staff")throw Error("Wrong actor scope");
   return new Promise((res,rej)=>window.__summary.push({path,resolve:res,reject:rej}));
 }
 if(url.pathname.startsWith("/v1/report-email-schedules")){
   if(method!=="GET")return new Promise((res,rej)=>window.__writes.push({path,method,payload:JSON.parse(options.body),resolve:res,reject:rej}));
   return new Promise((res,rej)=>window.__schedules.push({client:url.searchParams.get("client_id"),offset:Number(url.searchParams.get("offset")),resolve:res,reject:rej}));
 }
 throw Error("Unexpected network call "+method+" "+path);
 }
 `,
};
const fixture=`
import React from "react";import{createRoot}from "react-dom/client";
import {EmployeeProvider,useEmployee} from "./components/dashboard/employee-provider";
import ReportEmailSchedules from "./components/dashboard/report-email-schedules";
const identity={id:"staff",name:"Fixture Staff",email:"staff@fixture.invalid",employeeId:"EMP",workspace:"fixture",role:"Employee",assignedClientIds:["a"]};
const permissions=["admin.profile.view"];
function State(){const e=useEmployee();window.__renders.push({path:window.__path,hydrated:e.hydrated,error:e.bootstrapError,ticketCoverage:e.ticketCoverage,notifications:e.notifications.map(n=>n.title)});return <div id="workspace-state">{e.hydrated?(e.bootstrapError||e.notifications.map(n=>n.title).join(",")):"Loading workspace"}</div>}
function App(){const [path,setPath]=React.useState("/dashboard");const [client,setClient]=React.useState("a");return <><button onClick={()=>{window.__path="/dashboard";setPath("/dashboard")}}>Dashboard A</button><button onClick={()=>{window.__path="/dashboard/profile";setPath("/dashboard/profile")}}>Profile B</button><button onClick={()=>setClient("a")}>Client A</button><button onClick={()=>setClient("b")}>Client B</button><EmployeeProvider initialIdentity={identity} initialPermissions={permissions}><State key={path}/></EmployeeProvider><ReportEmailSchedules clientId={client}/></>};
createRoot(document.getElementById("root")).render(<React.StrictMode><App/></React.StrictMode>);
`;
const out=await build({stdin:{contents:fixture,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"synthetic",setup(b){b.onResolve({filter:/^next\/navigation$|supabase\/client$|pss-api$/},args=>({path:args.path==="next/navigation"?args.path:args.path.endsWith("supabase/client")?"supabase/client":"pss-api",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:mocks[args.path],loader:"js"}));}}],logLevel:"silent"});
const dom=new JSDOM('<!doctype html><div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"https://fixture.invalid"});
try{
 const{window}=dom,{document}=window;
 Object.assign(window,{__path:"/dashboard",__summary:[],__schedules:[],__writes:[],__renders:[],__bound:[]});
 window.eval(out.outputFiles[0].text);
 const body=()=>document.body.textContent;
 const btn=text=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===text);
 const until=async(check)=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error("Fixture timeout "+body().slice(0,500));};
 const summary=title=>({data:{permissions,notifications:[{id:"notice",title,message:"fixture",is_read:0}]}});
 const permissions=["admin.profile.view"];
 const state=()=>document.querySelector("#workspace-state").textContent;
 await until(()=>window.__summary.length===1);
 window.__summary[0].resolve(summary("Initial A"));await until(()=>state()==="Initial A");
 btn("Profile B").click();await until(()=>window.__summary.length===2);assert.equal(state(),"Loading workspace");
 btn("Dashboard A").click();await until(()=>window.__summary.length===3);assert.equal(state(),"Loading workspace");
 const firstPendingReturn=window.__renders.filter(r=>r.path==="/dashboard").at(-1);
 assert.equal(firstPendingReturn.hydrated,false);assert.equal(firstPendingReturn.ticketCoverage,null);assert.deepEqual(Array.from(firstPendingReturn.notifications),[],"shell search and counts cannot see stale notifications");
 window.__summary[2].resolve(summary("Fresh A"));await until(()=>state()==="Fresh A");
 window.__summary[1].resolve(summary("Late B"));await new Promise(r=>setTimeout(r,50));assert.equal(state(),"Fresh A");
 btn("Profile B").click();await until(()=>window.__summary.length===4);window.__summary[3].reject(Error("Expected B read failure"));await until(()=>state().includes("Expected B read failure"));
 btn("Dashboard A").click();await until(()=>window.__summary.length===5);assert.equal(state(),"Loading workspace","old bootstrap failure must not flash");
 window.__summary[4].resolve(summary("Final A"));await until(()=>state()==="Final A");
 assert.deepEqual(window.__bound,["staff"]);

 const schedule=(client,suffix,ready=true)=>({sender_ready:ready,approved_recipients:[`approved-${client}@fixture.invalid`],data:[{id:"same-row-id",client_id:client,recipient_email:`approved-${client}@fixture.invalid`,frequency:"weekly",local_time:"09:00",time_zone:"Asia/Kolkata",state:"paused",next_run_at:null,last_reason_code:suffix}],limited:false});
 btn("Email schedules").click();await until(()=>window.__schedules.length===1);window.__schedules[0].resolve(schedule("a","initial"));await until(()=>btn("Enable recurring email"));
 btn("Enable recurring email").click();await until(()=>btn("Confirm recurring delivery"));
 btn("Email schedules").click();await until(()=>!btn("Confirm recurring delivery"));btn("Email schedules").click();await until(()=>window.__schedules.length===2);
 assert.ok(body().includes("Loading authorized schedules"));assert.ok(!btn("Confirm recurring delivery"));assert.ok(!body().includes("approved-a@fixture.invalid"));
 window.__schedules[1].resolve(schedule("a","reopened"));await until(()=>btn("Enable recurring email"));assert.ok(!btn("Confirm recurring delivery"));
 btn("Enable recurring email").click();await until(()=>btn("Confirm recurring delivery"));
 btn("Client B").click();await until(()=>window.__schedules.length===3);assert.ok(!btn("Confirm recurring delivery"));assert.ok(!body().includes("approved-a@fixture.invalid"));
 btn("Client A").click();await until(()=>window.__schedules.length===4);assert.ok(body().includes("Loading authorized schedules"));assert.ok(!btn("Confirm recurring delivery"));
 window.__schedules[3].resolve(schedule("a","fresh"));await until(()=>btn("Enable recurring email"));
 window.__schedules[2].resolve(schedule("b","late"));await new Promise(r=>setTimeout(r,50));assert.ok(!body().includes("approved-b@fixture.invalid"));
 assert.ok(!btn("Confirm recurring delivery"));assert.equal(window.__writes.length,0);
 btn("Enable recurring email").click();await until(()=>btn("Confirm recurring delivery"));btn("Confirm recurring delivery").click();await until(()=>window.__writes.length===1);
 assert.deepEqual(JSON.parse(JSON.stringify(window.__writes[0].payload)),{client_id:"a",action:"resume"});
 window.__writes[0].resolve({data:{...schedule("a","fresh").data[0],state:"active",next_run_at:4102444800000}});await until(()=>window.__schedules.length===5);assert.ok(!btn("Confirm recurring delivery"));
 window.__schedules[4].resolve({...schedule("a","active"),data:[{...schedule("a","active").data[0],state:"active"}]});await until(()=>btn("Pause"));
 assert.ok(body().includes("Recurring email enabled."));assert.equal(window.__writes.length,1);
 btn("Refresh schedules").click();await until(()=>window.__schedules.length===6);window.__schedules[5].resolve(schedule("b","foreign"));await until(()=>body().includes("Report schedule scope could not be verified"));
 assert.ok(!btn("Pause"));assert.ok(!btn("Enable recurring email"));assert.equal(window.__writes.length,1);
 btn("Retry register").click();await until(()=>window.__schedules.length===7);
 window.__schedules[6].resolve({...schedule("a","active"),data:[{...schedule("a","active").data[0],state:"active"}]});await until(()=>btn("Pause"));
 btn("Pause").click();await until(()=>window.__writes.length===2);
 btn("Client B").click();await until(()=>window.__schedules.length===8);
 window.__schedules[7].resolve(schedule("b","fresh"));await until(()=>btn("Enable recurring email"));
 window.__writes[1].resolve({data:{...schedule("a","old-action").data[0],state:"paused"}});
 await new Promise(r=>setTimeout(r,80));assert.ok(!body().includes("Schedule paused."));
 assert.equal(window.__schedules.length,8,"old action must not reload new client's register");
 assert.ok(body().includes("approved-b@fixture.invalid"));
 console.log("Actual EmployeeProvider and email-schedule React: A→B→A loading, late summary/reply rejection, stale error suppression, close/reopen, confirmation invalidation, cross-client fail-closed, explicit synthetic resume and delayed pause scoped to the original client only.");
}finally{dom.window.close();}
