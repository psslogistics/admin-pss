// Synthetic form-only browser regression. Mock fetch; never use a real
// account, credential, session, reset link or provider endpoint.
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";
import {resolve} from "node:path";
const deps=process.env.PSS_UI_TEST_DEPS;
if(!deps)throw Error("Set PSS_UI_TEST_DEPS");
const {JSDOM}=createRequire(resolve(deps,"package.json"))("jsdom");
const root=resolve(process.cwd());
const fixture=`
import React from "react";import{createRoot}from"react-dom/client";
import ResetPasswordPage from "./app/reset-password/page";
function App(){
 const [required,setRequired]=React.useState(false);
 window.__required=required;
 React.useLayoutEffect(()=>{window.__paint.push({required,inputs:[...document.querySelectorAll('input[type=password]')].map(el=>el.value)})},[required]);
 return <><button onClick={()=>setRequired(v=>!v)}>Switch recovery fixture</button><ResetPasswordPage/></>;
}
createRoot(document.getElementById("root")).render(<App/>);
`;
const out=await build({stdin:{contents:fixture,loader:"tsx",resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"synthetic",setup(b){
 b.onResolve({filter:/^next\/(navigation|image)$/},args=>({path:args.path,namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="next/image" ? `export default function Image(){return null;}` : `export const useSearchParams=()=>new URLSearchParams(window.__required?"required=1":"");const router={replace:path=>window.__routes.push(path)};export const useRouter=()=>router;`,loader:"js"}));
}}],logLevel:"silent"});
const dom=new JSDOM('<!doctype html><div id="root"></div>',{runScripts:"outside-only",pretendToBeVisual:true,url:"https://fixture.invalid"});
try{
 const{window}=dom,{document}=window;Object.assign(window,{__required:false,__reads:[],__writes:[],__paint:[],__routes:[]});
 window.fetch=(path,options)=>new Promise((resolve,reject)=>{
 const entry={path,options,resolve,reject};
 (options.method==="POST"?window.__writes:window.__reads).push(entry);
 });
 window.eval(out.outputFiles[0].text);
 const btn=text=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===text);
 const heading=()=>document.querySelector("h1")?.textContent;
 const until=async(fn)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error("Fixture timeout "+heading());};
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
 const fill=()=>{for(const input of document.querySelectorAll('input[type=password]')){Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set.call(input,"synthetic-example-password");input.dispatchEvent(new window.Event("input",{bubbles:true}));}};
 await until(()=>window.__reads.length===1);
 window.__reads[0].resolve(json({allowed:true,contextToken:"fixture-token-A"}));await until(()=>heading()==="Set a new password");
 fill();btn("Switch recovery fixture").click();await until(()=>window.__reads.length===2);
 assert.deepEqual(Array.from(window.__paint.at(-1).inputs),[],"a mode switch must hide the old verified form before paint");
 assert.equal(document.querySelector('input[type=password]'),null);
 assert.equal(window.__reads[0].options.signal.aborted,true);
 btn("Switch recovery fixture").click();await until(()=>window.__reads.length===3);
 window.__reads[1].resolve(json({allowed:true,contextToken:"late-stale-B"}));
 await new Promise(r=>setTimeout(r,30));assert.equal(heading(),"Verify your reset link");
 window.__reads[2].resolve(json({allowed:true,contextToken:"fixture-token-A2"}));await until(()=>heading()==="Set a new password");
 assert.ok([...document.querySelectorAll('input[type=password]')].every(el=>el.value===""));
 fill();
 document.querySelector("form").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
 await until(()=>window.__writes.length===1);
 assert.deepEqual(JSON.parse(window.__writes[0].options.body),{password:"synthetic-example-password",required:false,contextToken:"fixture-token-A2"});
 btn("Switch recovery fixture").click();await until(()=>window.__reads.length===4);
 window.__reads[3].resolve(json({allowed:true,contextToken:"fixture-token-B2"}));await until(()=>heading()==="Set a new password");
 assert.ok(document.querySelector('button[aria-busy]').disabled,"old pending write must block a new submission");
 window.__writes[0].resolve(json({ok:true}));await until(()=>window.__reads.length===5);
 assert.equal(window.__routes.length,0,"old completion cannot navigate the new flow");
 assert.equal(heading(),"Verify your reset link");assert.equal(window.__writes.length,1);
 window.__reads[4].resolve(json({allowed:true,contextToken:"fixture-token-B3"}));await until(()=>heading()==="Set a new password");
 fill();document.querySelector("form").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
 await until(()=>window.__writes.length===2);assert.equal(JSON.parse(window.__writes[1].options.body).required,true);
 window.__writes[1].resolve(json({ok:false,password_changed:null,error:"Unconfirmed fixture"},503));await until(()=>heading()==="Password setup");
 assert.equal(document.querySelector('input[type=password]'),null);assert.equal(window.__routes.length,0);
 btn("Retry verification").click();await until(()=>window.__reads.length===6);window.__reads[5].resolve(new Response("<html>bad response</html>",{status:200,headers:{"content-type":"text/html"}}));await until(()=>heading()==="Password setup");assert.equal(document.querySelector('input[type=password]'),null);
 btn("Retry verification").click();await until(()=>window.__reads.length===7);window.__reads[6].resolve(json({allowed:true,contextToken:"fixture-token-B4"}));await until(()=>heading()==="Set a new password");
 fill();document.querySelector("form").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));await until(()=>window.__writes.length===3);
 window.__writes[2].resolve(json({ok:true}));await until(()=>window.__routes.length===1);assert.equal(window.__routes[0],"/sign-in");
 console.log("Password setup UI fixture: no stale form on mode switch, aborted/late status, blank fields, exact required/proof payload, pending lock survives mode change, fresh re-verification, ambiguous/HTML denial, confirmed redirect only.");
}finally{dom.window.close()}
