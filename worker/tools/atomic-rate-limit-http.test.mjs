import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const base=fileURLToPath(new URL('../../',import.meta.url));
const bundle=await build({entryPoints:[resolve(base,'worker/src/index.ts')],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const schema=await readFile(resolve(base,'worker/schema.sql'),'utf8');
const pickupTestSchema=await readFile(resolve(base,'worker/migrations/20261029_pickup_test_classification.sql'),'utf8');
const rateSchema='CREATE TABLE IF NOT EXISTS request_rate_limits(rate_key TEXT PRIMARY KEY,window_start INTEGER NOT NULL,request_count INTEGER NOT NULL DEFAULT 0)';
const now=Date.UTC(2026,11,24,19,45,30);Date.now=()=>now;const minute=Math.floor(now/60000);
const hash=s=>createHash('sha256').update(s).digest('hex');
let externalCalls=0;globalThis.fetch=async()=>{externalCalls++;throw Error('Unexpected external network call in synthetic rate-limit audit')};
class D1 {
 constructor(){this.sql=new DatabaseSync(':memory:');this.sql.exec(schema);this.sql.exec(pickupTestSchema);this.sql.exec(rateSchema);this.counts={rateAttempts:0,rateAdmitted:0,rateSelects:0,usageInserts:0,keyLastUsed:0};
 const cols=['pss_reference','master_awb','lr_number','box_awbs_json','provider_booking_id','provider_pickup_id','provider_account_id','dimensions_json','weight_override_kg','weight_source','weight_updated_at'];const have=new Set(this.sql.prepare('PRAGMA table_info(shipments)').all().map(x=>x.name));for(const col of cols)if(!have.has(col))this.sql.exec('ALTER TABLE shipments ADD COLUMN '+col+' TEXT');
 const pc=new Set(this.sql.prepare('PRAGMA table_info(pickup_requests)').all().map(x=>x.name));for(const col of ['provider_reference','status','requested_date','requested_time_slot'])if(!pc.has(col))this.sql.exec('ALTER TABLE pickup_requests ADD COLUMN '+col+' TEXT');
 this.sql.exec('CREATE TABLE IF NOT EXISTS pricing_provider_costs(shipment_id TEXT,provider_status TEXT)');
 }
 async batch(stmts){this.sql.exec("BEGIN");try{const result=[];for(const stmt of stmts)result.push(await stmt.run());this.sql.exec("COMMIT");return result}catch(e){this.sql.exec("ROLLBACK");throw e}}
 prepare(query){const bind=(...v)=>({bind,
 first:async()=>{if(query.startsWith('INSERT INTO request_rate_limits')){this.counts.rateAttempts++;const row=this.sql.prepare(query).get(...v)??null;if(row)this.counts.rateAdmitted++;if(this.pauseRate)await this.pauseRate();return row}if(query.startsWith('SELECT request_count FROM request_rate_limits'))this.counts.rateSelects++;return this.sql.prepare(query).get(...v)??null},
 all:async()=>({results:this.sql.prepare(query).all(...v)}),
 run:async()=>{const result=this.sql.prepare(query).run(...v);if(query.startsWith('INSERT INTO request_rate_limits'))assert.fail('rate decision must use atomic RETURNING');if(query.startsWith('INSERT INTO api_key_usage'))this.counts.usageInserts++;if(query.startsWith('UPDATE api_keys SET last_used_at'))this.counts.keyLastUsed++;return {success:true,meta:{changes:Number(result.changes)}}}
 });return bind()}
}
function fixture(){const DB=new D1();const key='synthetic-only-api-'+randomUUID(),key2='synthetic-only-api-'+randomUUID();const seed=DB.sql.prepare("INSERT INTO api_keys(id,client_id,name,key_prefix,key_hash,status,created_by_user_id) VALUES (?,'fixture-client','synthetic','fixture',?,'active','fixture')");seed.run('key-a',hash(key));seed.run('key-b',hash(key2));for(const id of ['key-a','key-b'])for(const scope of ['tracking.read','shipments.read'])DB.sql.prepare('INSERT INTO api_key_scopes VALUES (?,?)').run(id,scope);const pending=[];const ctx={waitUntil(p){pending.push(Promise.resolve(p))},passThroughOnException(){}};const env={DB,ENVIRONMENT:'staging',ENABLE_PROVIDER_CALLS:'false'};
 const request=async(path,which=0,method="GET")=>{const response=await worker.fetch(new Request('http://isolated.test/v1'+path,{method,headers:{Authorization:'ApiKey '+(which===0?key:key2)}}),env,ctx);return {status:response.status,body:await response.json(),retryAfter:response.headers.get('retry-after')}};
 const stats=()=>({rateRows:DB.sql.prepare('SELECT COUNT(*) n FROM request_rate_limits').get().n,usageRows:DB.sql.prepare('SELECT COUNT(*) n FROM api_key_usage').get().n,...DB.counts});
 const close=async()=>{await Promise.all(pending);DB.sql.close()};return {DB,request,stats,close};}

const statusCounts=rows=>Object.fromEntries([...new Set(rows.map(x=>x.status))].map(code=>[code,rows.filter(x=>x.status===code).length]));
const loop=async(n,fn)=>{const rows=[];for(let i=0;i<n;i++)rows.push(await fn(i));return rows};


test('unknown path cardinality is one and denied attempts have no usage writes',async()=>{const f=fixture();try{const rows=await loop(257,i=>f.request('/fixture-unknown-route-'+i));assert.deepEqual(statusCounts(rows),{404:120,429:137});assert.deepEqual(f.stats(),{rateRows:1,usageRows:120,rateAttempts:257,rateAdmitted:120,rateSelects:0,usageInserts:120,keyLastUsed:120});assert.equal(f.DB.sql.prepare('SELECT request_count FROM request_rate_limits').get().request_count,120);assert.equal(rows.at(-1).retryAfter,'60');console.log('UNKNOWN CARDINALITY candidate',f.stats())}finally{await f.close()}});

test('malformed subpaths and completely unknown paths share same invalid-only bucket',async()=>{const f=fixture();try{const rows=await loop(125,i=>f.request(i%2?'/pricing/no-such/'+i+'/extra':'/fixture-unknown-'+i));assert.deepEqual(statusCounts(rows),{404:120,429:5});assert.equal(f.stats().rateRows,1);assert.equal(f.stats().rateAdmitted,120);assert.equal(f.stats().usageRows,120);const good=await f.request('/me');assert.equal(good.status,200);assert.equal(f.stats().rateRows,2);assert.equal(f.stats().usageRows,121)}finally{await f.close()}});

test('static Fujiyama tracking retains exact 120/min per client across two keys and query refs',async()=>{const f=fixture();try{const rows=await loop(125,i=>f.request('/fujiyama/tracking?trackingType=VENDOR-AWB&awb=synthetic-missing-'+i,i%2));assert.deepEqual(statusCounts(rows),{200:120,429:5});assert.ok(rows.slice(0,120).every(x=>x.body.data.found===false));assert.equal(rows.at(-1).retryAfter,'60');assert.deepEqual(f.stats(),{rateRows:1,usageRows:120,rateAttempts:125,rateAdmitted:120,rateSelects:0,usageInserts:120,keyLastUsed:120});console.log('STATIC FUJIYAMA candidate',statusCounts(rows),f.stats())}finally{await f.close()}});

test('all 240 valid distinct GoodX-style dynamic tracking reads retain original throughput',async()=>{const f=fixture();try{const insert=f.DB.sql.prepare("INSERT INTO shipments(id,client_id,pss_reference,status,provider,is_test) VALUES (?,'fixture-client',?,'booked',NULL,0)");for(let i=0;i<240;i++)insert.run('fixture-shipment-'+i,'fixture-ref-'+i);const rows=await loop(240,i=>f.request('/shipments/fixture-shipment-'+i+'/tracking',i%2));assert.deepEqual(statusCounts(rows),{200:240});assert.ok(rows.every(x=>x.body.provider_status==='not_requested'));assert.equal(f.stats().rateRows,240);assert.equal(f.stats().usageRows,240);console.log('VALID DYNAMIC candidate',statusCounts(rows),f.stats());}finally{await f.close()}});

test('known-shape resource misses retain legacy dynamic quota rather than risk altering valid high-volume client reads',async()=>{const f=fixture();try{const rows=await loop(155,i=>f.request('/shipments/fixture-missing-'+i+'/tracking'));assert.deepEqual(statusCounts(rows),{404:155});assert.equal(f.stats().rateRows,155);assert.equal(f.stats().usageRows,155);console.log('DYNAMIC MISS intentionally unchanged',statusCounts(rows),f.stats())}finally{await f.close()}});

test('atomic 119/120 race admits exactly one and retains cap without overcount',async()=>{const f=fixture();try{const route='/me',key=hash('fixture-client:'+route);f.DB.sql.prepare('INSERT INTO request_rate_limits VALUES (?,?,119)').run(key,minute);let arrived=0,release;const gate=new Promise(r=>release=r);f.DB.pauseRate=()=>{arrived++;if(arrived===2)release();return gate};const rows=await Promise.all([f.request(route),f.request(route,1)]);assert.equal(arrived,2);assert.deepEqual(statusCounts(rows),{200:1,429:1});assert.equal(f.DB.sql.prepare('SELECT request_count FROM request_rate_limits WHERE rate_key=?').get(key).request_count,120);assert.deepEqual(f.stats(),{rateRows:1,usageRows:1,rateAttempts:2,rateAdmitted:1,rateSelects:0,usageInserts:1,keyLastUsed:1});console.log('ATOMIC RACE candidate',statusCounts(rows),f.stats());}finally{await f.close()}});

test('delayed previous-window request cannot reset a newer bucket',async()=>{const f=fixture();try{const key=hash('fixture-client:/me');f.DB.sql.prepare('INSERT INTO request_rate_limits VALUES (?,?,10)').run(key,minute+1);const old=await f.request('/me');assert.equal(old.status,429);let row=f.DB.sql.prepare('SELECT window_start,request_count FROM request_rate_limits').get();assert.equal(row.window_start,minute+1);assert.equal(row.request_count,10);assert.equal(f.stats().usageRows,0);Date.now=()=>now+60000;const current=await f.request('/me');assert.equal(current.status,200);row=f.DB.sql.prepare('SELECT window_start,request_count FROM request_rate_limits').get();assert.equal(row.window_start,minute+1);assert.equal(row.request_count,11)}finally{Date.now=()=>now;await f.close()}});

test('saturated current bucket resets on a newer minute, preserves fixed-window behavior',async()=>{const f=fixture();try{const key=hash('fixture-client:/me');f.DB.sql.prepare('INSERT INTO request_rate_limits VALUES (?,?,120)').run(key,minute);assert.equal((await f.request('/me')).status,429);Date.now=()=>now+60000;assert.equal((await f.request('/me')).status,200);const row=f.DB.sql.prepare('SELECT window_start,request_count FROM request_rate_limits').get();assert.equal(row.window_start,minute+1);assert.equal(row.request_count,1);assert.equal(f.stats().usageRows,1)}finally{Date.now=()=>now;await f.close()}});

test('public tracking retains original 30/min limit with no telemetry and saturated count stays 30',async()=>{const DB=new D1();try{const env={DB,ENVIRONMENT:'staging',ENABLE_PROVIDER_CALLS:'false'};const rows=await loop(31,async()=>{const r=await worker.fetch(new Request('http://isolated.test/public/track',{headers:{'CF-Connecting-IP':'192.0.2.1'}}),env,{waitUntil(){}});return {status:r.status}});assert.deepEqual(statusCounts(rows),{400:30,429:1});assert.equal(DB.counts.usageInserts,0);assert.equal(DB.counts.rateAttempts,31);assert.equal(DB.counts.rateAdmitted,30);assert.equal(DB.sql.prepare('SELECT request_count FROM request_rate_limits').get().request_count,30)}finally{DB.sql.close()}});

test('special pricing-preview route retains its existing in-memory 30 limit, no rate-row migration',async()=>{const f=fixture();try{const rows=await loop(31,()=>f.request('/pricing/quotes',0,'POST'));assert.deepEqual(statusCounts(rows),{403:30,429:1});assert.equal(f.stats().rateRows,0);assert.equal(f.stats().usageRows,30)}finally{await f.close()}});

test('known path method-sharing and scope-denial behavior unchanged; denied limiter attempts excluded from telemetry',async()=>{const f=fixture();try{const bad=await loop(120,()=>f.request('/me',0,'POST'));assert.deepEqual(statusCounts(bad),{404:120});assert.equal((await f.request('/me',1)).status,429);assert.equal(f.stats().usageRows,120);f.DB.sql.exec("DELETE FROM api_key_scopes WHERE api_key_id='key-b' AND scope='tracking.read'");const scoped=await loop(120,i=>f.request('/fujiyama/tracking?awb=synthetic-'+i,1));assert.deepEqual(statusCounts(scoped),{403:120});assert.equal((await f.request('/fujiyama/tracking?awb=synthetic-good',0)).status,429);assert.equal(f.stats().usageRows,240)}finally{await f.close()}});

test('no synthetic fixture used any external network',()=>assert.equal(externalCalls,0));
