/**
 * Pure Trackon v2.02 booking and 3x3 label contract adapter. No network calls.
 * Source: supplied UploadBookingDataWithoutDocketAPI and BookingDataAPILable3x3.
 * Do not connect to mutation routes until HTTPS/account, pricing, idempotency,
 * return/booking semantics and artifact privacy are verified.
 */
import type { TrackonCredentials } from "./trackon-tracking";
type Result<T> = { ok: true; value: T } | { ok: false; code: string; field?: string };
type Recipient = { name:string; line:string; line2:string; city:string; pincode:string; phone:string; email:string };
type Pickup = { code:string } | { name:string; line:string; city:string; state:string; pincode:string; phone:string };
export type TrackonBookingInput = {
  reference: string; serial: number; customerCode: string; receiver: Recipient; pickup: Pickup;
  documentType:"D"|"N"; transportService:string; actualWeightKg:number; invoiceValue:number;
  pieces:number; serviceType:string; description?:string; remark?:string;
};
const services: Readonly<Record<string,string>>={Parcel:"50",Standard:"10",Prime:"20",Roadx:"80",Tecex:"60",Vtexp:"62",Smexp:"40"};
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const text=(v:unknown,max:number,required=true):v is string=>typeof v==="string"&&v===v.trim()&&v.length<=max&&(!required||v.length>0)&&!/[\x00-\x1f\x7f]/.test(v);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=min&&v<=max;
const decimal=(v:unknown,min:number):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=999999999.999&&Math.abs(v-Number(v.toFixed(3)))<1e-11;
const phone=(v:unknown):v is string=>typeof v==="string"&&/^\d{10}$/.test(v);
const pin=(v:unknown):v is string=>typeof v==="string"&&/^\d{6}$/.test(v);
const bad=(field:string)=>({ok:false as const,code:"TRACKON_INVALID_BOOKING_INPUT",field});
const credentialFields=(c:TrackonCredentials):Record<string,string>|null=>{
  if(!c||![c.appKey,c.userId,c.password].every(v=>text(v,512)))return null;
  return {Appkey:c.appKey,userId:c.userId,password:c.password};
};
// Approved transport service is separate from the virtual AWB series. Never
// infer either from an arbitrary provider account label or substitute a default.
export function buildTrackonBookingBody(
  input:TrackonBookingInput,
  credentials:TrackonCredentials,
  approvedTransportServices:readonly string[],
  approvedBookingServices:readonly string[],
):Result<Record<string,string>>{
  const auth=credentialFields(credentials);if(!auth)return bad("credentials");
  if(!input||!record(input.receiver)||!record(input.pickup))return bad("addresses");
  const r=input.receiver,p=input.pickup;
  if(!text(input.reference,20))return bad("reference");
  if(!integer(input.serial,1,999999))return bad("serial");
  if(!text(input.customerCode,20))return bad("customerCode");
  if(!text(r.name,30))return bad("receiver.name");
  if(!text(r.line,200)||!text(r.line2,200,false))return bad("receiver.address");
  if(!text(r.city,200)||!pin(r.pincode))return bad("receiver.location");
  if(!phone(r.phone)||!text(r.email,30,false)||(r.email!==""&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)))return bad("receiver.contact");
  if(input.documentType!=="D"&&input.documentType!=="N")return bad("documentType");
  if(!text(input.transportService,20)||!approvedTransportServices.includes(input.transportService))return bad("transportService");
  if(!text(input.serviceType,10)||!Object.hasOwn(services,input.serviceType)||!approvedBookingServices.includes(input.serviceType))return bad("serviceType");
  if(!decimal(input.actualWeightKg,0.001))return bad("actualWeightKg");
  if(!decimal(input.invoiceValue,0))return bad("invoiceValue");
  if(!integer(input.pieces,1,999999))return bad("pieces");
  if(!text(input.description??"",100,false)||!text(input.remark??"",250,false))return bad("description");
  // The supplied tables conflict on which non-mandatory fields must be present.
  // Keep blank optional strings explicit and never fabricate data from a default.
  let pickupFields:Record<string,string>;
  if("code" in p){
    if(!text(p.code,10)||Object.keys(p).some(k=>k!=="code"))return bad("pickup.code");
    pickupFields={PickupCustCode:p.code,PickupCustName:"",PickupAddr:"",PickupCity:"",PickupState:"",PickupPincode:"",PickupPhone:""};
  }else{
    if(!text(p.name,100)||!text(p.line,250)||!text(p.city,100)||!text(p.state,50)||!pin(p.pincode)||!phone(p.phone))return bad("pickup.address");
    pickupFields={PickupCustCode:"",PickupCustName:p.name,PickupAddr:p.line,PickupCity:p.city,PickupState:p.state,PickupPincode:p.pincode,PickupPhone:p.phone};
  }
  return {ok:true,value:{...auth,SerialNo:String(input.serial),RefNo:input.reference,ActionType:"Book",
    CustomerCode:input.customerCode,ClientName:r.name,AddressLine1:r.line,AddressLine2:r.line2,
    City:r.city,PinCode:r.pincode,MobileNo:r.phone,Email:r.email,DocType:input.documentType,
    TypeOfService:input.transportService,Weight:String(input.actualWeightKg),InvoiceValue:String(input.invoiceValue),
    NoOfPieces:String(input.pieces),ItemName:input.description??"",Remark:input.remark??"",...pickupFields,ServiceType:input.serviceType}};
}
export function normalizeTrackonBookingResponse(status:number,body:unknown,serviceType:string):Result<{awb:string}>{
  if(status!==200)return {ok:false,code:status===401||status===403?"TRACKON_AUTH_FAILED":status===429?"TRACKON_THROTTLED":"TRACKON_BOOKING_OUTCOME_UNKNOWN"};
  if(!Object.hasOwn(services,serviceType)||typeof body!=="string"||body.length>128)return {ok:false,code:"TRACKON_BOOKING_OUTCOME_UNKNOWN"};
  const match=body.match(/^Docket No\.\s*:\s*(\d{12})$/i);
  if(!match||!match[1].startsWith(services[serviceType]))return {ok:false,code:"TRACKON_BOOKING_OUTCOME_UNKNOWN"};
  // No echo of reference in documentation: caller may not assume idempotency or
  // auto-retry an unclear POST; only a carrier reconciliation can settle it.
  return {ok:true,value:{awb:match[1]}};
}
export function buildTrackonLabelParams(awb:string,credentials:TrackonCredentials):Result<Record<string,string>>{
  const auth=credentialFields(credentials);
  if(!auth||typeof awb!=="string"||!/^\d{12}$/.test(awb)||!Object.values(services).some(prefix=>awb.startsWith(prefix)))return {ok:false,code:"TRACKON_INVALID_LABEL_REQUEST"};
  return {ok:true,value:{AWBNo:awb,...auth}};
}
export function normalizeTrackonLabelResponse(status:number,body:unknown,storedAwb:string,approvedOrigin:string,approvedPathPrefix:string):Result<{awb:string;privateArtifactUrl:string}>{
  if(status!==200)return {ok:false,code:status===401||status===403?"TRACKON_AUTH_FAILED":status===429?"TRACKON_THROTTLED":"TRACKON_LABEL_UNAVAILABLE"};
  if(!/^\d{12}$/.test(storedAwb)||!record(body)||body.AwbNo!==storedAwb||!record(body.ResponseStatus))return {ok:false,code:"TRACKON_LABEL_INVALID_RESPONSE"};
  const rs=body.ResponseStatus;
  if(rs.ErrorCode!==null||rs.Message!=="Success"||rs.StackTrace!==null||rs.Errors!==null)return {ok:false,code:"TRACKON_LABEL_UNAVAILABLE"};
  if(typeof body.FileUrl!=="string"||body.FileUrl.length>2048)return {ok:false,code:"TRACKON_LABEL_INVALID_RESPONSE"};
  try{
    const url=new URL(body.FileUrl),origin=new URL(approvedOrigin);
    // No redirect, query tokens, inline authentication or arbitrary destinations.
    // Exact provider-approved path must be confirmed; do not expose a carrier URL
    // to the browser or fetch until separately verified private artifact proxy.
    if(origin.protocol!=="https:"||origin.origin!==approvedOrigin||origin.username||origin.password||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(origin.hostname)||
      /(?:^|\.)(?:localhost|local|internal|test|onion)$/i.test(origin.hostname)||
      !/^\/(?:[A-Za-z0-9_-]+\/)+$/.test(approvedPathPrefix)||
      url.origin!==approvedOrigin||url.username||url.password||url.search||url.hash||
      !url.pathname.startsWith(approvedPathPrefix)||!/^\/[A-Za-z0-9_./-]+\.pdf$/i.test(url.pathname))throw Error();
    return {ok:true,value:{awb:storedAwb,privateArtifactUrl:url.href}};
  }catch{return {ok:false,code:"TRACKON_LABEL_UNVERIFIED_ARTIFACT"};}
}
