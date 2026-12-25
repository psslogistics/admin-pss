// Run against a completed synthetic loopback webpack build, never production.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { createRequire } from "node:module";
import { readFileSync,statSync } from "node:fs";
import { once } from "node:events";
const req=createRequire(import.meta.url);
const port=18863;
const conf={...process.env,NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:18791",NEXT_PUBLIC_PSS_API_URL:"http://127.0.0.1:18792",NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-local",SUPABASE_SERVICE_ROLE_KEY:"synthetic-service-role-local-test-only",NEXT_TELEMETRY_DISABLED:"1"};
const get=path=>new Promise((resolve,reject)=>{
 const r=request({hostname:"127.0.0.1",port,path,headers:{Host:"admin-pss.vercel.app"}},res=>{
  const chunks=[];res.on("data",x=>chunks.push(x));res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
 });r.on("error",reject);r.setTimeout(8000,()=>r.destroy(Error("Fixture request timed out")));r.end();
});
const manifest=JSON.parse(readFileSync(".next/react-loadable-manifest.json","utf8"));
const notification=Object.entries(manifest).find(([key])=>key.includes("employee-notifications-register"));
assert.ok(notification?.[1]?.files?.length,"notification register must compile to separate lazy chunk");
let child;
try{
 child=spawn(process.execPath,[req.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","-p",String(port)],{env:conf,stdio:["ignore","pipe","pipe"],windowsHide:true});
 let logs="";child.stdout.on("data",x=>logs+=x.toString());child.stderr.on("data",x=>logs+=x.toString());
 let response;
 for(let i=0;i<80;i++){
  try{response=await get("/sign-in");break;}catch{if(child.exitCode!==null)throw Error("Local Next start exited: "+logs.slice(-1000));await new Promise(r=>setTimeout(r,100));}
 }
 assert.equal(response?.status,200,logs.slice(-1000));const html=response.body.toString("utf8");
 const initializer=html.indexOf('localStorage.getItem("pss-theme")');
 assert.ok(initializer>=0 && initializer<html.indexOf("</head>"),"theme applied before body first paint");
 assert.match(String(response.headers["content-security-policy"]),/script-src 'self' 'unsafe-inline'/);
 for(const chunk of notification[1].files){
  const asset=await get("/_next/"+chunk);assert.equal(asset.status,200);assert.match(String(asset.headers["cache-control"]),/immutable/);assert.equal(asset.body.length,statSync(".next/"+chunk).size);
 }
 const hero=await get("/auth-login-hero.webp");assert.equal(hero.status,200);assert.match(String(hero.headers["content-type"]),/image\/webp/);
 console.log("Actual Next HTTP: prepaint theme initializer in head, existing CSP, lazy notification chunk immutable caching, WebP static response.");
}finally{if(child&&child.exitCode===null){child.kill();await once(child,"exit");}}
