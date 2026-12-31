import test from "node:test";
import assert from "node:assert/strict";
import {buildTrackonBookingBody,normalizeTrackonBookingResponse,buildTrackonLabelParams,normalizeTrackonLabelResponse} from "../src/trackon-booking-label.ts";
const credentials={appKey:"dummy-key",userId:"dummy-user",password:"dummy-password"};
const address={name:"Synthetic",line:"Fixture road",line2:"",city:"Delhi",pincode:"110001",phone:"0000000000",email:""};
const input={reference:"QA-001",serial:1,customerCode:"QA-CODE",receiver:address,pickup:{...address,state:"Delhi"},documentType:"N",transportService:"SF",actualWeightKg:20.123,invoiceValue:555,pieces:2,serviceType:"Parcel",description:"Synthetic shipment"};
const build=(overrides={},auth=credentials)=>buildTrackonBookingBody({...input,...overrides},auth,["SF"],["Parcel"]);
test("converts isolated PSS booking fields to Trackon v2.02 exact contract",()=>{
 const out=build();assert.equal(out.ok,true);
 assert.deepEqual(out.value,{Appkey:"dummy-key",userId:"dummy-user",password:"dummy-password",SerialNo:"1",RefNo:"QA-001",ActionType:"Book",CustomerCode:"QA-CODE",ClientName:"Synthetic",AddressLine1:"Fixture road",AddressLine2:"",City:"Delhi",PinCode:"110001",MobileNo:"0000000000",Email:"",DocType:"N",TypeOfService:"SF",Weight:"20.123",InvoiceValue:"555",NoOfPieces:"2",ItemName:"Synthetic shipment",Remark:"",PickupCustCode:"",PickupCustName:"Synthetic",PickupAddr:"Fixture road",PickupCity:"Delhi",PickupState:"Delhi",PickupPincode:"110001",PickupPhone:"0000000000",ServiceType:"Parcel"});
 assert.equal(build({pickup:{code:"QA-WH"}}).value.PickupCustCode,"QA-WH");
});
test("rejects invalid, unapproved, contradictory or silent-default requests",()=>{
 const cases=[
  [{reference:"X".repeat(21)},"reference"],[{serial:0},"serial"],[{customerCode:""},"customerCode"],
  [{receiver:{...address,phone:"123"}},"receiver.contact"],
  [{receiver:{...address,pincode:"12"}},"receiver.location"],[{receiver:{...address,line:""}},"receiver.address"],
  [{receiver:{...address,name:"X".repeat(31)}},"receiver.name"],[{documentType:"X"},"documentType"],
  [{transportService:"AIR"},"transportService"],[{serviceType:"Prime"},"serviceType"],
  [{actualWeightKg:0},"actualWeightKg"],[{actualWeightKg:1.0001},"actualWeightKg"],[{invoiceValue:-1},"invoiceValue"],
  [{pieces:0},"pieces"],[{pickup:{code:"QA-WH",name:"Other"}},"pickup.code"],
  [{pickup:{...address,state:"",pincode:""}},"pickup.address"],[{description:"\nraw"},"description"],
 ];
 for(const [o,field] of cases)assert.deepEqual(build(o),{ok:false,code:"TRACKON_INVALID_BOOKING_INPUT",field});
 assert.equal(build({}, {...credentials,password:""}).field,"credentials");
});
test("accepts documented docket only with selected service series and no ambiguous success",()=>{
 assert.deepEqual(normalizeTrackonBookingResponse(200,"Docket No.: 501234567890","Parcel"),{ok:true,value:{awb:"501234567890"}});
 for (const body of ["Success","Docket No.: 101234567890","Docket No.: 50123456789","Docket No.: 501234567890\nerror",{awb:"501234567890"}])assert.equal(normalizeTrackonBookingResponse(200,body,"Parcel").code,"TRACKON_BOOKING_OUTCOME_UNKNOWN");
 assert.equal(normalizeTrackonBookingResponse(500,"Docket No.: 501234567890","Parcel").code,"TRACKON_BOOKING_OUTCOME_UNKNOWN");
 assert.equal(normalizeTrackonBookingResponse(401,"dummy-key","Parcel").code,"TRACKON_AUTH_FAILED");
});
const awb="501234567890",origin="https://carrier-fixture.example",prefix="/labels/";
const label={AwbNo:awb,FileUrl:origin+prefix+"fixture.pdf",ResponseStatus:{ErrorCode:null,Message:"Success",StackTrace:null,Errors:null}};
test("documented label metadata returns only validated private artifact locator",()=>{
 assert.deepEqual(buildTrackonLabelParams(awb,credentials),{ok:true,value:{AWBNo:awb,Appkey:"dummy-key",userId:"dummy-user",password:"dummy-password"}});
 assert.equal(buildTrackonLabelParams("not-awb",credentials).ok,false);
 assert.deepEqual(normalizeTrackonLabelResponse(200,label,awb,origin,prefix),{ok:true,value:{awb,privateArtifactUrl:label.FileUrl}});
});
test("rejects forged, insecure, ambiguous or off-origin labels",()=>{
 for(const fileUrl of ["http://carrier-fixture.example/labels/fixture.pdf","https://foreign.example/labels/fixture.pdf","https://carrier-fixture.example/labels/../other.pdf",origin+prefix+"fixture.pdf?token=dummy-key",origin+prefix+"fixture.html",origin+prefix+"%2e%2e/test.pdf",origin+prefix+"fixture.pdf#fragment","https://dummy-user@carrier-fixture.example/labels/fixture.pdf"]){
  assert.deepEqual(normalizeTrackonLabelResponse(200,{...label,FileUrl:fileUrl},awb,origin,prefix),{ok:false,code:"TRACKON_LABEL_UNVERIFIED_ARTIFACT"});
 }
 assert.equal(normalizeTrackonLabelResponse(200,{...label,AwbNo:"501234567891"},awb,origin,prefix).code,"TRACKON_LABEL_INVALID_RESPONSE");
 assert.equal(normalizeTrackonLabelResponse(200,{...label,ResponseStatus:{...label.ResponseStatus,Errors:["secret"]}},awb,origin,prefix).code,"TRACKON_LABEL_UNAVAILABLE");
 assert.equal(normalizeTrackonLabelResponse(200,label,awb,origin,"/").ok,false);
});
