// Server-side only. Not wired to dispatch, pricing, wallet or pickup routes.
// The service pair and customer code come from reviewed account configuration,
// never from an HTTP request. The caller must first reserve the financial side.
import type { TrackonCredentials } from "./trackon-tracking";
import {
  buildTrackonBookingBody, buildTrackonLabelParams,
  normalizeTrackonBookingResponse, normalizeTrackonLabelResponse,
  type TrackonBookingInput,
} from "./trackon-booking-label";

const bookingUrl="https://api.trackon.in/CrmApi/Crm/UploadPickupRequestWithoutDockNo";
const labelUrl="https://api.trackon.in/CRM/CrmApi/Crm/GeneratePickupLabel3x3";
type Transport=(url:string, init:RequestInit)=>Promise<Response>;
type Context={accountId:string; clientId:string; credentials:TrackonCredentials};
type BookingContract={
  accountId:string; customerCode:string; endpoint:string;
  servicePairs:ReadonlyArray<{service:string;transport:string}>;
};
type LabelContract={
  accountId:string; endpoint:string; method:"GET"|"POST";
  artifactOrigin:string; artifactPrefix:string;
};
const fail=(code:string)=>({ok:false as const,code});
const id=(s:string)=>typeof s==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(s);
const type=(r:Response)=>(r.headers.get("content-type")??"").split(";")[0].trim().toLowerCase();

async function bounded<T>(work:(signal:AbortSignal)=>Promise<T>,ms:number):Promise<T>{
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([work(controller.signal),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{controller.abort();reject(Error("timeout"));},ms);
    })]);
  }finally{if(timer)clearTimeout(timer);}
}
async function read(response:Response,types:string[],limit:number){
  if(response.status!==200||response.redirected||!types.includes(type(response))||
    Number(response.headers.get("content-length")??0)>limit||!response.body){
    void response.body?.cancel().catch(()=>{});
    throw Error("carrier response rejected");
  }
  const reader=response.body.getReader();
  const parts:Uint8Array[]=[];
  let length=0;
  try{
    for(;;){
      const chunk=await reader.read();
      if(chunk.done)break;
      length+=chunk.value.byteLength;
      if(length>limit){void reader.cancel().catch(()=>{});throw Error("size");}
      parts.push(chunk.value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(length);
  let offset=0;
  for(const part of parts){bytes.set(part,offset);offset+=part.length;}
  return bytes;
}
const decode=(bytes:Uint8Array)=>new TextDecoder("utf-8",{fatal:true}).decode(bytes);
const headers={"content-type":"application/json","cache-control":"no-store"};
const config={redirect:"error",cache:"no-store",credentials:"omit"} as const;

export async function bookTrackonOnce(db:D1Database,context:Context,contract:BookingContract,
  input:TrackonBookingInput,send:Transport){
  if(!id(context.accountId)||!id(context.clientId)||contract.accountId!==context.accountId||
    contract.endpoint!==bookingUrl||contract.customerCode!==input.customerCode||
    !contract.servicePairs.some(pair=>pair.service===input.serviceType&&pair.transport===input.transportService))
    return fail("TRACKON_BOOKING_NOT_VERIFIED");
  const body=buildTrackonBookingBody(input,context.credentials,[input.transportService],[input.serviceType]);
  if(!body.ok)return body;
  // A client or a service change must not create a second docket for an
  // already used account reference. A pending claim is never auto-released.
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([context.accountId,input.reference])));
  const key="trackon-book-"+Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const reconcile=fail("TRACKON_RECONCILIATION_REQUIRED");
  try{
    const claim=await db.prepare("INSERT INTO integration_requests(id,provider,client_id,operation,status,attempt_count) VALUES(?,'trackon',?,'shipment_creation','pending',1) ON CONFLICT(id) DO NOTHING RETURNING id")
      .bind(key,context.clientId).first<{id:string}>();
    if(claim?.id!==key)return reconcile;
    const result=await bounded(async(signal)=>{
      const response=await send(bookingUrl,{...config,method:"POST",signal,headers,body:JSON.stringify(body.value)});
      const data=decode(await read(response,["text/plain","application/json","text/json"],16384));
      return normalizeTrackonBookingResponse(200,type(response)==="text/plain"?data:JSON.parse(data),input.serviceType);
    },8000);
    if(!result.ok)return reconcile;
    const done=await db.prepare("UPDATE integration_requests SET status='succeeded',provider_request_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND client_id=? AND provider='trackon' AND operation='shipment_creation' AND status='pending' RETURNING id")
      .bind(result.value.awb,key,context.clientId).first<{id:string}>();
    return done?.id===key?result:reconcile;
  }catch{return reconcile;}
}

// An authenticated shipment lookup must supply the stored identity, never a
// caller-supplied FileUrl. Only bytes go back to private storage, never the URL.
export async function retrieveTrackonLabel(context:Context,contract:LabelContract,
  stored:{clientId:string;accountId:string;awb:string},send:Transport){
  if(!id(context.clientId)||!id(context.accountId)||context.clientId!==stored.clientId||
    context.accountId!==stored.accountId||contract.accountId!==context.accountId||
    contract.endpoint!==labelUrl||!["GET","POST"].includes(contract.method))
    return fail("TRACKON_LABEL_NOT_VERIFIED");
  const params=buildTrackonLabelParams(stored.awb,context.credentials);
  if(!params.ok)return params;
  try{
    return await bounded(async(signal)=>{
      const url=new URL(labelUrl);
      const init:RequestInit={...config,signal,headers,method:contract.method};
      if(contract.method==="GET")url.search=new URLSearchParams(params.value).toString();
      else init.body=JSON.stringify(params.value);
      const meta=await send(url.href,init);
      const data=JSON.parse(decode(await read(meta,["application/json","text/json"],65536)));
      const locator=normalizeTrackonLabelResponse(200,data,stored.awb,contract.artifactOrigin,contract.artifactPrefix);
      if(!locator.ok)return locator;
      const target=locator.value.privateArtifactUrl;
      if(!target.startsWith("https://")||Object.values(context.credentials).some(s=>target.includes(s)))
        return fail("TRACKON_LABEL_UNVERIFIED_ARTIFACT");
      const file=await send(target,{...config,method:"GET",signal,headers:{accept:"application/pdf","cache-control":"no-store"}});
      const bytes=await read(file,["application/pdf"],5*1024*1024);
      if(decode(bytes.slice(0,5))!=="%PDF-"||!new TextDecoder().decode(bytes.slice(-1024)).trimEnd().endsWith("%%EOF"))
        return fail("TRACKON_LABEL_INVALID_PDF");
      return {ok:true as const,value:{awb:stored.awb,bytes}};
    },8000);
  }catch{return fail("TRACKON_LABEL_UNAVAILABLE");}
}
