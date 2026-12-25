import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const full=process.argv.includes("--with-panels");
if (process.argv.slice(2).some((arg)=>arg!=="--with-panels")) {console.error("Usage: node pilot/run.mjs [--with-panels]");process.exit(2);}
const root=fileURLToPath(new URL("../",import.meta.url));
const master=fileURLToPath(new URL("../../master-pss/",import.meta.url));
const client=fileURLToPath(new URL("../../client-pss/",import.meta.url));
if(full && ![root,master,client].every((dir)=>existsSync(join(dir,"node_modules")))) {
  console.error("Install dependencies in sibling admin-pss, master-pss, and client-pss checkouts before using --with-panels.");
  process.exit(2);
}
const tasks=[
  [root,"pilot/check-pilot-config.mjs","--self-test"],
  [root,"pilot/pilot-runtime-recovery.mjs"],
  [root,"--test","worker/tools/ticket-sla-sweep.test.mjs"],
  [root,"--test","worker/tools/kyc-test-identity.test.mjs","worker/tools/provider-test-double.test.mjs","worker/tools/staging-flow-contract.test.mjs"],
  [root,"--test","worker/tools/staging-rate-card-http.test.mjs"],
  [root,"worker/tools/employee-rate-card-publish-contract.mjs"],
  [root,"worker/tools/employee-permission-parity-contract.mjs"],
  [root,"worker/tools/test-data-visibility-acceptance.mjs"],
  [root,"worker/tools/billing-contract-acceptance.mjs"],
];
if(full) tasks.push([master,"tools/rate-card-import-acceptance.mjs"],[root,"--test","worker/tools/booking-oda-invoice.test.mjs"],[root,"--test","pilot/staging-console-http.test.mjs"]);
for(const [cwd,...args] of tasks){
  const result=spawnSync(process.execPath,["--experimental-strip-types",...args],{cwd,stdio:"inherit"});
  if(result.error) throw result.error;
  if(result.status!==0) process.exit(result.status??1);
}
console.log(full?"Full local PSS pilot checks passed. No hosted sign-off implied.":"Local PSS Worker checks passed. Use --with-panels for the cross-panel suite.");
