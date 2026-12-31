/**
 * Trackon D22808's legacy request contract uses AWBNo, AppKey, userID and
 * Password query parameters. The Dec 31 specification lists an HTTPS endpoint. Never
 * send these credentials until Trackon verifies an HTTPS URL and confirms
 * this authentication and response contract with an approved test AWB.
 *
 * Only an operator-managed verified endpoint is used; no redirects, guessed
 * endpoints, fallback credentials, or raw provider response are exposed.
 */
export type TrackonCredentials = { userId: string; password: string; appKey: string };
export type TrackonStatus = "booked" | "picked_up" | "in_transit" | "out_for_delivery" | "delivered" | "cancelled" | "exception" | "rto";
export type TrackonEvent = { status: TrackonStatus; location: string; description: string; eventTime: string };
export type TrackonFailure = "TRACKON_HTTP_ERROR" | "TRACKON_AUTH_FAILED" | "TRACKON_TIMEOUT" | "TRACKON_REQUEST_FAILED" | "TRACKON_INVALID_RESPONSE" | "TRACKON_REFERENCE_MISMATCH" | "TRACKON_RESPONSE_TOO_LARGE" | "TRACKON_THROTTLED";
type TrackonResult = { ok: true; httpStatus: number; events: TrackonEvent[] } | { ok: false; httpStatus: number; code: TrackonFailure };
export const TRACKON_CUSTOMER_URL="https://api.trackon.in/CrmApi/t1/AWBTrackingCustomer";
const maxBodyBytes = 512 * 1024;
const validReference = /^[A-Za-z0-9_-]{1,128}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keyOf = (key: string) => key.toLowerCase().replace(/[^a-z]/g, "");

export function parseTrackonAccountCredential(raw: unknown): TrackonCredentials | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8192) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isRecord(v)) return null;
    const pick = (...names: string[]) => {
      const values = names.map(name=>v[name]).filter(x=>x!==undefined);
      if (!values.length || values.some(x=>typeof x!=="string" || !x.trim() || x.length>512 || /[\0-\x1f\x7f]/.test(x))) return null;
      if (values.length>1 && values[0]!==values[1]) return null;
      return values[0] as string;
    };
    const userId=pick("userId","UserID","userID"), password=pick("password","Pass","Password"), appKey=pick("appKey","AppKey","Appkey");
    return userId && password && appKey ? {userId,password,appKey} : null;
  } catch { return null; }
}

export function verifiedTrackonTrackingEndpoint(config: { TRACKON_TRACKING_CONTRACT_VERIFIED?: string; TRACKON_TRACKING_URL?: string }): URL | null {
  if (config.TRACKON_TRACKING_CONTRACT_VERIFIED !== "true" || typeof config.TRACKON_TRACKING_URL !== "string") return null;
  try {
    if(config.TRACKON_TRACKING_URL!==TRACKON_CUSTOMER_URL)return null;
    const url = new URL(config.TRACKON_TRACKING_URL);
    // Disallow inline user/password, query credentials, fragment, and local/IP
    // hosts. An operator must confirm the exact HTTPS hostname/path with Trackon.
    if(url.protocol!=="https:" || url.username || url.password || url.search || url.hash || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(url.hostname) || /(?:^|\.)(?:localhost|local|internal|test|onion)$/i.test(url.hostname)) return null;
    return url;
  } catch { return null; }
}

const statuses: Readonly<Record<string, TrackonStatus>> = {
  booked:"booked", manifested:"booked", order_created:"booked", not_picked:"booked", not_picked_up:"booked",
  picked:"picked_up", picked_up:"picked_up", pickup_complete:"picked_up", pickup_completed:"picked_up",
  in_transit:"in_transit", transit:"in_transit", shipped:"in_transit", dispatched:"in_transit",
  out_for_delivery:"out_for_delivery", out_for_del:"out_for_delivery", ofd:"out_for_delivery",
  delivered:"delivered", delivery_complete:"delivered", delivered_successfully:"delivered",
  rto:"rto", returned:"rto", return_to_origin:"rto", return_to_sender:"rto",
  cancelled:"cancelled", canceled:"cancelled",
  exception:"exception", undelivered:"exception", delivery_failed:"exception", delivery_attempt_failed:"exception",
};
const statusKeys = new Set(["status","currentstatus","shipmentstatus","scanstatus","statusname","statustext","scan","event"]);
const timeKeys = new Set(["eventtime","eventdatetime","statusdatetime","statusdate","scandatetime","scantime","timestamp"]);
const refKeys = new Set(["awb","awbno","awbnumber","docketno","docketnumber","trackingnumber"]);
const locationKeys = new Set(["location","city","statuslocation","scannedlocation","scanlocation"]);
function statusValue(value: unknown): TrackonStatus | null {
  if (typeof value !== "string") return null;
  const key=value.trim().toLowerCase().replace(/[\s-]+/g,"_");
  return Object.hasOwn(statuses,key) ? statuses[key] : null;
}
function dateValue(value: unknown, now: number): string | null {
  // Only an unambiguous timestamp with timezone is accepted. Local-only and
  // undocumented time formats must be confirmed before adapting this parser.
  if(typeof value!=="string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const [hour,minute,second]=value.slice(11,19).split(":").map(Number);
  if(hour>23||minute>59||second>59)return null;
  const t=Date.parse(value);
  if(!Number.isFinite(t) || t<946684800000 || t>now+300000) return null;
  const [year,month,day]=value.slice(0,10).split("-").map(Number);
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year || date.getUTCMonth()!==month-1 || date.getUTCDate()!==day) return null;
  return new Date(t).toISOString();
}
function referenceValue(value: unknown) {
  if(typeof value==="number" && Number.isSafeInteger(value) && value>=0) value=String(value);
  return typeof value==="string" && validReference.test(value.trim()) ? value.trim() : null;
}
function safeLocation(value: unknown, credentials: TrackonCredentials) {
  if(typeof value!=="string") return "";
  const location=value.trim();
  // Only a short city/hub label, not arbitrary response descriptions, addresses,
  // phone numbers or credential echoes. No raw body is persisted.
  if(!location || location.length>80 || !/^[\p{L} .'-]+$/u.test(location)) return "";
  if(Object.values(credentials).some(secret=>location.toLowerCase().includes(secret.toLowerCase()))) return "";
  return location;
}
// LatestCustomerTrackingAPI: status prose can contain names and references.
// Only the carrier's documented code is used, never the free text.
const scanCodes = new Map<string,TrackonStatus>();
for (const [status,codes] of Object.entries({
  booked:"BOKD BOKN",
  picked_up:"PRSS RPSS",
  in_transit:"SPHO MFTD MFTF MMFT VFWD CDOT CDIN IMMF VMMF IMFT ISMT ISMD DRMG DRBG RELE",
  out_for_delivery:"DRSG DRSF",
  delivered:"DDUB DDUF DDUA",
  exception:"PRSN RPSN CDIE IMFE IMFS IMFD ISTE ISDE ISMS ISDD ISSS MIRT MIRB DNUB DNUF DNUA HELD",
  rto:"RSET RMFT RIST RISR RITE RIRE RHOB RHOD RHON",
})) for(const code of codes.split(" ")) scanCodes.set(code,status as TrackonStatus);

function customerTracking(body: Record<string,unknown>, reference:string, credentials:TrackonCredentials, now:number, zone?:string) {
  const invalid={code:"TRACKON_INVALID_RESPONSE"} as const;
  const {summaryTrack:summary,lstDetails:details,ResponseStatus:response}=body;
  // Carrier samples omit timezone. Never substitute server or browser local time.
  if(zone!=="Asia/Kolkata" || !isRecord(summary) || !Array.isArray(details) || !isRecord(response)
    || response.Message!=="SUCCESS" || response.ErrorCode!==null || response.Errors!==null || response.StackTrace!==null
    || Object.keys(body).some(k=>!["summaryTrack","lstDetails","ResponseStatus"].includes(k))) return invalid;
  if(referenceValue(summary.AWBNO)!==reference) return {code:"TRACKON_REFERENCE_MISMATCH"} as const;
  if(details.length>40)return {code:"TRACKON_RESPONSE_TOO_LARGE"} as const;
  const history:Array<{status:TrackonStatus;eventTime:string;city:string}>=[];
  for(const scan of [summary,...details]){
    if(!isRecord(scan) || typeof scan.TRACKING_CODE!=="string" || typeof scan.EVENTDATE!=="string" || typeof scan.EVENTTIME!=="string")return invalid;
    for(const [k,v] of Object.entries(scan)){
      if(refKeys.has(keyOf(k)) && referenceValue(v)!==reference)return {code:"TRACKON_REFERENCE_MISMATCH"} as const;
      if(v!==null && typeof v==="object")return invalid;
    }
    const status=scanCodes.get(scan.TRACKING_CODE);
    const date=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(scan.EVENTDATE);
    // The field table specifies HH:MM; the response example also includes seconds.
    if(!status || !date || !/^\d{2}:\d{2}(?::\d{2})?$/.test(scan.EVENTTIME))return invalid;
    const clock=scan.EVENTTIME.length===5 ? scan.EVENTTIME+":00" : scan.EVENTTIME;
    const eventTime=dateValue(date[3]+"-"+date[2]+"-"+date[1]+"T"+clock+"+05:30",now);
    if(!eventTime || (history.length && eventTime>history[0].eventTime))return invalid;
    history.push({status,eventTime,city:safeLocation(scan.CURRENT_CITY,credentials)});
  }
  return parseTrackonTrackingResponse({AWBNo:reference,history},reference,credentials,now);
}

export function parseTrackonTrackingResponse(value: unknown, reference: string, credentials: TrackonCredentials, now=Date.now(), zone?:string): {events: TrackonEvent[]} | {code: TrackonFailure} {
  if(!validReference.test(reference) || (!isRecord(value)&&!Array.isArray(value))) return {code:"TRACKON_INVALID_RESPONSE"};
  if(isRecord(value) && ("summaryTrack" in value || "lstDetails" in value || "ResponseStatus" in value)) return customerTracking(value,reference,credentials,now,zone);
  const refs = new Set<string>();
  const events: TrackonEvent[]=[];
  let visited=0, malformed=false, rejected=false, unauthorized=false;
  function walk(node: unknown,depth: number,withinReference=false) {
    if(++visited>1500 || depth>12) {malformed=true;return;}
    if(Array.isArray(node)){for(const item of node){walk(item,depth+1,withinReference);if(malformed)return;}return;}
    if(!isRecord(node))return;
    const statusesFound=new Set<TrackonStatus>(), timesFound=new Set<string>();
    let badTime=false, location="", localReference=withinReference;
    for(const [k,v] of Object.entries(node)){
      const key=keyOf(k);
      if(refKeys.has(key)) {const r=referenceValue(v);if(r){refs.add(r);localReference=localReference||r===reference;}else malformed=true;}
      if(statusKeys.has(key)&&typeof v==="string"){
        const state=statusValue(v);
        if(state) statusesFound.add(state);
        if(/^(?:error|failure|failed|rejected|not found|invalid awb|unauthorized|unauthenticated|invalid credentials|login required|access denied)$/i.test(v.trim())) rejected=true;
        if(/unauthor|invalid credentials|login required|access denied/i.test(v)) unauthorized=true;
      }
      if(["success","ok","accepted"].includes(key)&&(v===false||v===0||v==="false"))rejected=true;
      if(key==="error"&&v!==null&&v!==undefined&&v!==false&&v!==0&&v!=="")rejected=true;
      if(timeKeys.has(key)){const t=dateValue(v,now);if(t)timesFound.add(t);else badTime=true;}
      if(locationKeys.has(key)&&!location)location=safeLocation(v,credentials);
    }
    if(statusesFound.size&&timesFound.size){
      if(!localReference||statusesFound.size!==1||timesFound.size!==1||badTime){malformed=true;return;}
      const status=[...statusesFound][0],eventTime=[...timesFound][0];
      events.push({status,eventTime,location,description:"Provider status: "+status.replace(/_/g," ")});
    } else if(statusesFound.size && badTime){malformed=true;return;}
    // A summary status without a dated event cannot create a local scan.
    for(const child of Object.values(node))if(child&&typeof child==="object"){walk(child,depth+1,localReference);if(malformed)return;}
  }
  walk(value,0);
  if(unauthorized)return {code:"TRACKON_AUTH_FAILED"};
  if(rejected)return {code:"TRACKON_INVALID_RESPONSE"};
  if(refs.size!==1||!refs.has(reference))return {code:"TRACKON_REFERENCE_MISMATCH"};
  if(malformed||!events.length)return {code:"TRACKON_INVALID_RESPONSE"};
  const sorted=[...new Map(events.map(e=>[JSON.stringify(e),e])).values()].sort((a,b)=>a.eventTime.localeCompare(b.eventTime));
  if(sorted.length>40)return {code:"TRACKON_RESPONSE_TOO_LARGE"};
  if(sorted.some((e,i)=>i>0&&e.eventTime===sorted[i-1].eventTime&&e.status!==sorted[i-1].status))return {code:"TRACKON_INVALID_RESPONSE"};
  return {events:sorted};
}

// Connection test: verify only credentials, envelope and exact identity. No
// time-zone inference, shipment updates, or free-text data returned to the caller.
export async function testTrackonConnection(credentials:TrackonCredentials,reference:string,fetcher=fetch){
  const result=await requestTracking(new URL(TRACKON_CUSTOMER_URL),credentials,reference,5000,fetcher,undefined,true);
  return result.ok ? {ok:true as const} : {ok:false as const,code:result.code};
}

export function fetchTrackonTracking(endpoint: URL, credentials: TrackonCredentials, reference: string, timeoutMs=5000, fetcher=fetch,zone?:string): Promise<TrackonResult> {
  return requestTracking(endpoint, credentials,reference,timeoutMs,fetcher,zone,false);
}

async function requestTracking(endpoint:URL, credentials:TrackonCredentials, reference:string, timeoutMs:number, fetcher:typeof fetch, zone:string|undefined, checkOnly:boolean):Promise<TrackonResult> {
  if(!validReference.test(reference)||reference.length>15) return {ok:false,httpStatus:0,code:"TRACKON_INVALID_RESPONSE"};
  const url=new URL(endpoint);
  if(url.href!==TRACKON_CUSTOMER_URL) return {ok:false,httpStatus:0,code:"TRACKON_REQUEST_FAILED"};
  url.searchParams.set("AWBNo",reference);
  url.searchParams.set("AppKey",credentials.appKey);
  url.searchParams.set("userID",credentials.userId);
  url.searchParams.set("Password",credentials.password);
  const controller=new AbortController();
  const deadline=Math.max(1,Math.min(10000,timeoutMs));
  let timer: ReturnType<typeof setTimeout>|undefined;
  let httpStatus=0;
  const work=async():Promise<TrackonResult>=>{
    const response=await fetcher(url.toString(),{method:"GET",cache:"no-store",headers:{accept:"application/json","cache-control":"no-store"},redirect:"error",signal:controller.signal});
    httpStatus=response.status;
    if(response.status!==200){
      await response.body?.cancel().catch(()=>undefined);
      return {ok:false,httpStatus,code:response.status===401||response.status===403?"TRACKON_AUTH_FAILED":response.status===429?"TRACKON_THROTTLED":"TRACKON_HTTP_ERROR"};
    }
    // Do not read HTML/login pages, follow redirects, or retain response text.
    if(response.redirected||!/^(?:application\/(?:[a-z0-9.+-]+\+)?json|text\/json)(?:\s*;|$)/i.test(response.headers.get("content-type")??"")) {
      await response.body?.cancel().catch(()=>undefined);
      return {ok:false,httpStatus,code:"TRACKON_INVALID_RESPONSE"};
    }
    const contentLength=Number(response.headers.get("content-length")??"0");
    if(contentLength>maxBodyBytes){await response.body?.cancel().catch(()=>undefined);return {ok:false,httpStatus,code:"TRACKON_RESPONSE_TOO_LARGE"};}
    const reader=response.body?.getReader();
    if(!reader)return {ok:false,httpStatus,code:"TRACKON_INVALID_RESPONSE"};
    let size=0,body="";
    const decoder=new TextDecoder("utf-8",{fatal:true});
    try{
      while(true){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>maxBodyBytes){await reader.cancel().catch(()=>undefined);return {ok:false,httpStatus,code:"TRACKON_RESPONSE_TOO_LARGE"};}body+=decoder.decode(chunk.value,{stream:true});}
      body+=decoder.decode();
    }finally{reader.releaseLock();}
    let parsed:unknown;
    try{parsed=JSON.parse(body);}catch{return {ok:false,httpStatus,code:"TRACKON_INVALID_RESPONSE"};}
    if(checkOnly){
      const invalid={ok:false as const,httpStatus,code:"TRACKON_INVALID_RESPONSE" as const};
      if(!isRecord(parsed)||!isRecord(parsed.summaryTrack)||!Array.isArray(parsed.lstDetails)||!isRecord(parsed.ResponseStatus))return invalid;
      const rs=parsed.ResponseStatus;
      if(rs.Message!=="SUCCESS"||rs.ErrorCode!==null||rs.Errors!==null||rs.StackTrace!==null)return invalid;
      if(referenceValue(parsed.summaryTrack.AWBNO)!==reference)return {ok:false,httpStatus,code:"TRACKON_REFERENCE_MISMATCH"};
      for(const scan of [parsed.summaryTrack,...parsed.lstDetails]){
        if(!isRecord(scan)||typeof scan.TRACKING_CODE!=="string"||!scan.TRACKING_CODE.trim())return invalid;
        for(const [k,v] of Object.entries(scan))if(refKeys.has(keyOf(k))&&referenceValue(v)!==reference)return {ok:false,httpStatus,code:"TRACKON_REFERENCE_MISMATCH"};
      }
      return {ok:true,httpStatus,events:[]};
    }
    const result=parseTrackonTrackingResponse(parsed,reference,credentials,Date.now(),zone);
    return "events" in result?{ok:true,httpStatus,events:result.events}:{ok:false,httpStatus,code:result.code};
  };
  try{
    return await Promise.race([work(),new Promise<TrackonResult>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve({ok:false,httpStatus,code:"TRACKON_TIMEOUT"});},deadline);})]);
  }catch{
    // Never surface exceptions from fetch: runtimes may embed the URL with
    // query credentials, and carrier error bodies can echo them.
    return {ok:false,httpStatus,code:controller.signal.aborted?"TRACKON_TIMEOUT":"TRACKON_REQUEST_FAILED"};
  }finally{if(timer)clearTimeout(timer);}
}
