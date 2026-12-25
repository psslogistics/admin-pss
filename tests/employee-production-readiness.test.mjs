import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { verifyEmployeeShipmentPage } from "../lib/employee-shipment-page.ts";

const delay = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve=done; }); return { promise, resolve }; };
const session = (id="staff-a", token=id+"-token") => ({ user: { id }, access_token: token });
const json = (value, status=200) => new Response(JSON.stringify(value), { status, headers: {"content-type":"application/json"} });
function localModule(file, require) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL("../"+file,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function("require","exports",code)(require,exports);
  return exports;
}
function harness(fetcher) {
  let current=session(), refresh=()=>current, signsOut=0;
  const fetchCalls=[];
  const env = process.env.NEXT_PUBLIC_PSS_API_URL;
  const originalFetch=globalThis.fetch, originalWindow=globalThis.window;
  const entries=new Map([["pss-api:staff-a:/v1/dashboard/summary",{data:"old"}],["other","preserve"]]);
  const storage={get length(){return entries.size;},key:i=>[...entries.keys()][i]??null,removeItem:k=>entries.delete(k),getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)};
  globalThis.window={sessionStorage:storage,dispatchEvent:()=>{}};
  process.env.NEXT_PUBLIC_PSS_API_URL="https://synthetic-fixture.invalid";
  globalThis.fetch=async (url,init)=>{fetchCalls.push({url,init});return fetcher(url,init,fetchCalls.length);};
  const details=localModule("lib/pss-error-details.ts",()=>{throw Error("unexpected import");});
  const api=localModule("lib/pss-api.ts",id=>{
    if(id==="@/lib/pss-error-details")return details;
    if(id==="@/lib/supabase/client")return {createClient:()=>({auth:{getSession:async()=>({data:{session:current}}),refreshSession:async()=>({data:{session:refresh()}}),signOut:async()=>{signsOut++;current=null;}}})};
    throw Error("unexpected import "+id);
  });
  return {api,fetchCalls,entries,change:value=>{current=value;},refresh:fn=>{refresh=()=>{current=fn();return current;}},signsOut:()=>signsOut,close:()=>{globalThis.fetch=originalFetch;if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;if(env===undefined)delete process.env.NEXT_PUBLIC_PSS_API_URL;else process.env.NEXT_PUBLIC_PSS_API_URL=env;}};
}
test("concurrent employee reads deduplicate safely; only capability metadata is cached and no persisted snapshot is read",async()=>{
  const h=harness(async()=>json({ok:true,data:{value:1}}));
  try{
    const [a,b]=await Promise.all([h.api.pssApi("/v1/provider-capabilities"),h.api.pssApi("/v1/provider-capabilities")]);
    assert.deepEqual(a,b);assert.equal(h.fetchCalls.length,1);
    assert.equal(h.entries.has("pss-api:staff-a:/v1/dashboard/summary"),false);assert.equal(h.entries.get("other"),"preserve");
    await h.api.pssApi("/v1/provider-capabilities");assert.equal(h.fetchCalls.length,1);
    await h.api.pssApi("/v1/dashboard/summary");await h.api.pssApi("/v1/dashboard/summary");assert.equal(h.fetchCalls.length,3);
    await h.api.pssApi("/v1/provider-capabilities",{cache:"no-store"});assert.equal(h.fetchCalls.length,4);
    h.change(session("staff-b"));await h.api.pssApi("/v1/provider-capabilities");assert.equal(h.fetchCalls.length,5);
  }finally{h.close();}
});
test("old GET cannot overwrite cache nor remove newer in-flight entry after write invalidation",async()=>{
  const old=deferred(), fresh=deferred();
  const h=harness(async(_,init,n)=>n===1?old.promise:n===3?fresh.promise:json({ok:true,data:"write"}));
  try{
    const a=h.api.pssApi("/v1/provider-capabilities");await delay();
    await h.api.pssApi("/v1/tasks",{method:"POST",body:"{}"});
    const b=h.api.pssApi("/v1/provider-capabilities");await delay();
    old.resolve(json({ok:true,data:"old"}));await a;
    const c=h.api.pssApi("/v1/provider-capabilities");await delay();assert.equal(h.fetchCalls.length,3);
    fresh.resolve(json({ok:true,data:"fresh"}));assert.equal((await b).data,"fresh");assert.equal((await c).data,"fresh");
    assert.equal((await h.api.pssApi("/v1/provider-capabilities")).data,"fresh");assert.equal(h.fetchCalls.length,3);
  }finally{h.close();}
});
test("current actor cannot be replaced by user-supplied Authorization; same-account 401 retry preserves idempotency and custom headers",async()=>{
  const h=harness(async(_,__,n)=>n===1?json({ok:false,error:{}},401):json({ok:true,data:{id:"saved"}}));
  try{
    h.refresh(()=>session("staff-a","refreshed"));
    const headers=new Headers({"authorization":"wrong","idempotency-key":"fixture-retry","x-test":"present"});
    assert.equal((await h.api.pssApi("/v1/tasks",{method:"POST",body:"{}",headers,expectedUserId:"staff-a"})).data.id,"saved");
    assert.equal(h.fetchCalls.length,2);
    for(const request of h.fetchCalls){assert.equal(request.init.headers.get("idempotency-key"),"fixture-retry");assert.equal(request.init.headers.get("x-test"),"present");assert.equal(request.init.cache,"no-store");}
    assert.equal(h.fetchCalls[0].init.headers.get("authorization"),"Bearer staff-a-token");
    assert.equal(h.fetchCalls[1].init.headers.get("authorization"),"Bearer refreshed");
  }finally{h.close();}
});
test("account pin and changed refresh actor prevent cross-account replay without signing out new user",async()=>{
  const h=harness(async()=>json({ok:false,error:{}},401));
  try{
    await assert.rejects(h.api.pssApi("/v1/tasks",{method:"POST",body:"{}",expectedUserId:"staff-b"}),/account changed/i);assert.equal(h.fetchCalls.length,0);
    h.refresh(()=>session("staff-b"));
    await assert.rejects(h.api.pssApi("/v1/tasks",{method:"POST",body:"{}"}),/account changed/i);assert.equal(h.fetchCalls.length,1);assert.equal(h.signsOut(),0);
  }finally{h.close();}
});
test("in-flight response after logout or new actor is not returned to old UI",async()=>{
  const response=deferred();const h=harness(async()=>response.promise);
  try{
    const task=h.api.pssApi("/v1/shipments");await delay();h.api.clearPssSession();h.change(session("staff-b"));response.resolve(json({ok:true,data:["old account"]}));
    await assert.rejects(task,/account changed/i);assert.equal(h.signsOut(),0);
  }finally{h.close();}
});
test("malformed 2xx and explicit failure envelopes do not confirm or cache any operation",async()=>{
  const h=harness(async(_,__,n)=>n===1?new Response("<html>Login</html>"):n===2?json({ok:false}):json({ok:true,data:"confirmed"},202));
  try{
    await assert.rejects(h.api.pssApi("/v1/tasks",{method:"POST",body:"{}"}),e=>e.status===502&&e.details.retryable===false);
    await assert.rejects(h.api.pssApi("/v1/provider-capabilities"),e=>e.status===502);
    assert.equal((await h.api.pssApi("/v1/provider-capabilities")).data,"confirmed");
    assert.equal(h.fetchCalls.length,3);
  }finally{h.close();}
});
test("caller cancellation is forwarded without sharing cancelled request, and invalid API destination sends nothing",async()=>{
  const h=harness(async(_,init)=>{if(init.signal.aborted)throw new DOMException("Cancelled","AbortError");return json({ok:true});});
  try{
    await assert.rejects(h.api.pssApi("https://other.invalid/"),/invalid pss api path/i);assert.equal(h.fetchCalls.length,0);
    const controller=new AbortController();controller.abort();
    await assert.rejects(h.api.pssApi("/v1/shipments",{signal:controller.signal}),e=>e.status===408);
    await h.api.pssApi("/v1/shipments");assert.equal(h.fetchCalls.length,2);
  }finally{h.close();}
});
test("shipment pages verify assigned scope, exact cursor, duplicate IDs and truthful has_more",()=>{
  const rows=Array.from({length:50},(_,i)=>({id:"ship-"+i,client_id:"one"}));
  const value={data:rows,pagination:{offset:0,limit:50,next_offset:50,has_more:true,total:51}};
  assert.equal(verifyEmployeeShipmentPage(value,["one"],0,50).rows.length,50);
  assert.throws(()=>verifyEmployeeShipmentPage({...value,data:[...rows.slice(0,49),{id:"foreign",client_id:"two"}]},["one"],0,50),/scope/);
  assert.throws(()=>verifyEmployeeShipmentPage({...value,data:[...rows.slice(0,49),rows[0]]},["one"],0,50),/scope/);
  assert.throws(()=>verifyEmployeeShipmentPage({...value,pagination:{...value.pagination,has_more:false}},["one"],0,50),/pagination/);
  assert.throws(()=>verifyEmployeeShipmentPage({...value,pagination:{...value.pagination,next_offset:0}},["one"],0,50),/pagination/);
  assert.throws(()=>verifyEmployeeShipmentPage({...value,data:undefined},["one"],0,50),/pagination/);
  const empty={data:[],pagination:{offset:0,limit:50,next_offset:0,has_more:false,total:0}};
  assert.equal(verifyEmployeeShipmentPage(empty,["one"],0,50).rows.length,0);
});


test("bound workspace prevents new operations after session changes or explicit sign-out",async()=>{
  const h=harness(async()=>json({ok:true}));
  try{
    h.api.bindPssWorkspaceActor("staff-a");
    await h.api.pssApi("/v1/tasks");assert.equal(h.fetchCalls.length,1);
    h.change(session("staff-b"));
    await assert.rejects(h.api.pssApi("/v1/tasks",{method:"POST",body:"{}"}),/account changed/i);
    assert.equal(h.fetchCalls.length,1);
    h.api.clearPssSession();
    await assert.rejects(h.api.pssApi("/v1/tasks"),/session has expired/i);assert.equal(h.fetchCalls.length,1);
    h.api.bindPssWorkspaceActor("staff-b");
    await h.api.pssApi("/v1/tasks");assert.equal(h.fetchCalls.length,2);
  }finally{h.close();}
});

test("global search indexes only authorized result types and assigned shipments",()=>{
  const indexModule=localModule("lib/employee-search.ts",id=>id==="@/components/navigation/navigation-config"?{allNavigationItems:[]}:(()=>{throw Error("Unexpected import "+id)})());
  const actor={name:"Fixture",id:"staff",permissions:["admin.tracking.view","admin.clients.view"],assignedClientIds:["one"]};
  const clients=[{id:"one",name:"Assigned",status:"Active",lastActivity:"Today"},{id:"two",name:"Foreign",status:"Active",lastActivity:"Today"}];
  const shipments=[{id:"A-1",clientId:"one",route:"Delhi - Pune",status:"Booked"},{id:"B-2",clientId:"two",route:"Mumbai - Surat",status:"Booked"}];
  const index=indexModule.getEmployeeSearchIndex(actor,clients,[{id:"secret",title:"Task"}],[],[{id:"hidden",title:"Hidden"}],shipments);
  assert.deepEqual(index.map(row=>row.id),["client-one","shipment-A-1"]);
  assert.equal(indexModule.searchEmployeeIndex("A-1",index)[0].href,"/dashboard/tracking?id=A-1");
  assert.equal(indexModule.searchEmployeeIndex("Foreign",index).length,0);
  assert.equal(indexModule.searchEmployeeIndex("B-2",index).length,0);
  assert.equal(indexModule.getEmployeeSearchIndex({...actor,permissions:[]},clients,[],[],[],shipments).length,0);
});

test("read, write and document deadlines abort their network request with truthful retry state",async()=>{
  const native=globalThis.setTimeout,deadlines=[];
  const h=harness(async(_,init)=>new Promise((_,reject)=>init.signal.addEventListener("abort",()=>reject(new DOMException("Timed out","AbortError")),{once:true})));
  globalThis.setTimeout=(fn,ms,...args)=>{deadlines.push(ms);return native(fn,5,...args);};
  try{
    await assert.rejects(h.api.pssApi("/v1/shipments"),e=>e.status===408&&e.details.retryable===true);
    await assert.rejects(h.api.pssApi("/v1/tasks",{method:"POST",body:"{}"}),e=>e.status===408&&e.details.retryable===false);
    await assert.rejects(h.api.pssApi("/v1/shipments/test/label?download=1",{cache:"no-store"}),e=>e.status===408);
    assert.deepEqual(deadlines,[15000,45000,45000]);
  }finally{globalThis.setTimeout=native;h.close();}
});
