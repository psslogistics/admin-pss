import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
const root = new URL("../../", import.meta.url);
async function bundle(path) {
  const output = await build({entryPoints:[fileURLToPath(new URL(path,root))],bundle:true,format:"esm",platform:"node",write:false,logLevel:"silent"});
  return import("data:text/javascript;base64,"+Buffer.from(output.outputFiles[0].contents).toString("base64"));
}
const { workspaceHost, classifyWorkspaceHost, employeeWorkspaceOriginSlug, normalizeWorkspaceSlug, workspaceIdentityMatches, publicWorkspacePath } = await bundle("lib/auth/workspace-host-policy.ts");
const { authCookieOptions, safeNextPath } = await bundle("lib/auth/workspace-routing.ts");
test("only exact canonical one-label employee workspaces and configured shared domains resolve",()=>{
  assert.equal(workspaceHost("fixture-employee"),"fixture-employee.admin.psslogistics.in");
  assert.equal(workspaceHost("FIXTURE"),null);
  for(const slug of ["",null,42,"admin","api","employee","mail","xn--bad","a.b","-a","a-","a".repeat(64),"a/b","foo@bar"]) assert.equal(workspaceHost(slug),null,String(slug));
  assert.equal(normalizeWorkspaceSlug("  Fixture-Employee  "),"fixture-employee");
  assert.deepEqual(classifyWorkspaceHost("FIXTURE-EMPLOYEE.ADMIN.PSSLOGISTICS.IN:443"),{kind:"workspace",slug:"fixture-employee",hostname:"fixture-employee.admin.psslogistics.in"});
  for(const h of ["admin.psslogistics.in","employee.psslogistics.in","admin-pss.vercel.app","localhost:4578","127.0.0.1:9090","branch-hash.vercel.app"])assert.equal(classifyWorkspaceHost(h,["branch-hash.vercel.app"]).kind,"shared",h);
  for(const h of ["",null,"api.admin.psslogistics.in","a.b.admin.psslogistics.in","a.admin.psslogistics.in.evil.test","evil-psslogistics.in","a.psslogistics.in","evil.vercel.app","a.admin.psslogistics.in.","a.admin.psslogistics.in:80","a.admin.psslogistics.in:0443","a.admin.psslogistics.in@evil.test","a.admin.psslogistics.in,evil.test"])assert.equal(classifyWorkspaceHost(h).kind,"invalid",String(h));
});
test("CORS classification accepts only exact https nested workspace origins",()=>{
  assert.equal(employeeWorkspaceOriginSlug("https://fixture-employee.admin.psslogistics.in"),"fixture-employee");
  for(const origin of [null,"null","http://fixture-employee.admin.psslogistics.in","https://fixture-employee.admin.psslogistics.in:443","https://fixture-employee.admin.psslogistics.in/","https://admin.admin.psslogistics.in","https://fixture.admin.psslogistics.in.evil.test","https://a.b.admin.psslogistics.in","https://fixture.admin.psslogistics.in@evil.test","https://FIXTURE.admin.psslogistics.in"])assert.equal(employeeWorkspaceOriginSlug(origin),null,String(origin));
});
test("own authenticated active exact employee only; role, audience & directory freshness fail closed",()=>{
  const context={user_id:"fixture-a",profile_status:"active",employment_status:"active",audience:"employee",roles:[{scope:"employee",role_code:"operations_executive"}]};
  const employee={user_id:"fixture-a",workspace_slug:"fixture-a",employment_status:"active"};
  assert.equal(workspaceIdentityMatches("fixture-a","fixture-a",context,employee),true);
  for(const change of [{user_id:"fixture-b"},{profile_status:"pending"},{employment_status:"disabled"},{audience:"client"},{roles:[]},{roles:[null]},{roles:[{scope:"system",role_code:"super_admin"}]},{roles:[{scope:"employee"},{scope:"system"}]},{roles:[{scope:"client"}]}])assert.equal(workspaceIdentityMatches("fixture-a","fixture-a",{...context,...change},employee),false,JSON.stringify(change));
  for(const change of [{user_id:"fixture-b"},{workspace_slug:"fixture-b"},{workspace_slug:"FIXTURE-A"},{employment_status:"disabled"},{workspace_slug:null}])assert.equal(workspaceIdentityMatches("fixture-a","fixture-a",context,{...employee,...change}),false,JSON.stringify(change));
  assert.equal(workspaceIdentityMatches("fixture-b","fixture-a",context,employee),false);
  assert.equal(workspaceIdentityMatches("fixture-a","fixture-a",null,employee),false);
  assert.equal(workspaceIdentityMatches("fixture-a","fixture-a",context,null),false);
});
test("unique session key and host-only secure cookie never reuse root sessions; shared compatibility",()=>{
  const cfg=authCookieOptions("fixture-a.admin.psslogistics.in",true);
  assert.equal(cfg.name,"__Host-pss-employee-auth"); assert.equal(cfg.path,"/"); assert.equal(cfg.secure,true); assert.equal(cfg.sameSite,"lax"); assert.equal("domain" in cfg,false);
  assert.equal(authCookieOptions("fixture-a.admin.psslogistics.in",false).secure,true);
  assert.equal(authCookieOptions("employee.psslogistics.in",true).domain,".psslogistics.in");
  assert.equal(authCookieOptions("admin-pss.vercel.app",true).domain,undefined);
  assert.equal(authCookieOptions("admin-pss.vercel.app",true).name,undefined);
});
test("only public safe GET/HEAD paths bypass employee verification, no query/URL open redirect",()=>{
  for(const p of ["/","/sign-in","/access-denied","/auth/callback"])assert.equal(publicWorkspacePath(p,"GET"),true,p);
  for(const p of ["/dashboard","/dashboard/bookings","/api/auth/reset-password","/reset-password","/api/auth/recovery-status","/api/rate-cards","/auth/callback/extra"]) assert.equal(publicWorkspacePath(p,"GET"),false,p);
  assert.equal(publicWorkspacePath("/auth/callback","POST"),false);
  for(const p of [null,"https://evil.test","//evil.test","/\\evil.test","/\r\nfoo","/\t/evil.test"])assert.equal(safeNextPath(p),"/dashboard",String(p));
  assert.equal(safeNextPath("/reset-password"),"/reset-password");
});
