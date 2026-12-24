// Production Next server with synthetic loopback-only Auth & gateway.
// Run only after a build with NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:18791,
// NEXT_PUBLIC_PSS_API_URL=http://127.0.0.1:18792 and synthetic test keys.
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
const root = fileURLToPath(new URL("../../",import.meta.url));
const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
const cookieValue=value=>"base64-"+encode(value);
const actorsByToken=new Map();
function fixture(slug,required=true){
 const id=randomUUID(),sessionId=randomUUID(),roleId=randomUUID(),now=Math.floor(Date.now()/1000);
 const user={id,aud:"authenticated",role:"authenticated",email:slug+"@fixture.test",app_metadata:{provider:"email"},user_metadata:{},created_at:new Date().toISOString(),is_anonymous:false};
 const jwt=[encode({alg:"HS256",typ:"JWT"}),encode({sub:id,session_id:sessionId,iss:"http://127.0.0.1:18791/auth/v1",aud:"authenticated",role:"authenticated",iat:now,exp:now+3600,aal:"aal1",email:user.email}),Buffer.alloc(32,1).toString("base64url")].join(".");
 const session={access_token:jwt,refresh_token:"synthetic-"+randomUUID(),token_type:"bearer",expires_in:3600,expires_at:now+3600,user};
 const profile={id,status:"active",display_name:slug,email:user.email,must_change_password:required,updated_at:"2026-12-24T17:00:00Z"};
 const employee={user_id:id,employee_code:"EMP-FIXTURE",workspace_slug:slug,employment_status:"active"};
 const context={user_id:id,profile_status:"active",employment_status:"active",audience:"employee",roles:[{scope:"employee",role_code:"operations_executive"}],active_client_ids:[],permissions:[],permission_overrides:[]};
 const actor={id,sessionId,roleId,user,session,profile,employee,context,workerMode:"ok"};
 actorsByToken.set(jwt,actor); return actor;
}
const rajesh=fixture("rajesh"),meenu=fixture("meenu"),recovery=fixture("recovery",false);
let workerCalls=0, authExchanges=0; const observedRoutes=[];
const send=(res,code,value)=>{res.writeHead(code,{"Content-Type":"application/json"});res.end(JSON.stringify(value));};
const body=async req=>{let data="";for await(const chunk of req)data+=chunk;return data?JSON.parse(data):{};};
const actorFor=req=>actorsByToken.get(req.headers.authorization?.replace(/^Bearer /,""));
const authServer=createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,"http://127.0.0.1:18791"),actor=actorFor(req); observedRoutes.push([req.method,u.pathname,Boolean(actor)]);
  if(u.pathname==="/auth/v1/.well-known/jwks.json"){send(res,200,{keys:[]});return;}
  if(u.pathname==="/auth/v1/token"&&u.searchParams.get("grant_type")==="pkce"){
   const payload=await body(req);authExchanges++;
   if(!["synthetic-recovery","synthetic-signin"].includes(payload.auth_code)||payload.code_verifier!=="synthetic-verifier-0123456789"){send(res,400,{code:"bad_code"});return;}
   send(res,200,recovery.session);return;
  }
  if(!actor){send(res,401,{code:"bad_jwt",message:"Synthetic invalid JWT"});return;}
  if(u.pathname==="/auth/v1/user"){send(res,200,actor.user);return;}
  if(u.pathname==="/rest/v1/rpc/get_auth_context"){send(res,200,actor.context);return;}
  if(u.pathname==="/rest/v1/profiles"&&u.searchParams.get("id")==="eq."+actor.id){send(res,200,[actor.profile]);return;}
  if(u.pathname==="/rest/v1/employee_profiles"&&u.searchParams.get("user_id")==="eq."+actor.id){send(res,200,[actor.employee]);return;}
  if(u.pathname==="/rest/v1/user_roles"){send(res,200,[{is_active:true,role_id:actor.roleId}]);return;}
  if(u.pathname==="/rest/v1/roles"){send(res,200,[{id:actor.roleId,role_code:"operations_executive",scope:"employee"}]);return;}
  if(u.pathname==="/rest/v1/employee_client_assignments"||u.pathname==="/rest/v1/role_permissions"){send(res,200,[]);return;}
  send(res,404,{error:"unexpected fixture route"});
 }catch{send(res,500,{error:"fixture failure"});}
});
const workerServer=createServer(async(req,res)=>{
 try{
  const actor=actorFor(req);if(req.url!=="/v1/auth/password-change"||req.method!=="POST"||!actor){send(res,403,{ok:false,error:{message:"Denied"}});return;}
  const payload=await body(req); workerCalls++;
  assert.equal(payload.expected_user_id,actor.id);assert.equal(payload.expected_session_id,actor.sessionId);assert.equal(payload.password,"Synthetic-local-pass-123");
  if(actor.workerMode==="html"){res.writeHead(200,{"Content-Type":"text/html"});res.end("<html>Login</html>");return;}
  actor.profile.must_change_password=false;
  send(res,200,{ok:true,password_changed:true,setup_complete:true,user_id:actor.id});
 }catch{send(res,500,{ok:false,error:{message:"Fixture failed"}});}
});
const get=(host,path,cookies="",method="GET",payload)=>new Promise((resolve,reject)=>{
 const headers={Host:host,...(cookies?{Cookie:cookies}:{}),...(payload?{"Content-Type":"application/json"}:{})};
 const r=request({hostname:"127.0.0.1",port:18793,path,method,headers},res=>{
  let text="";res.setEncoding("utf8");res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,text,json:()=>JSON.parse(text)}));
 });
 r.on("error",reject);r.setTimeout(15000,()=>r.destroy(Error("fixture request timed out")));r.end(payload?JSON.stringify(payload):undefined);
});
const scoped=(actor)=>"__Host-pss-employee-auth="+cookieValue(actor.session);
const legacy=(actor)=>"sb-127-auth-token="+cookieValue(actor.session);
const host="rajesh.admin.psslogistics.in",shared="admin-pss.vercel.app";
function collectedCookies(headers){
 return (headers["set-cookie"]??[]).filter(value=>!value.includes("Max-Age=0")&&!value.includes("max-age=0")).map(value=>value.split(";")[0]).filter(value=>!value.endsWith("=")).join("; ");
}
let child;
try{
 authServer.listen(18791,"127.0.0.1");await once(authServer,"listening");
 workerServer.listen(18792,"127.0.0.1");await once(workerServer,"listening");
 const env={...process.env,NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:18791",NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:"synthetic-local-publishable",NEXT_PUBLIC_PSS_API_URL:"http://127.0.0.1:18792",SUPABASE_SERVICE_ROLE_KEY:"synthetic-local-service",NEXT_TELEMETRY_DISABLED:"1"};
 child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","18793"],{cwd:root,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
 let log="";child.stdout.on("data",c=>log+=c.toString());child.stderr.on("data",c=>log+=c.toString());
 for(let i=0;i<100;i++){try{await get(shared,"/sign-in");break;}catch{if(child.exitCode!==null)throw Error("Next exited before readiness: "+log.slice(-500));await new Promise(r=>setTimeout(r,300));}}
 let r=await get(host,"/sign-in");assert.equal(r.status,200);assert.match(r.text,/Reset via the shared employee panel/);
 r=await get(shared,"/sign-in");assert.equal(r.status,200);assert.doesNotMatch(r.text,/Reset via the shared employee panel/);
 r=await get("api.admin.psslogistics.in","/sign-in");assert.equal(r.status,404);
 r=await get("a.b.admin.psslogistics.in","/sign-in");assert.equal(r.status,404);
 r=await get(host,"/dashboard");assert.equal(r.status,307);assert.equal(r.headers.location,"https://rajesh.admin.psslogistics.in/sign-in");
 r=await get(host,"/dashboard",legacy(rajesh));assert.equal(r.status,307);assert.match(r.headers.location,/\/sign-in$/);
 r=await get(host,"/dashboard",scoped(rajesh));assert.equal(r.status,307);assert.match(r.headers.location,/\/reset-password\?required=1$/,JSON.stringify(observedRoutes));
 r=await get(host,"/api/auth/recovery-status?required=1",scoped(rajesh));assert.equal(r.status,200,r.text);const token=r.json().contextToken;assert.equal(typeof token,"string");assert.equal(r.json().allowed,true);
 r=await get(host,"/api/auth/recovery-status?required=1",scoped(meenu));assert.equal(r.status,403);
 r=await get(host,"/api/auth/recovery-status?required=1",legacy(rajesh));assert.equal(r.status,401);
 r=await get(host,"/api/auth/recovery-status",scoped(rajesh)+"; pss_password_recovery=1");assert.equal(r.status,401);
 r=await get(host,"/api/auth/complete-password-change",scoped(rajesh),"POST");assert.equal(r.status,409);
 r=await get(host,"/api/auth/reset-password",scoped(rajesh),"POST",{password:"Synthetic-local-pass-123",required:true,contextToken:"forged"});assert.equal(r.status,409);assert.equal(workerCalls,0);
 // A proof from one verified employee cannot mutate any other account.
 r=await get("meenu.admin.psslogistics.in","/api/auth/reset-password",scoped(meenu),"POST",{password:"Synthetic-local-pass-123",required:true,contextToken:token});assert.equal(r.status,409);assert.equal(workerCalls,0);
 rajesh.workerMode="html";
 r=await get(host,"/api/auth/reset-password",scoped(rajesh),"POST",{password:"Synthetic-local-pass-123",required:true,contextToken:token});assert.equal(r.status,503);assert.equal(r.json().password_changed,null);assert.equal(rajesh.profile.must_change_password,true);assert.equal(workerCalls,1);
 rajesh.workerMode="ok";
 r=await get(host,"/api/auth/reset-password",scoped(rajesh),"POST",{password:"Synthetic-local-pass-123",required:true,contextToken:token});assert.equal(r.status,200,r.text);assert.equal(r.json().ok,true);assert.equal(rajesh.profile.must_change_password,false);assert.equal(workerCalls,2);assert.match(r.headers["set-cookie"].join(";"),/__Host-pss-employee-recovery=;/);
 r=await get(host,"/api/auth/complete-password-change",scoped(rajesh),"POST");assert.equal(r.status,200);
 // Shared password recovery uses an actual SDK PKCE exchange and the exact flow ID.
 const flowId="fixture-flow-012345";
 const verifier="sb-127-auth-token-flow-"+flowId+"-code-verifier="+cookieValue("synthetic-verifier-0123456789/recovery");
 r=await get(shared,"/auth/callback?next=/reset-password&code=synthetic-recovery&sb_flow_id="+flowId,verifier);
 assert.equal(r.status,307,r.text);assert.match(r.headers.location,/\/reset-password$/);assert.equal(authExchanges,1);
 const setCookies=r.headers["set-cookie"].join("; ");
 assert.match(setCookies,/__Host-pss-employee-recovery=[^;]+;[^]*Path=\//i);assert.match(setCookies,/HttpOnly/i);assert.match(setCookies,/Secure/i);
 let jar=collectedCookies(r.headers);assert.ok(jar.includes("__Host-pss-employee-recovery=")&&jar.includes("sb-127-auth-token="));
 r=await get(shared,"/api/auth/recovery-status",jar);assert.equal(r.status,200,r.text);const recoveryToken=r.json().contextToken;assert.equal(typeof recoveryToken,"string");
 r=await get(shared,"/api/auth/reset-password",jar,"POST",{password:"Synthetic-local-pass-123",required:false,contextToken:recoveryToken});assert.equal(r.status,200,r.text);assert.equal(r.json().ok,true);assert.equal(workerCalls,3);
 r=await get(shared,"/auth/callback?next=/reset-password&code=synthetic-signin&sb_flow_id="+flowId,"sb-127-auth-token-flow-"+flowId+"-code-verifier="+cookieValue("synthetic-verifier-0123456789"));assert.equal(r.status,307);assert.match(r.headers.location,/\/sign-in\?error=reset-link-required$/);assert.equal(authExchanges,2);assert.match(r.headers["set-cookie"].join(";"),/__Host-pss-employee-recovery=;/);
 r=await get(shared,"/auth/callback?next=/reset-password&code=synthetic-signin&sb_flow_id=!");assert.equal(r.status,307);assert.match(r.headers.location,/\/sign-in\?error=/);assert.equal(authExchanges,2);
 console.log("PASS: actual Next hostname routing, cookie segregation, wrong actor/host, temp-password gate, session-bound proof, HTML false success, actual PKCE flow and recovery marker.");
}finally{
 if(child&&child.exitCode===null){child.kill();await once(child,"exit").catch(()=>{});}
 authServer.close();workerServer.close();
}
