export { readBoundedRequestBytes as readPincodeSourceBytes } from "./bounded-request-body";
// Existing idempotency table is also the durable claim journal for this route.
// No schema change. A private pending record never leaves this module; final
// responses retain the existing 24-hour idempotency contract.
type UploadEnv={DB:D1Database;FILES:R2Bucket};
type DocumentInput={clientId:string;shipmentId:string;name:string;contentType:string;bytes:Uint8Array<ArrayBuffer>;key:string;requestHash:string;actorId:string;requestId:string};
type Row={response_status:number;response_body:string;request_hash:string};
type Reservation={kind:"shipment_document_upload_v1";documentId:string;owner:string;leaseUntil:number;actorId:string};
type Result={status:number;serialized?:string;code?:string;message?:string;retryAfter?:string};
const endpoint="POST /v1/documents";
const leaseMs=120_000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pending=(status=409,code="DOCUMENT_UPLOAD_PENDING",message="Document upload is still being processed. Retry with the same Idempotency-Key."):Result=>({status,code,message,...(["DOCUMENT_UPLOAD_PENDING","DOCUMENT_UPLOAD_UNCONFIRMED"].includes(code)?{retryAfter:"5"}:{})});
const mismatch=()=>pending(409,"IDEMPOTENCY_KEY_REUSED","Idempotency-Key was already used with a different request payload");
const unavailable=()=>pending(503,"DOCUMENT_UPLOAD_UNCONFIRMED","Document upload could not be confirmed. Retry with the same Idempotency-Key.");
function reservation(raw:string):Reservation|null{
  try{const v=JSON.parse(raw) as Partial<Reservation>;return v.kind==="shipment_document_upload_v1"&&typeof v.documentId==="string"&&uuid.test(v.documentId)&&typeof v.owner==="string"&&uuid.test(v.owner)&&typeof v.leaseUntil==="number"&&Number.isSafeInteger(v.leaseUntil)&&v.leaseUntil>=0&&typeof v.actorId==="string"&&v.actorId.length>0?v as Reservation:null}catch{return null}
}
function busy(raw:string):Result { const held=reservation(raw); const seconds=held?Math.min(30,Math.max(2,Math.ceil((held.leaseUntil-Date.now())/1000))):5;return {...pending(),retryAfter:String(seconds)}; }
const rowArgs=(i:DocumentInput)=>[i.key,i.clientId,endpoint];
async function read(env:UploadEnv,i:DocumentInput){return env.DB.prepare("SELECT response_status,response_body,request_hash FROM idempotency_keys WHERE idempotency_key=? AND client_id=? AND endpoint=? AND expires_at>CURRENT_TIMESTAMP").bind(...rowArgs(i)).first<Row>()}
function final(row:Row|null,i:DocumentInput):Result|null{
  if(!row)return null;
  if(row.request_hash?.startsWith("sha256:")&&row.request_hash!==i.requestHash)return mismatch();
  // Existing successful records are replayed verbatim (including legacy hashes).
  if(row.response_status===201)return {status:201,serialized:row.response_body};
  return null;
}
async function replaceClaim(env:UploadEnv,i:DocumentInput,oldBody:string,newBody:string){
  try{await env.DB.prepare("UPDATE idempotency_keys SET response_body=? WHERE idempotency_key=? AND client_id=? AND endpoint=? AND request_hash=? AND response_status=409 AND response_body=?").bind(newBody,...rowArgs(i),i.requestHash,oldBody).run()}catch{/* acknowledgement may have been lost; verify exact ownership */}
  const current=await read(env,i);return current?.response_status===409&&current.request_hash===i.requestHash&&current.response_body===newBody;
}
async function release(env:UploadEnv,i:DocumentInput,claim:Reservation,claimBody:string){
  try{await replaceClaim(env,i,claimBody,JSON.stringify({...claim,leaseUntil:0}))}catch{/* retain the existing lease on uncertainty */}
}
function objectMatches(object:R2Object|null,objectKey:string,i:DocumentInput,docId:string,bodyHash:string){
  return object!==null&&object.key===objectKey&&object.size===i.bytes.byteLength&&object.customMetadata?.uploadId===docId&&object.customMetadata?.requestHash===i.requestHash&&object.customMetadata?.bodySha256===bodyHash&&object.httpMetadata?.contentType===i.contentType;
}
export async function uploadShipmentDocument(env:UploadEnv,i:DocumentInput):Promise<Result>{
  if(!i.key||i.key.length>128)return pending(400,"IDEMPOTENCY_KEY_INVALID","Idempotency-Key must be 1 to 128 characters");
  try{
    let current=await read(env,i);const replay=final(current,i);if(replay)return replay;
    let claim:Reservation;let claimBody:string;let recovery=false;
    if(!current){
      claim={kind:"shipment_document_upload_v1",documentId:crypto.randomUUID(),owner:crypto.randomUUID(),leaseUntil:Date.now()+leaseMs,actorId:i.actorId};claimBody=JSON.stringify(claim);
      // An expired completed key can be reused, preserving the defined 24h
      // window. A pending claim has no expiration and cannot be overwritten.
      try{await env.DB.prepare("INSERT INTO idempotency_keys(idempotency_key,client_id,endpoint,request_hash,response_status,response_body,expires_at) VALUES(?,?,?,?,409,?,'9999-12-31 23:59:59') ON CONFLICT(idempotency_key,client_id,endpoint) DO UPDATE SET request_hash=excluded.request_hash,response_status=409,response_body=excluded.response_body,expires_at=excluded.expires_at WHERE idempotency_keys.response_status=201 AND idempotency_keys.expires_at<=CURRENT_TIMESTAMP").bind(...rowArgs(i),i.requestHash,claimBody).run()}catch{/* confirm the persisted owner, even if the write acknowledgement was lost */}
      current=await read(env,i);const after=final(current,i);if(after)return after;
      if(!current)return unavailable();
      if(current.response_status!==409||current.request_hash!==i.requestHash||current.response_body!==claimBody)return busy(current.response_body);
    }else{
      if(current.response_status!==409||current.request_hash!==i.requestHash)return pending();
      const old=reservation(current.response_body);if(!old)return pending();
      if(old.leaseUntil>Date.now())return busy(current.response_body);
      claim={...old,owner:crypto.randomUUID(),leaseUntil:Date.now()+leaseMs};claimBody=JSON.stringify(claim);recovery=true;
      if(!await replaceClaim(env,i,current.response_body,claimBody)){return final(await read(env,i),i)??pending()}
    }
    const documentId=claim.documentId,objectKey=`clients/${i.clientId}/shipments/${i.shipmentId}/${documentId}-${i.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`;
    const digest=await crypto.subtle.digest("SHA-256",i.bytes);const bodyHash=Array.from(new Uint8Array(digest)).map(n=>n.toString(16).padStart(2,"0")).join("");
    let object:R2Object|null=null;
    try{
      // A recovery first reads the exact reserved key. A conditional PUT makes
      // even a late previous writer harmless, with no second permanent object.
      if(recovery)object=await env.FILES.head(objectKey);
      if(object===null){
        try{object=await env.FILES.put(objectKey,i.bytes,{onlyIf:new Headers({"If-None-Match":"*"}),sha256:digest,httpMetadata:{contentType:i.contentType},customMetadata:{uploadId:documentId,requestHash:i.requestHash,bodySha256:bodyHash}})}catch{/* the R2 acknowledgement may be lost; confirm at the same key */}
        if(object===null||!objectMatches(object,objectKey,i,documentId,bodyHash))object=await env.FILES.head(objectKey);
      }
    }catch{await release(env,i,claim,claimBody);return unavailable()}
    if(!object){await release(env,i,claim,claimBody);return unavailable()}
    if(!objectMatches(object,objectKey,i,documentId,bodyHash)){
      // Never overwrite or delete an unexpected object. Keep the recorded claim
      // for investigation; another retry can only read the exact reserved key.
      return pending(409,"DOCUMENT_OBJECT_CONFLICT","The reserved file could not be verified. Contact support with the original request ID.");
    }
    const serialized=JSON.stringify({ok:true,data:{id:documentId,shipment_id:i.shipmentId,name:i.name,size:i.bytes.byteLength},request_id:i.requestId});
    const ownerWhere="idempotency_key=? AND client_id=? AND endpoint=? AND request_hash=? AND response_status=409 AND response_body=?";
    const ownerValues=[...rowArgs(i),i.requestHash,claimBody];
    const documentWhere="id=? AND shipment_id=? AND client_id=? AND object_key=? AND original_filename=? AND content_type=? AND file_size_bytes=? AND uploaded_by_user_id=?";
    const documentValues=[documentId,i.shipmentId,i.clientId,objectKey,i.name,i.contentType,i.bytes.byteLength,claim.actorId];
    try{
      // D1 batch is atomic. Both metadata and the final idempotency response
      // commit together, under the exact owner and shipment/client check. The
      // audit is also atomic, preventing duplicates after a lost response.
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO shipment_documents(id,shipment_id,client_id,object_key,original_filename,content_type,file_size_bytes,uploaded_by_user_id) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM idempotency_keys WHERE ${ownerWhere}) AND EXISTS(SELECT 1 FROM shipments WHERE id=? AND client_id=?) ON CONFLICT(id) DO NOTHING`).bind(...documentValues,...ownerValues,i.shipmentId,i.clientId),
        env.DB.prepare(`INSERT INTO activity_events(id,actor_user_id,client_id,shipment_id,action,entity_type,entity_id,details_json,created_at) SELECT ?,?,?,NULL,'document.created','document',?,?,CURRENT_TIMESTAMP WHERE EXISTS(SELECT 1 FROM idempotency_keys WHERE ${ownerWhere}) AND EXISTS(SELECT 1 FROM shipment_documents WHERE ${documentWhere}) AND EXISTS(SELECT 1 FROM shipments WHERE id=? AND client_id=?)`).bind(crypto.randomUUID(),claim.actorId,i.clientId,documentId,JSON.stringify({request_id:i.requestId,client_id:i.clientId,shipment_id:i.shipmentId}),...ownerValues,...documentValues,i.shipmentId,i.clientId),
        env.DB.prepare(`UPDATE idempotency_keys SET response_status=201,response_body=?,expires_at=datetime('now','+24 hours') WHERE ${ownerWhere} AND EXISTS(SELECT 1 FROM shipment_documents WHERE ${documentWhere}) AND EXISTS(SELECT 1 FROM shipments WHERE id=? AND client_id=?)`).bind(serialized,...ownerValues,...documentValues,i.shipmentId,i.clientId),
      ]);
    }catch{/* a rejected or lost batch acknowledgement is not proof of rollback */}
    const acknowledged=final(await read(env,i),i);if(acknowledged)return acknowledged;
    // Do not delete R2 after any ambiguous DB operation: another request may
    // already have committed the metadata. The exact object is recoverable.
    await release(env,i,claim,claimBody);return unavailable();
  }catch{return unavailable()}
}
