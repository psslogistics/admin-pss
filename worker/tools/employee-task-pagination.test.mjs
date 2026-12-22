import assert from "node:assert/strict";
import test from "node:test";
import { fetchEmployeeTaskPages } from "../../lib/employee-task-pagination.ts";
function page(offset, limit, total) { const count = Math.max(0, Math.min(limit, total - offset)); return {data:Array.from({length:count},(_,i)=>({id:`t${offset+i}`})),pagination:{offset,limit,next_offset:offset+count,has_more:offset+count<total,total}}; }
test("reads all pages, including empty registry, and reports exact coverage",async()=>{
 let calls=[];const result=await fetchEmployeeTaskPages(async(offset,limit)=>{calls.push(offset);return page(offset,limit,106)});assert.deepEqual(calls,[0,100]);assert.equal(result.rows.length,106);assert.equal(result.rows[100].id,"t100");assert.deepEqual(result.coverage,{status:"complete",loaded:106,total:106});
 const zero=await fetchEmployeeTaskPages(async(offset,limit)=>page(offset,limit,0));assert.deepEqual(zero.coverage,{status:"complete",loaded:0,total:0});
});
test("20-page ceiling is explicit, not complete",async()=>{let calls=0;const result=await fetchEmployeeTaskPages(async(offset,limit)=>{calls++;return page(offset,limit,2001)});assert.equal(calls,20);assert.equal(result.rows.length,2000);assert.equal(result.coverage.status,"limited");assert.equal(result.coverage.total,2001);assert.match(result.coverage.message,/2,000/)});
test("rejects stale legacy missing pagination, inconsistent totals, malformed page, duplicate IDs",async()=>{
 await assert.rejects(fetchEmployeeTaskPages(async()=>({data:[]})),/incomplete pagination/);
 await assert.rejects(fetchEmployeeTaskPages(async(o,l)=>({...page(o,l,10),stale_data:true})),/incomplete pagination/);
 await assert.rejects(fetchEmployeeTaskPages(async(o,l)=>page(o,l,o?105:106)),/incomplete pagination/);
 await assert.rejects(fetchEmployeeTaskPages(async(o,l)=>{const p=page(o,l,106);if(o)p.data[0].id="t0";return p}),/changed while loading/);
 await assert.rejects(fetchEmployeeTaskPages(async(o,l)=>({...page(o,l,106),pagination:{...page(o,l,106).pagination,has_more:false}})),/incomplete pagination/);
});
test("denial aborts rather than returning partial data; navigation stops the sequence",async()=>{
 await assert.rejects(fetchEmployeeTaskPages(async(o,l)=>{if(o)throw Object.assign(new Error("Forbidden"),{status:403});return page(o,l,150)}),/Forbidden/);
 let cancelled=false,calls=0;await assert.rejects(fetchEmployeeTaskPages(async(o,l)=>{calls++;cancelled=true;return page(o,l,500)},()=>cancelled),/cancelled/);assert.equal(calls,1);
});
