import type { TrackonEvent, TrackonStatus } from "./trackon-tracking";

type EkartAccount = { merchant: string; authorization: string; base: string };
type EkartResult = { ok: true; httpStatus: 200; events: TrackonEvent[] } | { ok: false; httpStatus: number; code: string };
const allowedBases = new Set(["https://staging.ekartlogistics.com", "https://api.ekartlogistics.com"]);
const maxBody = 512 * 1024;
const reference = /^PSS[PC]\d{10}$/;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const statuses: Record<string, TrackonStatus> = {
  shipment_created:"booked", pickup_scheduled:"booked", out_for_pickup:"booked",
  pickup_complete:"picked_up", pickup_reattempt:"exception", pickup_cancelled:"exception",
  shipment_expected:"booked", in_transit:"in_transit", out_for_delivery:"out_for_delivery",
  undelivered:"exception", delivered:"delivered", lost:"exception", untraceable:"exception", damaged:"exception",
  rto_created:"rto", rto_received:"rto", rto_in_transit:"rto", rto_dispatched_to_seller:"rto",
  rto_completed:"rto", rto_cancelled:"exception",
};
const failed = (httpStatus: number, code: string): EkartResult => ({ok:false,httpStatus,code});
function parseTimestamp(value: unknown): string | null {
  if(typeof value!=="string")return null;
  const normalized=value.replace(/([+-]\d{2})(\d{2})$/,"$1:$2");
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(normalized))return null;
  const [year,month,day]=normalized.slice(0,10).split("-").map(Number);
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
  const [h,m,s]=normalized.slice(11,19).split(":").map(Number);
  if(h>23||m>59||s>59)return null;
  const time=Date.parse(normalized);
  if(!Number.isFinite(time)||time<946684800000||time>Date.now()+300000)return null;
  return new Date(time).toISOString();
}
async function readJson(response: Response): Promise<unknown> {
  if(response.redirected || !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type")??"")) {
    await response.body?.cancel().catch(()=>undefined);
    throw Error("invalid");
  }
  if(Number(response.headers.get("content-length")??"0")>maxBody){await response.body?.cancel().catch(()=>undefined);throw Error("large");}
  const reader=response.body?.getReader();
  if(!reader)throw Error("invalid");
  let size=0, text="";
  const decoder=new TextDecoder("utf-8",{fatal:true});
  try{
    while(true){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>maxBody){await reader.cancel().catch(()=>undefined);throw Error("large");}text+=decoder.decode(chunk.value,{stream:true});}
    return JSON.parse(text+decoder.decode());
  }finally{reader.releaseLock();}
}
/** Read a single allocated forward shipment. Account credentials never enter URLs, events or errors. */
export async function fetchEkartScans(account:EkartAccount,awb:string,timeoutMs:number,send=fetch):Promise<EkartResult>{
  if(account.merchant!=="PSS"||!allowedBases.has(account.base)||!/^Basic [A-Za-z0-9+/]{1,4096}={0,2}$/.test(account.authorization)||!reference.test(awb))return failed(0,"EKART_INVALID_CONFIG");
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)return failed(0,"EKART_INVALID_CONFIG");
  const controller=new AbortController();
  let timer: ReturnType<typeof setTimeout>|undefined;
  let status=0;
  const call=async(path:string,authorization:string,body?:string)=>{
    if(controller.signal.aborted)throw Error("timeout");
    const response=await send(account.base+path,{method:"POST",headers:{"HTTP_X_MERCHANT_CODE":account.merchant,Authorization:authorization,Accept:"application/json",...(body!==undefined?{"Content-Type":"application/json"}:{})},cache:"no-store",redirect:"error",signal:controller.signal,...(body!==undefined?{body}:{})});
    status=response.status;
    if(status!==200){await response.body?.cancel().catch(()=>undefined);return null;}
    return readJson(response);
  };
  const httpError=()=>failed(status,status===401||status===403?"EKART_AUTH_FAILED":status===429?"EKART_THROTTLED":"EKART_HTTP_ERROR");
  const work=async():Promise<EkartResult>=>{
    const token=await call("/auth/token",account.authorization);
    if(status!==200)return httpError();
    if(!record(token)||typeof token.Authorization!=="string"||!/^Bearer [A-Za-z0-9._~+\/-]{1,8192}={0,2}$/.test(token.Authorization))return failed(status,"EKART_INVALID_RESPONSE");
    const data=await call("/v2/shipments/track",token.Authorization,JSON.stringify({tracking_ids:[awb]}));
    if(status!==200)return httpError();
    if(!record(data))return failed(status,"EKART_INVALID_RESPONSE");
    if(Object.hasOwn(data,"track_details_map")&&Object.hasOwn(data,awb))return failed(status,"EKART_INVALID_RESPONSE");
    const map=Object.hasOwn(data,"track_details_map")?data.track_details_map:data;
    if(!record(map)||!Object.hasOwn(map,awb))return failed(status,"EKART_REFERENCE_MISMATCH");
    if(Object.keys(map).some(key=>key!==awb))return failed(status,"EKART_REFERENCE_MISMATCH");
    const entry=map[awb];
    if(!record(entry)||entry.shipment_id!==awb||entry.external_tracking_id!==awb)return failed(status,"EKART_REFERENCE_MISMATCH");
    if(!Array.isArray(entry.history)||entry.history.length>2048)return failed(status,"EKART_INVALID_RESPONSE");
    const events:TrackonEvent[]=[];
    for(const scan of entry.history){
      if(!record(scan)||typeof scan.status!=="string"||!Object.hasOwn(statuses,scan.status))return failed(status,"EKART_INVALID_RESPONSE");
      const iso=scan.event_date_iso8601===undefined?null:parseTimestamp(scan.event_date_iso8601);
      const legacy=scan.event_date===undefined?null:parseTimestamp(scan.event_date);
      if((scan.event_date_iso8601!==undefined&&!iso)||(scan.event_date!==undefined&&!legacy)||(!iso&&!legacy))return failed(status,"EKART_INVALID_RESPONSE");
      if(iso&&legacy&&Math.floor(Date.parse(iso)/1000)!==Math.floor(Date.parse(legacy)/1000))return failed(status,"EKART_INVALID_RESPONSE");
      events.push({eventTime:(iso??legacy)!,status:statuses[scan.status],location:"",description:"Ekart: "+scan.status.replaceAll("_"," ")});
    }
    events.sort((a,b)=>a.eventTime.localeCompare(b.eventTime));
    return {ok:true,httpStatus:200,events:events.filter((event,i)=>!i||event.eventTime!==events[i-1].eventTime||event.status!==events[i-1].status||event.description!==events[i-1].description)};
  };
  try{return await Promise.race([work(),new Promise<EkartResult>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(failed(status,"EKART_TIMEOUT"));},Math.max(1,Math.min(timeoutMs,10000)));})]);}
  catch(error){return failed(status,controller.signal.aborted?"EKART_TIMEOUT":error instanceof Error && error.message==="large"?"EKART_RESPONSE_TOO_LARGE":status===200?"EKART_INVALID_RESPONSE":"EKART_REQUEST_FAILED");}
  finally{if(timer)clearTimeout(timer);}
}
