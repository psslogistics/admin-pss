// Actual React finance panels against synthetic Worker responses. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const deps = process.env.PSS_UI_TEST_DEPS;
if (!deps) throw Error("PSS_UI_TEST_DEPS must point to isolated jsdom dependencies.");
const { JSDOM } = createRequire(resolve(deps, "package.json"))("jsdom");
const root = resolve(process.cwd());
const bundle = await build({
  stdin:{contents:`
    import React,{useState} from "react";
    import {createRoot} from "react-dom/client";
    import EmployeeWallet from "./components/dashboard/employee-wallet";
    import EmployeeBilling from "./components/dashboard/employee-billing";
    import {TestScope} from "@/components/dashboard/employee-provider";
    function App(){
      const [scope,setScope]=useState("client-a");
      const [allowed,setAllowed]=useState(true);
      return <TestScope.Provider value={{profile:{id:"employee-a",assignedClientIds:[scope]},can:()=>allowed,getVisibleClients:()=>[{id:scope,name:"Synthetic "+scope}]}}>
        <button onClick={()=>setScope("client-b")}>Change scope</button>
        <button onClick={()=>setAllowed(false)}>Revoke finance</button>
        {document.body.dataset.panel==="wallet"?<EmployeeWallet/>:<EmployeeBilling/>}
      </TestScope.Provider>
    }
    createRoot(document.getElementById("root")!).render(<App/>);
  `,loader:"tsx",resolveDir:root},
  bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",
  define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},
  plugins:[{name:"synthetic-worker-provider",setup(builder){
    builder.onResolve({filter:/^@\/components\/dashboard\/employee-provider$/},()=>({path:"provider",namespace:"synthetic"}));
    builder.onResolve({filter:/^@\/lib\/pss-api$/},()=>({path:"api",namespace:"synthetic"}));
    builder.onLoad({filter:/^provider$/,namespace:"synthetic"},()=>({contents:'import {createContext,useContext} from "react";export const TestScope=createContext(null);export const useEmployee=()=>useContext(TestScope);',loader:"js",resolveDir:root}));
    builder.onLoad({filter:/^api$/,namespace:"synthetic"},()=>({contents:'export const pssApi=(path,init)=>window.syntheticApi(path,init);export const getPssErrorDetails=(error)=>({message:String(error?.message??error),retryable:true});',loader:"js",resolveDir:root}));
  }}],logLevel:"silent",
});
async function run(panel,handler,verify){
  const dom=new JSDOM('<!doctype html><body data-panel="'+panel+'"><div id="root"></div></body>',{runScripts:"outside-only",pretendToBeVisual:true,url:"http://local-finance.invalid"});
  const {window}=dom,{document}=window;
  window.syntheticApi=handler;
  const body=()=>document.body.textContent;
  const button=label=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===label);
  async function until(check){for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error("UI did not reach expected state: "+body().slice(0,500));}
  try{window.eval(bundle.outputFiles[0].text);await verify({body,button,until,document,window});}
  finally{window.close();}
}
const wallet=(id,client="client-a",extra={})=>({id,client_id:client,reference:id,status:"posted",type:"credit",amount:1,balance_after:1,...extra});
const billing=(id,client="client-a")=>({id,client_id:client,invoice_number:id,amount:1});
const page=(data,offset=0,total=data.length,extra={})=>({ok:true,data,pagination:{total,offset,next_offset:offset+data.length,has_more:offset+data.length<total},...extra});

test("wallet: pending/null/empty values never appear as an actual zero balance",()=>run("wallet",async()=>page([wallet("Missing amount","client-a",{amount:null,balance_after:""}),wallet("Pending credit","client-a",{status:"pending",balance_after:0}),wallet("Real zero","client-a",{amount:0,balance_after:0})]),async({document,until})=>{
  await until(()=>document.body.textContent.includes("Missing amount"));
  const rows=[...document.querySelectorAll("article")];
  assert.equal(rows.length,3);
  assert.match(rows[0].textContent,/Amount unavailable/);assert.doesNotMatch(rows[0].textContent,/₹0/);
  assert.match(rows[1].textContent,/Balance after: Not posted/);
  assert.match(rows[2].textContent,/₹0/);
}));
test("wallet: unassigned record denied, no false empty state; retry succeeds",()=>{let foreign=true;return run("wallet",async()=>page([wallet("Foreign transaction",foreign?"client-b":"client-a")]),async({body,button,until})=>{
  await until(()=>body().includes("Foreign transaction")||body().includes("could not be verified"));
  assert.doesNotMatch(body(),/Foreign transaction|No wallet activity/);assert.match(body(),/could not be verified/i);
  foreign=false;button("Retry").click();await until(()=>body().includes("Foreign transaction"));
})});
test("wallet: refresh error never renders old rows as current or false empty",()=>{let failed=false;return run("wallet",async()=>{if(failed)throw Error("Synthetic network failure");return page([wallet("Old transaction")])},async({body,button,until})=>{
  await until(()=>body().includes("Old transaction"));failed=true;button("Refresh").click();await until(()=>body().includes("Synthetic network failure"));
  assert.doesNotMatch(body(),/Old transaction|No wallet activity/);
})});
test("wallet: complete history navigable by explicit Worker pagination",()=>run("wallet",async(path,init)=>{
  assert.equal(init?.cache,"no-store");const address=new URL(path,"http://local-finance.invalid");const offset=Number(address.searchParams.get("offset")??0);const limit=Number(address.searchParams.get("limit"));
  const all=Array.from({length:101},(_,i)=>wallet("Transaction "+String(i+1)));
  return page(all.slice(offset,offset+limit),offset,all.length);
},async({body,button,until})=>{
  await until(()=>body().includes("Showing 1–100 of 101"));assert.match(body(),/Transaction 100/);assert.doesNotMatch(body(),/Transaction 101/);button("Next").click();
  await until(()=>body().includes("Showing 101–101 of 101"));assert.match(body(),/Transaction 101/);assert.equal(button("Next").disabled,true);button("Previous").click();await until(()=>body().includes("Showing 1–100 of 101"));
}));
test("billing: scope and exact requested client verified before rendering",()=>{let foreign=true;return run("billing",async()=>page([billing("Foreign invoice",foreign?"client-b":"client-a")]),async({body,button,until})=>{
  await until(()=>body().includes("Foreign invoice")||body().includes("unavailable"));
  assert.doesNotMatch(body(),/Foreign invoice|No assigned billing records/);assert.match(body(),/could not be verified|unavailable/i);
  foreign=false;button("Retry").click();await until(()=>body().includes("Foreign invoice"));
})});
test("billing: request from old scope cannot render after assignment change",()=>{let resolveOld;let count=0;return run("billing",()=>{++count;if(count===1)return new Promise(resolve=>{resolveOld=resolve});return Promise.resolve(page([billing("Current invoice","client-b")]));},async({body,button,until})=>{
  await until(()=>typeof resolveOld==="function");button("Change scope").click();await until(()=>count===2&&body().includes("Current invoice"));resolveOld(page([billing("Old assigned invoice")]));
  await new Promise(r=>setTimeout(r,80));assert.doesNotMatch(body(),/Old assigned invoice/);assert.match(body(),/Current invoice/);button("Revoke finance").click();await until(()=>!body().includes("Current invoice"));
})});
