import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

export const panels=Object.freeze({
  employee: ["/sign-in/page","/dashboard/shipments/page","/dashboard/billing/page"],
  client: ["/sign-in/page","/dashboard/allShipments/page","/dashboard/rateCheck/page"],
  master: ["/login/page","/sign-in/page","/(admin)/clients/page","/(admin)/rate-cards/page"],
});
function below(root,path){
  const actual=realpathSync(path), rel=relative(root,actual);
  if(!rel || isAbsolute(rel) || rel===".." || rel.startsWith("../") || rel.startsWith("..\\"))throw Error("Build artifact escaped selected directory");
  return actual;
}
function jsonFile(path){
  if(statSync(path).size>16*1024*1024)throw Error("Build manifest too large to inspect");
  return readFileSync(path,"utf8");
}
export function chunksFromManifest(text,route){
  const prefix='globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST['+JSON.stringify(route)+']=';
  if(!text.startsWith(prefix)||!text.trimEnd().endsWith(";"))throw Error("Unsupported or mismatched Next webpack manifest");
  // Treat generated JavaScript as data; never evaluate it or include source in output.
  const data=JSON.parse(text.trimEnd().slice(prefix.length,-1));
  if(!data.clientModules||typeof data.clientModules!=="object")throw Error("Missing client modules in build manifest");
  const chunks=new Set();
  for(const clientModule of Object.values(data.clientModules)){
    if(!Array.isArray(clientModule?.chunks))continue;
    for(const item of clientModule.chunks){
      if(typeof item!=="string"||!item.endsWith(".js"))continue;
      if(!/^static\/chunks\/[A-Za-z0-9_./%()+\[\]-]+\.js$/.test(item)||item.split("/").some(p=>p===".."||p==="."))throw Error("Unexpected static asset path");
      chunks.add(item);
    }
  }
  return chunks;
}
export function inspectPanelBuild(buildPath,panel){
  const routes=Object.hasOwn(panels,panel)?panels[panel]:null;
  if(!routes)throw Error("Panel must be employee, client or master");
  const root=realpathSync(buildPath);
  const mappings=JSON.parse(jsonFile(below(root,join(root,"app-path-routes-manifest.json"))));
  const samples=routes.map(route=>{
    const expected=route.replace(/\/\([^/]+\)/g,"").replace(/\/page$/,"")||"/";
    if(mappings[route]!==expected)throw Error("Required App Router path missing from build");
    const manifest=below(root,join(root,"server","app",route.slice(1)+"_client-reference-manifest.js"));
    const chunks=chunksFromManifest(jsonFile(manifest),route);
    const prefix="static/chunks/app"+route+"-";
    const entries=[...chunks].filter(chunk=>chunk.startsWith(prefix)&&/^[a-f0-9]+\.js$/.test(chunk.slice(prefix.length)));
    if(entries.length!==1)throw Error("Expected one content-hashed route entry chunk");
    const bytes=statSync(below(root,join(root,entries[0]))).size;
    if(bytes===0)throw Error("Route entry chunk is empty");
    return {route:expected,entry:entries[0],entry_bytes:bytes,chunks};
  });
  const signIns=samples.filter(s=>s.route==="/sign-in"||s.route==="/login");
  const privateRoutes=samples.filter(s=>!signIns.includes(s));
  if(new Set(samples.map(s=>s.entry)).size!==samples.length)throw Error("Route entry chunks are not independent");
  if(privateRoutes.some(route=>signIns.some(signIn=>signIn.chunks.has(route.entry))))throw Error("Private route entry in public sign-in bundle");
  return {panel,route_samples:samples.map(({route,entry,entry_bytes,chunks})=>({route,entry,entry_bytes,referenced_js_chunks:chunks.size})),private_entry_chunks_distinct:true,private_entry_chunks_absent_from_sign_in:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length!==4)throw Error("Usage: node pilot/ops-build-routes.mjs employee|client|master /path/to/webpack-build");
    console.log(JSON.stringify(inspectPanelBuild(process.argv[3],process.argv[2]),null,2));
  }catch(error){console.error("Build evidence check failed: "+error.message);process.exitCode=1;}
}
