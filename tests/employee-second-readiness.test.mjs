import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createClient } from "@supabase/supabase-js";
import { EMPLOYEE_THEME_INITIALIZER, parseThemePreference, resolvedEmployeeTheme } from "../lib/employee-theme.ts";
import { safeEmployeeErrorReference } from "../lib/employee-error-reference.ts";
import { verifiedEmployeeProfileWrite } from "../lib/employee-profile-write.ts";

test("pre-paint theme respects explicit choice before system preference and fails safe when storage/browser features are unavailable",()=>{
  const execute=(saved,system,blocked=false)=>{
    let dark;
    vm.runInNewContext(EMPLOYEE_THEME_INITIALIZER, {
      localStorage: { getItem:()=>{if(blocked)throw Error("blocked");return saved;} },
      window:{ matchMedia:()=>({matches:system}) },
      document:{documentElement:{classList:{toggle:(name,on)=>{assert.equal(name,"dark");dark=on;}}}}
    });
    return dark;
  };
  assert.equal(execute("dark",false),true);
  assert.equal(execute("light",true),false);
  assert.equal(execute("unknown",true),true);
  assert.equal(execute(null,false),false);
  assert.equal(execute("light",true,true),true);
  assert.equal(parseThemePreference("Dark"),null);
  assert.equal(resolvedEmployeeTheme(null,true),"dark");
});

test("opaque error references are bounded and never expose arbitrary messages, URLs or stacks",()=>{
  assert.equal(safeEmployeeErrorReference("abc_123-XYZ"),"abc_123-XYZ");
  for (const value of [null,5,{}, "", "secret token=password", "https://other.invalid/token", "a".repeat(81),"line\nbreak"]) assert.equal(safeEmployeeErrorReference(value),undefined);
});

test("profile write acknowledgement must be the exact authenticated row and exact normalized values",()=>{
  const update={display_name:"Fixture Name",phone:""};
  assert.equal(verifiedEmployeeProfileWrite("actor",update,{id:"actor",display_name:"Fixture Name",phone:null}),true);
  assert.equal(verifiedEmployeeProfileWrite("actor",update,null),false);
  assert.equal(verifiedEmployeeProfileWrite("actor",update,{id:"foreign",...update}),false);
  assert.equal(verifiedEmployeeProfileWrite("actor",update,{id:"actor",display_name:"Old name",phone:""}),false);
  assert.equal(verifiedEmployeeProfileWrite("actor",update,{id:"actor",display_name:"Fixture Name",phone:"different"}),false);
});

test("actual pinned Supabase client returns exact updated profile row; zero-row RLS refusal never confirms",async()=>{
  const calls=[];
  let allowed=true;
  const client=createClient("https://synthetic-profile.invalid","synthetic-publishable-key",{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{fetch:async(url,init)=>{
      calls.push({url:String(url),method:init.method,body:JSON.parse(init.body),headers:new Headers(init.headers)});
      if (!allowed) return new Response(JSON.stringify({code:"PGRST116",details:"The result contains 0 rows",hint:null,message:"Cannot coerce the result to a single JSON object"}),{status:406,headers:{"content-type":"application/json"}});
      return new Response(JSON.stringify({id:"actor",display_name:"Fixture Name",phone:""}),{status:200,headers:{"content-type":"application/json"}});
    }},
  });
  const patch={display_name:"Fixture Name",phone:""};
  const write=()=>client.from("profiles").update(patch).eq("id","actor").select("id,display_name,phone").maybeSingle();
  const yes=await write();
  assert.equal(yes.error,null);assert.equal(verifiedEmployeeProfileWrite("actor",patch,yes.data),true);
  allowed=false;const denied=await write();assert.equal(verifiedEmployeeProfileWrite("actor",patch,denied.data),false);
  for(const call of calls){
    const url=new URL(call.url);assert.equal(url.hostname,"synthetic-profile.invalid");assert.equal(url.pathname,"/rest/v1/profiles");assert.equal(url.searchParams.get("id"),"eq.actor");assert.equal(url.searchParams.get("select"),"id,display_name,phone");
    assert.equal(call.method,"PATCH");assert.deepEqual(call.body,patch);assert.match(call.headers.get("prefer"),/return=representation/);
  }
});
