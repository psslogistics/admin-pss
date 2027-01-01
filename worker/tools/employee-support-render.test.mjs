import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const source=new URL("../../components/dashboard/workspace-page.tsx",import.meta.url);
const bundle=await build({
 stdin:{contents:await readFile(source,"utf8")+"\nexport { TicketDetail };",resolveDir:fileURLToPath(new URL(".",source)),loader:"tsx"},
 write:false,bundle:true,platform:"node",format:"cjs",jsx:"automatic",packages:"external",
 plugins:[{name:"employee-fixture", setup(builder){
  builder.onResolve({filter:/^employee-fixture$/},args=>({path:args.path,external:true}));
  builder.onResolve({filter:/^@\//},args=>({path:args.path,namespace:"fixture"}));
  builder.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"module.exports = require('employee-fixture')",loader:"js"}));
 }}]
});
const require=createRequire(import.meta.url);
const module={exports:{}};
let grants=new Set();
const ticket={id:"ticket-123",clientId:"a",shipmentId:"shipment-456",status:"Open",priority:"High",title:"Delivery proof",description:"Need POD",messages:[]};
const fixture={
 useEmployee:()=>({can:key=>grants.has(key),employeeId:"agent",getVisibleTickets:()=>[ticket],ticketCoverage:{status:"complete",loaded:1,total:1},clients:[{id:"a",name:"Customer"}]}),
 formatSla:()=>({state:"Normal",label:"7h left"}),createTicketSubmission:()=>({})
};
new Function("require","module","exports",bundle.outputFiles[0].text)(name=>name==="employee-fixture"?fixture:name==="next/dynamic"?()=>null:require(name),module,module.exports);
const render=(component,props)=>renderToStaticMarkup(React.createElement(component,props));
test("Employee Support page and ticket detail expose the linked shipment and only permitted actions",()=>{
 grants=new Set(["admin.support.view"]);
 const page=()=>render(module.exports.default,{kind:"support"});
 assert.match(page(),/Delivery proof/);
 assert.doesNotMatch(page(),/New ticket/);
 const detail=(changes={},actions={})=>render(module.exports.TicketDetail,{ticket:{...ticket,...changes},...actions});
 assert.match(detail(),/shipment-456/);
 assert.doesNotMatch(detail(),/Assign to me|Close ticket<|Ticket reply/);
 grants.add("admin.tickets.create");grants.add("admin.tickets.reassign");
 assert.match(page(),/New ticket/);
 assert.match(detail(),/Assign to me/);
 assert.doesNotMatch(detail({assignedTo:"other"}),/Assign to me/);
 assert.match(detail({status:"Resolved"},{canClose:true}),/Close ticket</);
 assert.doesNotMatch(detail({status:"Closed"}),/Assign to me/);
});
