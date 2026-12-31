import {test} from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root=new URL("../",import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL("src/trackon-transport.ts",root))],bundle:true,format:"esm",platform:"node",write:false});
const {bookTrackonOnce,retrieveTrackonLabel}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const context={accountId:"test-account",clientId:"test-client",credentials:{appKey:"qa-key",userId:"qa-user",password:"qa-pw"}};
const booking={accountId:context.accountId,customerCode:"QA",endpoint:"https://api.trackon.in/CrmApi/Crm/UploadPickupRequestWithoutDockNo",servicePairs:[{service:"Parcel",transport:"SF"},{service:"Standard",transport:"AIR"}]};
const input={customerCode:"QA",serial:1,reference:"QA-01",receiver:{name:"QA",line:"Test road",line2:"",city:"Delhi",pincode:"110001",phone:"0000000000",email:""},pickup:{code:"STORE"},documentType:"N",transportService:"SF",actualWeightKg:1.75,invoiceValue:440,pieces:2,serviceType:"Parcel"};
const awb="501234567890";
const docket="Docket No.: "+awb;
const label={accountId:context.accountId,artifactOrigin:"https://private.trackon.example",artifactPrefix:"/pdf/",endpoint:"https://api.trackon.in/CRM/CrmApi/Crm/GeneratePickupLabel3x3",method:"POST"};
const stored={accountId:context.accountId,clientId:context.clientId,awb};
const meta={AwbNo:awb,FileUrl:label.artifactOrigin+"/pdf/"+awb+".pdf",ResponseStatus:{ErrorCode:null,Message:"Success",StackTrace:null,Errors:null}};
const pdf=()=>new Response("%PDF-1.4\nsynthetic envelope only\n%%EOF\n",{headers:{"Content-Type":"application/pdf"}});
function fixture(t){
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());sql.exec(readFileSync(new URL("schema.sql",root),"utf8"));
 const db={prepare:q=>({bind:(...args)=>({first:async()=>sql.prepare(q).get(...args)??null})})};
 return {db,rows:()=>sql.prepare("SELECT * FROM integration_requests").all()};
}
test("one submission even under simultaneous repeats, no automatic pickup, actual weight, scoped ledger",async t=>{
 const f=fixture(t),requests=[];
 const send=async(url,init)=>{requests.push([url,init]);return Response.json(docket)};
 const replies=await Promise.all(Array.from({length:12},()=>bookTrackonOnce(f.db,context,booking,input,send)));
 assert.equal(replies.filter(r=>r.ok&&r.value.awb===awb).length,1);
 assert.equal(replies.filter(r=>r.code==="TRACKON_RECONCILIATION_REQUIRED").length,11);
 assert.equal(requests.length,1);
 const [url,init]=requests[0];assert.equal(url,booking.endpoint);assert.equal(init.redirect,"error");assert.equal(init.method,"POST");
 const body=JSON.parse(init.body);assert.equal(body.Weight,"1.75");assert.equal(body.NoOfPieces,"2");assert.equal(body.ActionType,"Book");
 assert.equal(f.rows().length,1);assert.equal(f.rows()[0].status,"succeeded");assert.equal(f.rows()[0].provider_request_id,awb);
 assert.doesNotMatch(JSON.stringify(f.rows()),/qa-pw|Test road|qa-key/);
});
test("lost reply, redirect, ambiguous format and wrong series leave a single pending claim",async t=>{
 for(const response of [()=>{throw Error("qa-pw")},()=>Response.redirect("https://foreign.invalid"),()=>new Response("Success"),()=>new Response(docket.replace("50","10")),()=>new Response("x".repeat(16385)),()=>new Response(docket,{status:503})]){
   const f=fixture(t);let n=0;
   for(let i=0;i<2;i++){
     const r=await bookTrackonOnce(f.db,context,booking,input,async()=>{n++;return response()});
     assert.deepEqual(r,{ok:false,code:"TRACKON_RECONCILIATION_REQUIRED"});
   }
   assert.equal(n,1);assert.equal(f.rows()[0].status,"pending");
 }
});
test("mismatched service pair, account, customer, target and input fail before claim",async t=>{
 const f=fixture(t);let n=0;
 for(const [contract,req] of [[booking,{...input,transportService:"AIR"}],[{...booking,accountId:"other"},input],[booking,{...input,customerCode:"other"}],[{...booking,endpoint:"http://trackon.in:5455/legacy"},input],[booking,{...input,pieces:0}]]){
   assert.equal((await bookTrackonOnce(f.db,context,contract,req,async()=>{n++})).ok,false);
 }
 assert.equal(n,0);assert.equal(f.rows().length,0);
});
test("3x3 label: explicitly selected methods, private bytes only, credentials never forwarded",async()=>{
 for(const method of ["POST","GET"]){
   const calls=[];
   const r=await retrieveTrackonLabel(context,{...label,method},stored,async(u,i)=>{calls.push([u,i]);return calls.length===1?Response.json(meta):pdf()});
   assert.equal(r.ok,true);assert.equal(r.value.awb,awb);assert.equal(r.value.bytes[0],37);
   assert.equal(calls.length,2);assert.equal(calls[0][1].method,method);
   const req=method==="GET"?Object.fromEntries(new URL(calls[0][0]).searchParams):JSON.parse(calls[0][1].body);
   assert.equal(req.AWBNo,awb);assert.equal(req.password,context.credentials.password);
   assert.equal(calls[1][0],meta.FileUrl);assert.equal(calls[1][1].redirect,"error");
   assert.doesNotMatch(JSON.stringify(calls[1]),/qa-pw|qa-key|qa-user/);assert.doesNotMatch(JSON.stringify(r),/https|qa-pw/);
 }
});
test("label rejects wrong owner, unconfirmed method, mismatched AWB, foreign URLs, HTML, oversize and truncated PDFs",async()=>{
 for(const [contract,shipment] of [[label,{...stored,clientId:"other"}],[label,{...stored,accountId:"other"}],[{...label,method:undefined},stored],[{...label,endpoint:"http://wrong.invalid"},stored]]){
   let n=0;assert.equal((await retrieveTrackonLabel(context,contract,shipment,async()=>{n++})).ok,false);assert.equal(n,0);
 }
 for(const data of [{...meta,AwbNo:"101234567891"},{...meta,FileUrl:"https://other.example/pdf/a.pdf"},{...meta,FileUrl:label.artifactOrigin+"/pdf/qa-pw.pdf"}]){
   let n=0;assert.equal((await retrieveTrackonLabel(context,label,stored,async()=>{n++;return Response.json(data)})).ok,false);assert.equal(n,1);
 }
 for(const file of [new Response("html",{headers:{"content-type":"text/html"}}),new Response("%PDF-1.4",{headers:{"content-type":"application/pdf"}}),new Response("%PDF-1.4\n%%EOF",{headers:{"content-type":"application/pdf","content-length":"999999999"}}),Response.redirect("https://other.invalid")]){
   assert.equal((await retrieveTrackonLabel(context,label,stored,async u=>u===label.endpoint?Response.json(meta):file)).ok,false);
 }
});
