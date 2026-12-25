import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

test("isolated staging site runs current Master preview/publish flow with loopback-only guards", {timeout:60_000}, async () => {
  const cwd=fileURLToPath(new URL("../",import.meta.url));
  // Credentials are not needed. The child receives only machine process essentials.
  const safeEnv={PATH:process.env.PATH??process.env.Path,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,PSS_PILOT_PORT:"0"};
  for(const key of Object.keys(safeEnv)) if(safeEnv[key]===undefined)delete safeEnv[key];
  const child=spawn(process.execPath,["--experimental-strip-types","pilot/staging-console.mjs"],{cwd,env:safeEnv,stdio:["ignore","pipe","pipe"],windowsHide:true});
  let stderr="",stdout="";
  child.stderr.on("data",chunk=>{stderr=(stderr+chunk).slice(-4000);});
  const base=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("staging console startup timed out")),15_000);
    const cleanup=()=>clearTimeout(timer);
    child.once("error",e=>{cleanup();reject(e);});
    child.once("exit",code=>{cleanup();reject(new Error("staging console exited "+code+": "+stderr));});
    child.stdout.on("data",chunk=>{
      stdout=(stdout+chunk).slice(-4000);
      const match=stdout.match(/PSS isolated staging: (http:\/\/127\.0\.0\.1:\d+)/);
      if(match){cleanup();resolve(match[1]);}
    });
  }).catch(error=>{child.kill();throw error;});
  try{
    const page=await fetch(base+"/",{signal:AbortSignal.timeout(3000)});
    assert.equal(page.status,200);
    assert.equal(page.headers.get("cache-control"),"no-store");
    assert.match(await page.text(),/LOOPBACK ONLY · SYNTHETIC DATA/);
    const post=(origin=base,header="1")=>fetch(base+"/pilot",{method:"POST",headers:{Origin:origin,"x-pss-test":header},signal:AbortSignal.timeout(25_000)});
    assert.equal((await post("http://invalid.local")).status,403);
    assert.equal((await post(base,"0")).status,403);
    for(let iteration=0;iteration<2;iteration++){
      const response=await post();
      assert.equal(response.status,200,stderr);
      const result=await response.json();
      assert.equal(result.ok,true);
      assert.equal(result.checks.length,7);
      assert.equal(result.standardFreight,60);
      assert.equal(result.exactFreight,220);
      assert.ok(result.checks.some(check=>check.includes("mismatched review digest")));
    }
  }finally{
    const exited=once(child,"exit");
    child.kill();
    const timer=setTimeout(()=>child.kill("SIGKILL"),3000);
    await exited;
    clearTimeout(timer);
  }
});
