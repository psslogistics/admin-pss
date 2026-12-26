import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createHash,randomUUID} from 'node:crypto';
const root=new URL('../',import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('src/index.ts',root))],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const schema=await readFile(new URL('schema.sql',root),'utf8');
const DB_SECRET='SYNTHETIC_ONLY_DB_DIAGNOSTIC_DO_NOT_EXPOSE';
const UPSTREAM_SECRET='SYNTHETIC_ONLY_UPSTREAM_DIAGNOSTIC_DO_NOT_EXPOSE';
const FIXTURE_ID='fixture-shipment-private-route-marker';
const QUOTA_PREFIX="D1_ERROR: Your account has exceeded D1's free tier daily row write limit";
const contexts=new Map();
let unexpectedNetwork=0;
globalThis.fetch=async(input,init)=>{
 const u=new URL(String(input));if(u.origin!=='http://isolated.test'){unexpectedNetwork++;throw Error('Unexpected non-fixture network')}
 if(u.pathname==='/rest/v1/rpc/get_auth_context'){
   const auth=contexts.get(new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /,''));
   if(auth?.synthetic_auth_error)throw Error('Synthetic auth transport failure '+UPSTREAM_SECRET);
   if(auth?.synthetic_auth_stall)return new Promise(()=>{init.signal.addEventListener('abort',()=>{auth.aborted=true;},{once:true})});
   return Response.json(auth??{});
 }
 if(u.pathname==='/rest/v1/client_accounts')throw Error('Synthetic upstream failure: '+UPSTREAM_SECRET+'; mock response body only');
 unexpectedNetwork++;throw Error('Unexpected fixture endpoint');
};
class D1 {
 constructor(){this.sql=new DatabaseSync(':memory:');this.sql.exec(schema);this.sql.exec('CREATE TABLE IF NOT EXISTS request_rate_limits(rate_key TEXT PRIMARY KEY,window_start INTEGER NOT NULL,request_count INTEGER NOT NULL DEFAULT 0)');
 const cols=['pss_reference','master_awb','lr_number','box_awbs_json','provider_booking_id','provider_pickup_id','provider_account_id','dimensions_json','weight_override_kg','weight_source','weight_updated_at'];const have=new Set(this.sql.prepare('PRAGMA table_info(shipments)').all().map(x=>x.name));for(const col of cols)if(!have.has(col))this.sql.exec('ALTER TABLE shipments ADD COLUMN '+col+' TEXT');
 const pc=new Set(this.sql.prepare('PRAGMA table_info(pickup_requests)').all().map(x=>x.name));for(const col of ['provider_reference','status','requested_date','requested_time_slot'])if(!pc.has(col))this.sql.exec('ALTER TABLE pickup_requests ADD COLUMN '+col+' TEXT');
 this.sql.exec('CREATE TABLE IF NOT EXISTS pricing_provider_costs(shipment_id TEXT,provider_status TEXT)');this.sql.prepare("INSERT INTO shipments(id,client_id,pss_reference,status,provider,is_test) VALUES (?,'fixture-client','fixture-reference','booked',NULL,0)").run(FIXTURE_ID);
 }
 prepare(query){const bind=(...args)=>({bind,
 first:async()=>{if(query.startsWith('INSERT INTO request_rate_limits')&&this.rateFailure)throw new Error(this.rateFailure);return this.sql.prepare(query).get(...args)??null},
 all:async()=>({results:this.sql.prepare(query).all(...args)}),run:async()=>({success:true,meta:{changes:Number(this.sql.prepare(query).run(...args).changes)}}),
 });return bind()}
 async batch(stmts){this.sql.exec('BEGIN');try{const result=[];for(const s of stmts)result.push(await s.run());this.sql.exec('COMMIT');return result}catch(e){this.sql.exec('ROLLBACK');throw e}}
}
function fixture(){const DB=new D1(),api='synthetic-api-'+randomUUID(),bearer='synthetic-user-'+randomUUID();DB.sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,status,created_by_user_id) VALUES ('fixture-key','fixture-client','synthetic','fixture',?,'active','fixture')").run(createHash('sha256').update(api).digest('hex'));for(const scope of ['shipments.read','tracking.read','documents.manage','bookings.documents.manage'])DB.sql.prepare("INSERT INTO api_key_scopes VALUES('fixture-key',?)").run(scope);contexts.set(bearer,{user_id:'fixture-client-user',profile_status:'active',roles:[{role_code:'client_user',scope:'client'}],active_client_ids:['fixture-client'],audience:'client',permissions:[]});
 const env={DB,SUPABASE_URL:'http://isolated.test',SUPABASE_PUBLISHABLE_KEY:'synthetic-publishable',ENVIRONMENT:'staging',ENABLE_PROVIDER_CALLS:'false'};
 const pending=[];const ctx={waitUntil(p){pending.push(Promise.resolve(p).catch(()=>{}))},passThroughOnException(){}};
 const request=async(path,options={})=>{const requestId=options.requestId??'fixture-request-id';const response=await worker.fetch(new Request('http://isolated.test/v1'+path,{method:options.method??'GET',headers:{'cf-ray':requestId,'Authorization':options.auth==='bearer'?'Bearer '+bearer:'ApiKey '+api,'Content-Type':'application/json',...(options.headers??{})},...(options.body===undefined?{}:{body:options.body})}),env,ctx);const raw=await response.text();return {status:response.status,raw,body:JSON.parse(raw)}};
 const close=async()=>{await Promise.all(pending);DB.sql.close()};return {DB,request,close,bearer};}
async function capture(fn){const output=[];const prior=console.error;console.error=(...args)=>output.push(args.map(String).join(' '));try{const result=await fn();return {result,logs:output.join('\n')}}finally{console.error=prior}}
const assertSafe=(r,requestId,expectedStatus=500,expectedCode='INTERNAL_ERROR')=>{assert.equal(r.status,expectedStatus);assert.equal(r.body.error.code,expectedCode);assert.equal(r.body.request_id,requestId);assert.equal(r.body.error.request_id,requestId)};

test('unexpected authenticated DB exception never exposes raw diagnostic to HTTP or operator log',async()=>{const f=fixture();try{f.DB.rateFailure='D1_ERROR: synthetic internal DB failure; token='+DB_SECRET;const {result,logs}=await capture(()=>f.request('/me',{requestId:'fixture-db'}));assertSafe(result,'fixture-db');console.log('synthetic DB leak check',{publicContainsMarker:result.raw.includes(DB_SECRET),logContainsMarker:logs.includes(DB_SECRET)});assert.equal(result.raw.includes(DB_SECRET),false);assert.equal(logs.includes(DB_SECRET),false);const log=JSON.parse(logs);assert.deepEqual(log,{request_id:'fixture-db',error:'INTERNAL_ERROR',reason:'unexpected_database_error',route:'/me'});assert.equal(result.body.error.technical_message,'Unexpected internal error. Share the request ID with support.');assert.equal(result.body.error.message,'Request failed');assert.equal(result.body.error.category,'server');assert.equal(result.body.error.retryable,true)}finally{await f.close()}});

test('unexpected authenticated upstream exception never exposes raw body or dynamic route identifier',async()=>{const f=fixture();try{const {result,logs}=await capture(()=>f.request('/shipments/'+FIXTURE_ID,{auth:'bearer',requestId:'fixture-upstream'}));assertSafe(result,'fixture-upstream');console.log('synthetic upstream leak check',{publicContainsMarker:result.raw.includes(UPSTREAM_SECRET),logContainsMarker:logs.includes(UPSTREAM_SECRET),logContainsDynamicId:logs.includes(FIXTURE_ID)});assert.equal(result.raw.includes(UPSTREAM_SECRET),false);assert.equal(logs.includes(UPSTREAM_SECRET),false);assert.equal(logs.includes(FIXTURE_ID),false);assert.deepEqual(JSON.parse(logs),{request_id:'fixture-upstream',error:'INTERNAL_ERROR',reason:'unexpected_internal_error',route:'dynamic-or-unmatched'});assert.equal(result.body.error.technical_message,'Unexpected internal error. Share the request ID with support.');assert.equal(result.body.error.message,'Request failed')}finally{await f.close()}});

test('known database quota response remains 503 with safe guidance but raw exception is not logged',async()=>{const f=fixture();try{f.DB.rateFailure=QUOTA_PREFIX+'; extra synthetic diagnostic='+DB_SECRET;const {result,logs}=await capture(()=>f.request('/me',{requestId:'fixture-quota'}));assertSafe(result,'fixture-quota',503,'DATABASE_QUOTA_EXCEEDED');assert.match(result.body.error.user_safe_message,/UTC quota reset/);console.log('synthetic quota log leak check',{publicContainsMarker:result.raw.includes(DB_SECRET),logContainsMarker:logs.includes(DB_SECRET)});assert.equal(result.raw.includes(DB_SECRET),false);assert.equal(logs.includes(DB_SECRET),false);assert.deepEqual(JSON.parse(logs),{request_id:'fixture-quota',error:'DATABASE_QUOTA_EXCEEDED',reason:'database_quota_exceeded',route:'/me'})}finally{await f.close()}});

test('ordinary malformed JSON, invalid JSON object and payload-too-large remain explicit client errors',async()=>{const f=fixture();try{const malformed=await capture(()=>f.request('/documents',{method:'POST',body:'{',requestId:'fixture-invalid'}));assertSafe(malformed.result,'fixture-invalid',400,'INVALID_JSON');assert.equal(malformed.result.body.error.technical_message,'Invalid JSON body');const array=await capture(()=>f.request('/documents',{method:'POST',body:'[]',requestId:'fixture-array'}));assertSafe(array.result,'fixture-array',400,'VALIDATION_ERROR');assert.equal(array.result.body.error.technical_message,'JSON body must be an object');const large=await capture(()=>f.request('/documents',{method:'POST',body:'{}',headers:{'Content-Length':String(12*1024*1024+1)},requestId:'fixture-size'}));assertSafe(large.result,'fixture-size',413,'PAYLOAD_TOO_LARGE');assert.equal(large.result.body.error.technical_message,'Payload too large');assert.equal(malformed.logs+array.logs+large.logs,'')}finally{await f.close()}});

test('explicit normal 404 and intentional 400 validation retain original response contract',async()=>{const f=fixture();try{const unknown=await f.request('/fixture-unknown',{requestId:'fixture-unknown'});assertSafe(unknown,'fixture-unknown',404,'NOT_FOUND');assert.equal(unknown.body.error.technical_message,'Not found');const missing=await f.request('/fujiyama/tracking',{requestId:'fixture-missing'});assertSafe(missing,'fixture-missing',400,'VALIDATION_ERROR');assert.equal(missing.body.error.technical_message,'A valid AWB is required')}finally{await f.close()}});

test('no fixture used a real external service',()=>assert.equal(unexpectedNetwork,0));

test("authentication exception before dispatch receives redacted JSON; retry remains possible",async()=>{
 const f=fixture();try{
   const context=contexts.get(f.bearer);
   context.synthetic_auth_error=true;
   const {result,logs}=await capture(()=>f.request('/me',{auth:'bearer',requestId:'fixture-auth-error'}));
   assertSafe(result,'fixture-auth-error');
   assert.equal(result.raw.includes(UPSTREAM_SECRET),false);
   assert.equal(logs.includes(UPSTREAM_SECRET),false);
   assert.equal(JSON.parse(logs).route,'/me');
   delete context.synthetic_auth_error;
   assert.equal((await f.request('/me',{auth:'bearer'})).status,200);
 }finally{await f.close()}
});
test("stalled authentication is bounded, fails closed with retryable 503, and clears in-flight",async()=>{
 const f=fixture();try{
   const context=contexts.get(f.bearer);context.synthetic_auth_stall=true;
   // Use a short synthetic timer instead of waiting for the production 10-second deadline.
   const original=globalThis.setTimeout;
   globalThis.setTimeout=(fn,ms,...args)=>original(fn,ms===10000?10:ms,...args);
   let result;try{result=await capture(()=>f.request('/me',{auth:'bearer',requestId:'fixture-auth-timeout'}));}
   finally{globalThis.setTimeout=original;}
   assertSafe(result.result,'fixture-auth-timeout',503,'UPSTREAM_TIMEOUT');
   assert.equal(result.result.body.error.retryable,true);
   assert.equal(context.aborted,true);
   assert.equal(JSON.parse(result.logs).reason,'upstream_timeout');
   delete context.synthetic_auth_stall;
   assert.equal((await f.request('/me',{auth:'bearer'})).status,200);
 }finally{await f.close()}
});
