import assert from "node:assert/strict";
import test from "node:test";
import { employeeFinanceScopeKey, validateEmployeeFinanceRegister, formatEmployeeWalletAmount, formatWalletBalanceAfter } from "../../lib/employee-finance-register.ts";
const row=(id,client_id)=>({id,client_id});
const page=(data,offset,total,has_more)=>({data,pagination:{offset,total,has_more,next_offset:offset+data.length}});
const valid=page([row("i1","a"),row("i2","b")],0,3,true);
test("finance register accepts correctly scoped page and only actual requested filter",()=>{
  assert.equal(validateEmployeeFinanceRegister(valid,0,2,["a","b"]),valid);
  assert.throws(()=>validateEmployeeFinanceRegister(valid,0,2,["a","b"],"a"),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(valid,0,2,["a"]),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(page([row("i1",undefined)],0,1,false),0,2,["a"]),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(page([null],0,1,false),0,2,["a"]),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(page([row("i1","a"),row("i1","a")],0,2,false),0,2,["a"]),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(page([row("","a")],0,1,false),0,2,["a"]),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(page([],0,0,false),0,2,["a"],"b"),/scope/);
  assert.throws(()=>validateEmployeeFinanceRegister(page([],2,1,false),2,2,[]),/scope/);
});
test("finance register rejects incomplete, oversized, contradictory and drifted page metadata",()=>{
  for(const invalid of [null,{},page([row("i1","a")],0,2,false),page([row("i1","a")],0,2,true),page([row("i1","a"),row("i2","a"),row("i3","a")],0,3,false),page([row("i1","a")],1,1,false),{...valid,pagination:{...valid.pagination,next_offset:1}},{...valid,pagination:{...valid.pagination,total:NaN}}]){
    assert.throws(()=>validateEmployeeFinanceRegister(invalid,0,2,["a","b"]),/pagination/);
  }
  const empty=page([],2,1,false);assert.equal(validateEmployeeFinanceRegister(empty,2,2,["a"]),empty);
  const zero=page([],0,0,false);assert.equal(validateEmployeeFinanceRegister(zero,0,2,[]),zero);
});
test("scope key is stable under reorder but changes with authenticated actor or assigned client",()=>{
  assert.equal(employeeFinanceScopeKey("e",["a","b"]),employeeFinanceScopeKey("e",["b","a","a"]));
  assert.notEqual(employeeFinanceScopeKey("e",["a"]),employeeFinanceScopeKey("e",["b"]));
  assert.notEqual(employeeFinanceScopeKey("e",["a"]),employeeFinanceScopeKey("f",["a"]));
});
test("wallet amount and balance after distinguish real settled zero from missing or unposted",()=>{
  for(const value of [null,undefined,"","   ",NaN,Infinity,true,false,[],{}])assert.equal(formatEmployeeWalletAmount(value),"Amount unavailable");
  assert.equal(formatEmployeeWalletAmount(0),"₹0.00");
  assert.equal(formatWalletBalanceAfter(0,"posted"),"₹0.00");
  assert.equal(formatWalletBalanceAfter(0,"approved"),"₹0.00");
  for(const status of ["pending","rejected","void"])assert.equal(formatWalletBalanceAfter(0,status),"Not posted");
  for(const status of ["mystery",undefined,null])assert.equal(formatWalletBalanceAfter(0,status),"Amount unavailable");
});
