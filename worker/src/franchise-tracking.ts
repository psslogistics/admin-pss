// PSS franchise API, pages 1 and 7-11. Keep provider messages, recipient
// names, authentication material and reverse waybills out of customer events.
import type {TrackonEvent as Scan} from "./trackon-tracking";
export const FRANCHISE_API="https://ship.xpressbees.com/api";
type Dict=Record<string,unknown>;
const obj=(x:unknown):x is Dict=>x!==null && typeof x==="object" && !Array.isArray(x);
const statusCodes:Record<string,[string,Scan["status"]]>={
  DRC:["pending pickup","booked"],PUD:["in transit","picked_up"],
  IT:["in transit","in_transit"],RAD:["in transit","in_transit"],
  OFD:["out for delivery","out_for_delivery"],DLVD:["delivered","delivered"]
};
function problem(code:string,httpStatus:number){return {ok:false as const,code:"XPRESSBEES_"+code,httpStatus};}
function rejected(body:Dict){
  return body.status===false || body.response===false || body.success===false ||
    !!body.error || (Array.isArray(body.errors)?body.errors.length>0:!!body.errors);
}
export function parseFranchiseScans(body:unknown,awb:string,now=Date.now()){
  const bad=problem("INVALID_RESPONSE",200);
  if(!obj(body)||body.response!==true||rejected(body)||!obj(body.tracking_data))return bad;
  const seen=new Map<number,Scan>();
  let count=0;
  for(const [group,rows] of Object.entries(body.tracking_data)){
    if(!Array.isArray(rows))return bad;
    for(const row of rows){
      if(++count>40||!obj(row)||typeof row.status_code!=="string"||!Object.hasOwn(statusCodes,row.status_code))return bad;
      if(row.awb_number!==awb||row.rto_awb)return problem("REFERENCE_MISMATCH",200);
      const [bucket,status]=statusCodes[row.status_code];
      if(group!==bucket||row.ship_status!==bucket||!["number","string"].includes(typeof row.event_time)||!/^\d{10}$/.test(String(row.event_time)))return bad;
      const at=Number(row.event_time)*1000;
      if(at>now+300000||at<1000000000000)return bad;
      const existing=seen.get(at);
      if(existing&&existing.status!==status)return bad;
      // Location and message can contain private contact data.
      seen.set(at,{status,eventTime:new Date(at).toISOString(),location:"",description:"XpressBees: "+status.replaceAll("_"," ")});
    }
  }
  if(!seen.size)return bad;
  return {ok:true as const,httpStatus:200,events:[...seen.values()].sort((a,b)=>a.eventTime.localeCompare(b.eventTime))};
}

async function jsonBody(response:Response,limit:number){
  if(response.status!==200||response.redirected||!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??"")||
    Number(response.headers.get("content-length")??0)>limit||!response.body){
    void response.body?.cancel().catch(()=>{});
    return null;
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder("utf-8",{fatal:true});
  try{
    let raw="",size=0;
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      size+=part.value.length;
      if(size>limit){void reader.cancel().catch(()=>{});return null;}
      raw+=decoder.decode(part.value,{stream:true});
    }
    return JSON.parse(raw+decoder.decode()) as unknown;
  }finally{reader.releaseLock();}
}

export async function fetchFranchiseScans(account:{email:string;password:string},awb:string,timeoutMs:number,send=fetch){
  if(!/^\d{1,20}$/.test(awb))return problem("INVALID_AWB",0);
  const controller=new AbortController();
  const options={method:"POST",signal:controller.signal,redirect:"error",cache:"no-store"} as const;
  const headers={"content-type":"application/json",accept:"application/json"};
  let timer:ReturnType<typeof setTimeout>|undefined;
  async function work(){
    const auth=await send(FRANCHISE_API+"/users/franchise_login",{...options,headers,body:JSON.stringify(account)});
    const session=await jsonBody(auth,16384);
    if(!obj(session)||session.status!==true||rejected(session)||typeof session.data!=="string"||!/^[!-~]{1,8192}$/.test(session.data))
      return problem(auth.status===429?"THROTTLED":"AUTH_FAILED",auth.status);
    if(controller.signal.aborted)return problem("TIMEOUT",0);
    const response=await send(FRANCHISE_API+"/franchise/shipments/track_shipment",{...options,
      headers:{...headers,Authorization:"Bearer "+session.data},body:JSON.stringify({awb_number:awb})});
    const body=await jsonBody(response,512*1024);
    if(response.status!==200)return problem(response.status===429?"THROTTLED":"HTTP_ERROR",response.status);
    return parseFranchiseScans(body,awb);
  }
  try{
    return await Promise.race([work(),new Promise<ReturnType<typeof problem>>(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(problem("TIMEOUT",0));},Math.max(1,Math.min(timeoutMs,10000)));
    })]);
  }catch{return problem("REQUEST_FAILED",0);}
  finally{if(timer)clearTimeout(timer);}
}

/** XpressBees franchise pages 11–12: a B2C provider cost, not a B2B tariff.
 * Never use the first price as a substitute for the selected service. */
export function franchiseQuote(p:Dict){
  const {origin_pincode:origin,destination_pincode:destination}=p;
  const service=p.franchise_service;
  if(p.service_level!=="b2c" || (service!=="B2C Air"&&service!=="B2C surface")||
    !/^[1-9]\d{5}$/.test(String(origin))||!/^[1-9]\d{5}$/.test(String(destination)))return null;
  const weight=p.weight_kg??p.weight,length=p.length,breadth=p.breadth??p.width,height=p.height;
  if(![weight,length,breadth,height].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0))return null;
  const mode=p.payment_mode;
  if(mode!=="cod"&&mode!=="prepaid")return null;
  const amount=p.cod_amount??0;
  if(typeof amount!=="number" || !Number.isFinite(amount)||amount<0||(mode==="cod")!==(amount>0))return null;
  return JSON.stringify({order_type_user:"ecom",origin:String(origin),destination:String(destination),weight:String(weight),
    length:String(length),height:String(height),breadth:String(breadth),cod_amount:String(amount),cod:mode==="cod"?"yes":"no"});
}
export function franchiseCost(data:unknown,service:unknown){
  if(!obj(data)||data.status!==true||rejected(data)||!Array.isArray(data.message))return null;
  const options=data.message.filter((x:unknown)=>obj(x)&&x.name===service);
  if(options.length!==1||rejected(options[0]))return null;
  const {courier_charges:base,cod_charges:cod,total_price:total}=options[0];
  if(![base,cod,total].every(x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<1e9&&Number(x.toFixed(2))===x))return null;
  if(total<=0||Math.round(base*100)+Math.round(cod*100)!==Math.round(total*100))return null;
  return total as number;
}

/** Single-parcel franchise contract. Require the source invoice and real
 * dimensions. Do not substitute a Delhivery tariff, today's date or an ID. */
export function franchiseBooking(p:Dict){
  const from=p.origin_address,to=p.destination_address;
  const text=(x:unknown,limit:number):x is string=>typeof x==="string"&&!!x.trim()&&x.trim()===x&&x.length<=limit&&!/[\x00-\x1f\x7f]/.test(x);
  const address=(a:unknown):a is Dict=>obj(a)&&text(a.name,100)&&text(a.line,200)&&text(a.city,40)&&text(a.state,40)&&
    /^\d{10}$/.test(String(a.phone))&&/^[1-9]\d{5}$/.test(String(a.pincode));
  const mode=p.payment_mode, invoice=p.invoice_number??p.invoice_reference;
  if(!address(from)||!address(to)||!text(p.order_id,20)||!text(invoice,40)||!text(p.description,40)||
     (mode!=="prepaid"&&mode!=="cod")||!text(p.invoice_date,10)||!/^\d{4}-\d\d-\d\d$/.test(p.invoice_date)||
     !Number.isFinite(Date.parse(p.invoice_date))||new Date(p.invoice_date).toISOString().slice(0,10)!==p.invoice_date||
     !text(p.xpressbees_courier_id,10)||!/^\d+$/.test(p.xpressbees_courier_id)||Number(p.xpressbees_courier_id)<1||
     (p.pickup_location!=="franchise"&&p.pickup_location!=="customer"))return null;
  if(p.pieces!==1 || !Array.isArray(p.dimensions)||p.dimensions.length!==1||!obj(p.dimensions[0]))return null;
  const box=p.dimensions[0],width=box.width??box.breadth;
  if((box.count??1)!==1||(box.quantity??1)!==1||![p.total_weight_kg,box.length,width,box.height].every(x=>typeof x==="number"&&Number.isFinite(x)&&x>0))return null;
  const grams=Math.round(Number(p.total_weight_kg)*1000);
  if(!Number.isSafeInteger(grams)||grams<1||grams/1000!==p.total_weight_kg)return null;
  const value=p.declared_value;
  // Multi-item/high-value invoices need additional tax data and review.
  if(typeof value!=="number"||value<=0||value>49999||!Number.isFinite(value)||Number(value.toFixed(2))!==value||
    p.order_amount!==value||p.shipping_charges!==0||p.cod_charges!==0||p.discount!==0)return null;
  const party=(a:Dict,prefix:string)=>Object.fromEntries(["name","phone","pincode","city","state","address"].map(k=>[prefix+"_"+k,String(a[k==="address"?"line":k])]));
  return {id:p.order_id,payment_method:mode==="cod"?"COD":"prepaid",...party(from,"consigner"),...party(to,"consignee"),
    products:[{product_name:p.description,product_qty:"1",product_price:String(value)}],invoice:[{invoice_number:invoice,invoice_date:p.invoice_date}],
    weight:String(grams),length:String(box.length),breadth:String(width),height:String(box.height),
    courier_id:p.xpressbees_courier_id,pickup_location:p.pickup_location,shipping_charges:"0",cod_charges:"0",discount:"0",order_amount:String(value)};
}
export function franchiseAck(data:unknown,expected:string){
  if(!obj(data)||rejected(data)||data.response!==true||data.message!=="booked"||
    typeof data.awb_number!=="string"||!/^\d{1,20}$/.test(data.awb_number)||
    !/^\d{1,10}$/.test(String(data.courier_id))||Number(data.courier_id)!==Number(expected)||
    !/^[1-9]\d{0,15}$/.test(String(data.shipping_id))||
    (typeof data.shipping_id==="number"&&!Number.isSafeInteger(data.shipping_id)))return null;
  return {providerReference:data.awb_number,master_awb:data.awb_number,providerBookingId:String(data.shipping_id)};
}
