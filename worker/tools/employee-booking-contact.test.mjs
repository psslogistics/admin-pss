import assert from "node:assert/strict";
import test from "node:test";
import { availablePickupWarehouses, validateEmployeeBooking, buildEmployeeBookingPayload, buildEmployeeQuotePayload } from "../../lib/employee-booking-payload.ts";
const file=new File(["%PDF-fixture"],"invoice.pdf",{type:"application/pdf"});
const address={address:"Main road",city:"Delhi",state:"Delhi",pincode:"110001",phone:"9876543210"};
const input={clientName:"Synthetic",providerAccountId:"courier",invoiceReference:"TEST",consignor:"Sender",consignorAddress:address,consignee:"Receiver",consigneeAddress:address,origin:"Delhi",destination:"Delhi",description:"Dummy goods",weight:"20",pieces:"1",value:"1000",invoices:[file],dimensionMode:"same",dimensions:[{length:"10",width:"10",height:"10"}],riskType:"owner",paymentMode:"prepaid",appointmentDelivery:false,csdArmyMall:false,ewayNumber:"",ewayDocument:null};
const review={quote:{quote_id:"q",client_id:"client",provider_account_id:"courier",total:350,chargeableWeightKg:20},attemptId:"fixture"};
test("employee booking refuses letters and unexpected long or international contacts instead of silently taking the last ten digits",()=>{
 for(const phone of ["call9876543210","1239876543210","+1 9876543210","9876543210 ext 11","9.876543210"]){
   const changed={...input,consignorAddress:{...address,phone}};
   assert.match(validateEmployeeBooking(changed),/addresses|phone/i);
   assert.throws(()=>buildEmployeeQuotePayload("client",changed));
 }
});
test("valid local or +91 phone formats are normalized in payload before carrier call",async()=>{
 for(const phone of ["9876543210","+91 98765 43210","91-98765-43210","(98765) 43210"]){
   const changed={...input,consigneeAddress:{...address,phone}};
   assert.equal(validateEmployeeBooking(changed),null);
   const payload=await buildEmployeeBookingPayload("client",{...changed,...review});
   assert.equal(payload.destination_address.phone,"9876543210");
   assert.equal(payload.origin_address.phone,"9876543210");
   assert.ok(!("skip_wallet" in payload)&&!("billing_settlement_mode" in payload));
 }
});

test("pickup warehouse choices must match client, selected carrier account, PIN, and verified provider identity",()=>{
 const ready={id:"warehouse",client_id:"client",name:"Pickup",address:"Main road",city:"Delhi",state:"Delhi",pincode:"110001",contact:"9876543210",contact_name:"Sender",provider:"delhivery",provider_account_id:"courier",provider_status:"active",provider_reference:"reference",provider_name:"pickup"};
 const bad=[{client_id:"outside"},{pincode:"201301"},{provider_account_id:"different"},{provider_status:"pending"},{provider_reference:""},{provider_name:""},{contact_name:""},{provider:"trackon"}];
 assert.deepEqual(availablePickupWarehouses([ready,...bad.map((fields,i)=>({...ready,id:"bad"+i,...fields}))],"client","courier","110001"),[ready]);
 assert.equal(availablePickupWarehouses([ready],"client","courier","201301").length,0);
 assert.equal(availablePickupWarehouses([ready],"outside","courier","110001").length,0);
});
test("regular typed pickup leaves warehouse absent; explicit location is identical in quote and credit booking",async()=>{
 assert.equal("warehouse_id" in buildEmployeeQuotePayload("client",input),false);
 assert.equal("warehouse_id" in await buildEmployeeBookingPayload("client",{...input,...review}),false);
 const saved={...input,warehouseId:"warehouse"};
 assert.equal(buildEmployeeQuotePayload("client",saved).warehouse_id,"warehouse");
 assert.equal((await buildEmployeeBookingPayload("client",{...saved,...review})).warehouse_id,"warehouse");
});
