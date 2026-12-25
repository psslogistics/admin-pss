import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,relative,isAbsolute,dirname } from "node:path";
import { chunksFromManifest,inspectPanelBuild,panels } from "./ops-build-routes.mjs";
const mockManifest=(route,chunks)=>'globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST['+JSON.stringify(route)+']='+JSON.stringify({clientModules:{x:{chunks}}})+";";
test("reads only known JSON assignment, never evaluates generated Javascript",()=>{
  const route="/sign-in/page",chunk="static/chunks/app/sign-in/page-123a.js";
  assert.deepEqual([...chunksFromManifest(mockManifest(route,["123",chunk]),route)],[chunk]);
  assert.throws(()=>chunksFromManifest("globalThis.sideEffect=true",route));
  assert.throws(()=>chunksFromManifest(mockManifest("/wrong/page",[chunk]),route));
  assert.throws(()=>chunksFromManifest(mockManifest(route,["static/chunks/../../bad.js"]),route));
});
test("independent hashed route entries absent on login, rejects private entry in login manifest",()=>{
  const root=realpathSync(tmpdir()), dir=mkdtempSync(join(root,"pss-build-routes-fixture-"));
  try{
    const routes=panels.employee,mapping={};const names=[];
    for(let i=0;i<routes.length;i++){
      const route=routes[i],chunk="static/chunks/app"+route+"-abc"+i+".js", manifest=join(dir,"server","app",route.slice(1)+"_client-reference-manifest.js");
      mapping[route]=route.replace(/\/page$/,"");
      for(const path of [manifest,join(dir,chunk)])mkdirSync(dirname(path),{recursive:true});
      writeFileSync(join(dir,chunk),"synthetic");
      writeFileSync(manifest,mockManifest(route,[chunk]));
      names.push({manifest,chunk});
    }
    writeFileSync(join(dir,"app-path-routes-manifest.json"),JSON.stringify(mapping));
    assert.equal(inspectPanelBuild(dir,"employee").route_samples.length,3);
    writeFileSync(names[0].manifest,mockManifest(routes[0],[names[0].chunk,names[1].chunk]));
    assert.throws(()=>inspectPanelBuild(dir,"employee"),/Private route entry/);
    writeFileSync(names[0].manifest,mockManifest(routes[0],[names[0].chunk]));
    rmSync(join(dir,names[1].chunk));
    assert.throws(()=>inspectPanelBuild(dir,"employee"));
  }finally{
    const target=realpathSync(dir), rel=relative(root,target);
    if(!rel.startsWith("pss-build-routes-fixture-")||isAbsolute(rel)||rel.includes("/")||rel.includes("\\"))throw Error("Unsafe cleanup denied");
    rmSync(target,{recursive:true,force:true});
  }
});
