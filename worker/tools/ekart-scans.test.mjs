import test from "node:test";
import assert from "node:assert/strict";
import {fetchEkartScans} from "../src/ekart-scans.ts";
const awb="PSSP0000000001";
const account={merchant:"PSS",authorization:"Basic c3ludGhldGlj",base:"https://staging.ekartlogistics.com"};
const scan=(status="delivered",time="2018-08-28T18:03:33.000+05:30")=>({status,event_date_iso8601:time,event_date:"2018-08-28T18:03:33+0530",location:"synthetic-credential-echo"});
const envelope=(history=[scan()])=>({[awb]:{shipment_id:awb,external_tracking_id:awb,history}});
const auth=()=>Response.json({Authorization:"Bearer synthetic.token"});
function fixture(data=envelope(),token=auth()){
 const calls=[];return {calls,send:async(url,init)=>{calls.push({url,init});return calls.length===1?token:Response.json(data);}};
}
test("exact documented request, sorted scans, no raw credential echo",async()=>{
 const f=fixture(envelope([scan("delivered"),{...scan("shipment_created"),event_date_iso8601:"2018-08-27T17:00:00+05:30",event_date:"2018-08-27T17:00:00+0530"}]));
 const result=await fetchEkartScans(account,awb,2000,f.send);
 assert.equal(result.ok,true);assert.deepEqual(result.events.map(e=>e.status),["booked","delivered"]);
 assert.equal(result.events[1].eventTime,"2018-08-28T12:33:33.000Z");assert.equal(result.events[1].location,"");
 assert.equal(f.calls[0].url,account.base+"/auth/token");
 assert.equal(f.calls[1].url,account.base+"/v2/shipments/track");
 assert.equal(f.calls[0].init.headers.Authorization,account.authorization);
 assert.equal(f.calls[1].init.headers.Authorization,"Bearer synthetic.token");
 for(const c of f.calls){assert.equal(c.init.method,"POST");assert.equal(c.init.redirect,"error");assert.equal(c.init.headers.HTTP_X_MERCHANT_CODE,"PSS");}
 assert.deepEqual(JSON.parse(f.calls[1].init.body),{tracking_ids:[awb]});assert.ok(!JSON.stringify(result).includes("synthetic"));
});
test("all documented statuses and nested schema, with only delivered mapped to delivered",async()=>{
 const statuses=["shipment_created","pickup_scheduled","out_for_pickup","pickup_complete","pickup_reattempt","pickup_cancelled","shipment_expected","in_transit","out_for_delivery","undelivered","delivered","lost","untraceable","damaged","rto_created","rto_received","rto_in_transit","rto_dispatched_to_seller","rto_completed","rto_cancelled"];
 const f=fixture({track_details_map:envelope(statuses.map(x=>scan(x)))});
 const r=await fetchEkartScans({...account,base:"https://api.ekartlogistics.com"},awb,2000,f.send);
 assert.equal(r.ok,true);assert.equal(r.events.length,statuses.length);assert.equal(r.events.filter(e=>e.status==="delivered").length,1);
 assert.equal(r.events.find(e=>e.description==="Ekart: rto cancelled").status,"exception");
});
test("invalid account, reverse and malformed identifiers never use the transport",async()=>{
 for(const [a,id] of [[{...account,base:"http://staging.ekartlogistics.com"},awb],[{...account,base:account.base+"/auth/token"},awb],[{...account,merchant:"OTHER"},awb],[{...account,authorization:"Bearer arbitrary"},awb],[account,"PSSR0000000001"],[account,"PSSPwrong"]]){
  const f=fixture();assert.equal((await fetchEkartScans(a,id,2000,f.send)).ok,false);assert.equal(f.calls.length,0);
 }
});
test("foreign identifiers, conflicting shapes and unknown statuses never create scans",async()=>{
 const invalid=[{OTHER:{shipment_id:awb,external_tracking_id:awb,history:[scan()]}},{[awb]:{...envelope()[awb],external_tracking_id:"OTHER"}},{...envelope(),OTHER:{}},{...envelope(),track_details_map:envelope()},envelope([scan("not_delivered")]),envelope([scan("delivered","2018-02-30T18:03:33+05:30")]),envelope([scan("delivered","2018-08-28T18:00:33+05:30")])];
 for(const data of invalid){const f=fixture(data);assert.equal((await fetchEkartScans(account,awb,2000,f.send)).ok,false);}
});
test("auth failures do not call tracking, and output stays sanitized",async()=>{
 for(const token of [Response.json({error:"private"}, {status:401}),Response.json({Authorization:"Basic inappropriate"}),new Response("<html>private</html>",{headers:{"content-type":"text/html"}})]){
  const f=fixture(undefined,token);const r=await fetchEkartScans(account,awb,2000,f.send);
  assert.equal(r.ok,false);assert.equal(f.calls.length,1);assert.ok(!JSON.stringify(r).includes("private"));
 }
});
test("empty history is valid and cannot manufacture data",async()=>{
 const f=fixture(envelope([]));assert.deepEqual(await fetchEkartScans(account,awb,2000,f.send),{ok:true,httpStatus:200,events:[]});
});
test("deadline applies to both calls and excessive bodies fail",async()=>{
 let calls=0;
 const slow=()=>{calls++;return new Promise(resolve=>setTimeout(()=>resolve(auth()),50));};
 const r=await fetchEkartScans(account,awb,5,slow);assert.equal(r.code,"EKART_TIMEOUT");await new Promise(r=>setTimeout(r,60));assert.equal(calls,1);
 const f=fixture(undefined,Response.json({Authorization:"Bearer "+ "a".repeat(600000)}));
 assert.equal((await fetchEkartScans(account,awb,2000,f.send)).code,"EKART_RESPONSE_TOO_LARGE");
});
