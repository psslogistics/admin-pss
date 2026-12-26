// Actual React entry components mounted against synthetic data in loopback Chromium.
// Run after production Next build with PSS_UI_TEST_DEPS pointing to an isolated
// install containing playwright-core (and PSS_CHROMIUM if not /usr/bin/chromium).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { build } from "esbuild";
const root = process.cwd();
const dep = process.env.PSS_UI_TEST_DEPS;
if (!dep) throw Error("Set PSS_UI_TEST_DEPS to a separate UI harness dependencies directory.");
const { chromium } = createRequire(resolve(dep, "package.json"))("playwright-core");
const styles = readdirSync(".next/static/css", { recursive: true })
  .filter(name => String(name).endsWith(".css"))
  .map(name => readFileSync(join(".next/static/css", name), "utf8")).join("\n");
assert.ok(styles.length > 5000, "The production stylesheet is required");
const mocks = {
  "employee-provider": `
    const clients=[{id:"one",name:"Fixture customer with a long company name"}];
    const profile={id:"staff",assignedClientIds:["one"]};
    const state={profile,getVisibleClients:()=>clients,can:(perm)=>perm==="admin.tracking.view"&&window.__allowTracking!==false};
    export const useEmployee=()=>state;
  `,
  "pss-api": `
    export const getPssErrorDetails=(e,fallback)=>({message:e?.message??fallback, category:"fixture"});
    const list=Array.from({length:51},(_,i)=>({id:"shipment-"+i,lr_number:"FIXTURE-LR-"+i+"-ABCDEFGHIJKLMNOPQRSTUVWXYZ-12345678901234567890",client_id:"one",origin:"Long origin fixture with a deliberately extended label",destination:"Long destination fixture with a deliberately extended label",status:"booked",total_weight_kg:20,pieces:2}));
    export const pssApi=async(path,init)=>{
      const u=new URL(path,"https://fixture.invalid");window.__calls.push({path:u.pathname,params:Object.fromEntries(u.searchParams),method:init?.method??"GET"});
      if(u.pathname==="/v1/provider-account-policies")return {data:[{id:"ready",provider:"delhivery",account_name:"Ready fixture",eligible_for_booking:true}]};
      if(u.pathname==="/v1/pricing/quotes"){const data=JSON.parse(init.body);if(data.client_id!=="one"||data.provider_account_id!=="ready")throw Error("Bad fixture scope");await new Promise(r=>setTimeout(r,40));return {data:{quote_id:"quote-fixture",client_id:"one",provider_account_id:"ready",total:472,chargeableWeightKg:20}};}
      if(u.pathname!=="/v1/shipments")throw Error("Unexpected synthetic operation: "+u.pathname);
      if(init?.expectedUserId!=="staff")throw Error("Missing expected identity");
      const offset=Number(u.searchParams.get("offset")),limit=Number(u.searchParams.get("limit"));
      const rows=list.slice(offset,offset+limit);
      return {ok:true,data:rows,applied_register_filters:true,pagination:{offset,limit,next_offset:offset+rows.length,has_more:offset+rows.length<list.length,total:list.length}};
    };
  `,
  "next/navigation": `
    const params=new URLSearchParams();
    export const useSearchParams=()=>params;
    export const useRouter=()=>({push:path=>window.__routed=path});
  `
};
const fixture = `
import React from "react"; import {createRoot} from "react-dom/client";
import Shipments from "./components/dashboard/assigned-shipments-client-ui";
import Tracking from "./components/dashboard/employee-tracking-client-ui";
import Booking from "./components/dashboard/shipment-booking-form";
function App(){const [kind,setKind]=React.useState("shipments");const [booking,setBooking]=React.useState(false);return <main className="w-full min-w-0 p-4"><nav className="flex flex-wrap gap-2"><button onClick={()=>setKind("shipments")}>Shipments fixture</button><button onClick={()=>setKind("tracking")}>Tracking fixture</button><button onClick={()=>setBooking(true)}>Open booking fixture</button></nav>{kind==="tracking"?<Tracking/>:<Shipments/>}{booking&&<Booking clientId="one" clientName="Fixture client" onCancel={()=>setBooking(false)} onSubmit={async value=>{window.__submitted.push({quote:value.quote,reference:value.invoiceReference,mode:value.paymentMode});setBooking(false);}}/>}</main>;}
createRoot(document.getElementById("root")).render(<App/>);
`;
const bundle = await build({ stdin:{ contents:fixture, loader:"tsx",resolveDir:root },bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},alias:{"@":root},plugins:[{name:"synthetic-only",setup(b){
  b.onResolve({filter:/employee-provider$|pss-api$|^next\/navigation$/},args=>({path:args.path.endsWith("employee-provider")?"employee-provider":args.path.endsWith("pss-api")?"pss-api":"next/navigation",namespace:"fixture"}));
  b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:mocks[args.path],loader:"js"}));
}}],logLevel:"silent"});
const server=createServer((req,res)=>{
  if(req.url==="/fixture.js"){res.writeHead(200,{"content-type":"application/javascript"});res.end(bundle.outputFiles[0].text);}
  else if(req.url==="/fixture.css"){res.writeHead(200,{"content-type":"text/css"});res.end(styles);}
  else{res.writeHead(200,{"content-type":"text/html"});res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script>window.__calls=[];window.__submitted=[];</script><script src="/fixture.js"></script>');}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const origin="http://127.0.0.1:"+server.address().port;
let browser;
try{
  console.log("Launching isolated Chromium.");
  browser=await chromium.launch({timeout:15000,executablePath:process.env.PSS_CHROMIUM||"/usr/bin/chromium",headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  let cases=0;
  for (const width of [320,390,1024,1536]) for (const theme of ["light","dark"]){
    console.log(`Testing ${width}px ${theme}.`);
    const page=await browser.newPage({viewport:{width,height:844}});
    page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(10000);
    await page.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
    await page.goto(origin);
    await page.getByText("Showing 1–50 of 51 matching records").waitFor();
    await page.evaluate(theme=>document.documentElement.classList.toggle("dark",theme==="dark"),theme);
    const cards=page.getByRole("list",{name:"Assigned shipment cards"});
    const table=page.getByRole("region",{name:"Scrollable shipment table"});
    if(width<1440){
      assert.equal(await cards.isVisible(),true);
      assert.equal(await table.isVisible(),false);
      const first=cards.getByRole("listitem").first();
      for(const item of ["Courier reference","FIXTURE-LR-0-ABCDEFGHIJKLMNOPQRSTUVWXYZ","Consignor","Consignee","Recorded weight","Booking date","Boxes","ETA","Client"])assert.ok((await first.innerText()).includes(item),item);
      assert.ok((await first.getByRole("button",{name:/Track shipment/}).boundingBox()).height>=44);
      const sort=page.getByLabel("Sort shipments by");
      await sort.selectOption("weight");
      await page.waitForFunction(()=>window.__calls.at(-1)?.params.sort==="weight");
      await page.getByText("Showing 1–50 of 51 matching records").waitFor();
      await page.getByLabel("Shipment sort direction").selectOption("asc");
      await page.waitForFunction(()=>window.__calls.at(-1)?.params.direction==="asc");
      await page.getByText("Showing 1–50 of 51 matching records").waitFor();
      await first.getByRole("button",{name:/Track shipment/}).click();
      assert.equal(await page.evaluate(()=>window.__routed),"/dashboard/tracking?id=shipment-0");
      if(width===390&&theme==="light"){
        await page.evaluate(()=>window.__allowTracking=false);
        await page.getByRole("button",{name:"Refresh",exact:true}).click();
        await page.getByText("Showing 1–50 of 51 matching records").waitFor();
        assert.equal(await cards.getByRole("button",{name:/Track shipment/}).count(),0,"tracking action hidden without permission");
        await page.evaluate(()=>window.__allowTracking=true);
        await page.getByRole("button",{name:"Refresh",exact:true}).click();
        await page.getByText("Showing 1–50 of 51 matching records").waitFor();
      }
    }else{
      assert.equal(await cards.isVisible(),false);
      assert.equal(await table.isVisible(),true);
      assert.equal(await page.getByRole("columnheader",{name:"Booking date"}).getAttribute("aria-sort"),"descending");
      await page.getByRole("button",{name:"Recorded weight"}).click();
      await page.getByText("Showing 1–50 of 51 matching records").waitFor();
      assert.equal(await page.getByRole("columnheader",{name:"Recorded weight"}).getAttribute("aria-sort"),"ascending");
    }
    const dimensions=await page.evaluate(()=>({inner:innerWidth,scroll:document.documentElement.scrollWidth,min:Math.min(...[...document.querySelectorAll("main p,main span,main dt,main dd,main td,main button,main select")].filter(el=>el.getClientRects().length&&el.textContent.trim()).map(el=>parseFloat(getComputedStyle(el).fontSize)))}));
    assert.ok(dimensions.scroll<=dimensions.inner+1,JSON.stringify(dimensions));
    assert.ok(dimensions.min>=12,JSON.stringify(dimensions));
    await page.getByRole("button",{name:"Next",exact:true}).click();
    await page.getByText("Showing 51–51 of 51 matching records").waitFor();
    assert.equal(await page.getByRole("button",{name:"Next",exact:true}).isDisabled(),true);
    await page.getByRole("button",{name:"Tracking fixture"}).click();
    await page.getByText("Shipment tracking (50 of 51)").waitFor();
    const target=page.getByRole("button",{name:/FIXTURE-LR-2-ABCDEFGHIJKLMNOPQRSTUVWXYZ/});
    await target.click();
    const title=page.getByRole("heading",{name:/FIXTURE-LR-2-ABCDEFGHIJKLMNOPQRSTUVWXYZ/});
    await title.waitFor();
    if(width<1280)assert.equal(await title.evaluate(el=>document.activeElement===el),true,"mobile detail receives focus");
    const trackWidth=await page.evaluate(()=>({inner:innerWidth,scroll:document.documentElement.scrollWidth}));
    assert.ok(trackWidth.scroll<=trackWidth.inner+1,JSON.stringify(trackWidth));
    await page.close();
    cases++;
  }

  console.log("Testing booking review.");
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(10000);
  await page.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
  await page.goto(origin);
  await page.getByText("Showing 1–50 of 51 matching records").waitFor();
  const opener=page.getByRole("button",{name:"Open booking fixture"});
  await opener.click();
  const dlg=page.getByRole("dialog",{name:"Book shipment"});
  await dlg.waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute("role")==="dialog");
  const close=dlg.getByRole("button",{name:"Close shipment booking"});
  await page.keyboard.press("Tab");assert.equal(await close.evaluate(el=>document.activeElement===el),true);
  await opener.evaluate(el=>el.focus());assert.equal(await dlg.evaluate(el=>document.activeElement===el),true,"focus cannot escape modal");
  // Fill the actual form fields with synthetic strings and a tiny synthetic document.
  await dlg.getByLabel("Consignor name").fill("Fixture consignor");
  await dlg.getByLabel("Consignee name").fill("Fixture consignee");
  for(const title of ["Consignor address","Consignee address"]){
    const region=dlg.locator("section").filter({has:page.getByRole("heading",{name:title,exact:true})});
    await region.getByLabel("Complete address").fill("Fixture address 1");
    await region.getByLabel("City").fill("Delhi");
    await region.getByLabel("State").fill("Delhi");
    await region.getByLabel("Pincode").fill("110001");
    await region.getByLabel("Phone").fill("1234567890");
  }
  await dlg.getByLabel("Origin",{exact:true}).fill("Delhi");
  await dlg.getByLabel("Destination",{exact:true}).fill("Pune");
  await dlg.getByLabel("What are you shipping?").fill("Fixture goods");
  await dlg.getByLabel("Total weight").fill("20");
  await dlg.getByLabel("Shipment value").fill("1500");
  await dlg.getByLabel("Invoice reference").fill("SYNTHETIC-001");
  await dlg.locator('input[type=file]').setInputFiles({name:"fixture.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-synthetic")});
  for(const field of ["length","width","height"])await dlg.locator("#"+field+"-0").fill("15");
  await dlg.getByRole("button",{name:"Review booking"}).click();
  const review=dlg.getByRole("region",{name:"Review booking"});
  await review.waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-labelledby")==="booking-review-title");
  assert.ok((await review.innerText()).includes("Staff credit booking"));
  assert.ok((await review.innerText()).includes("₹472.00"));
  assert.equal(await dlg.getByLabel("Consignor name").isDisabled(),true);
  assert.ok((await dlg.getByRole("button",{name:"Confirm credit booking"}).boundingBox()).height>=44);
  await dlg.getByRole("button",{name:"Back to edit"}).click();
  assert.equal(await dlg.getByLabel("Consignor name").evaluate(el=>el===document.activeElement),true);
  assert.equal(await dlg.getByLabel("Invoice reference").inputValue(),"SYNTHETIC-001");
  await dlg.getByRole("button",{name:"Review booking"}).click();
  await review.waitFor();
  await page.keyboard.press("Escape");await dlg.waitFor({state:"hidden"});
  assert.equal(await opener.evaluate(el=>document.activeElement===el),true);
  assert.deepEqual(await page.evaluate(()=>window.__submitted),[],"review/Escape never books");
  await page.close();
  console.log(`Actual Chromium: ${cases} responsive view/theme cases, card/table sorting/pagination, readable functional text, no viewport overflow, full tracking references/mobile focus, real staff-credit quote review and back/Escape focus restoration; no booking submitted.`);
}finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
