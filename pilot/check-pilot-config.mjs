import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const stagingStorage = [
  ["d1_databases", "DB", ["database_id","database_name","preview_database_id"]],
  ["r2_buckets", "FILES", ["bucket_name","preview_bucket_name"]],
  ["kv_namespaces", "DELHIVERY_TOKEN_CACHE", ["id","preview_id"]],
];

export function pilotConfigProblems(candidate, production) {
  const issues = [];
  const bad = (message) => issues.push(message);
  const c = candidate ?? {};
  const vars = c.vars ?? {};
  const prod = production ?? {};
  const prodVars = prod.vars ?? {};
  if (!/^pss-api-(?:staging|pilot)(?:-[a-z0-9]+)*$/.test(c.name ?? "") || c.name === prod.name) bad("Use a dedicated pss-api-staging or pss-api-pilot Worker name");
  if (c.main !== prod.main) bad("Use the existing Worker entry point");
  if (c.env || c.route || c.routes?.length || c.triggers?.crons?.length || c.tail_consumers?.length) bad("Do not attach environment overrides, custom routes, cron triggers, or production log consumers");
  if (vars.ENVIRONMENT !== "staging" || vars.KYC_TEST_MODE !== "true") bad("Set ENVIRONMENT=staging and KYC_TEST_MODE=true");
  for (const key of ["ENABLE_PROVIDER_CALLS","DELHIVERY_ENABLE_SHIPMENT_CREATION","DELHIVERY_ENABLE_PICKUP_CREATION"]) {
    if (vars[key] !== "false") bad("Set " + key + "=false");
  }
  if (vars.DELHIVERY_DEFAULT_ACCOUNT_NAME) bad("Leave the default carrier account empty");
  for (const [key, value] of Object.entries(vars)) {
    if (/(?:_API_KEY|_TOKEN|_SECRET|_PASSWORD|_SERVICE_ROLE_KEY|_CREDENTIALS_JSON|_PEPPER)$/.test(key)) bad("Do not put " + key + " in tracked configuration");
    if (/(?:ENABLE_PROVIDER_CALLS|ENABLE_SHIPMENT_CREATION|ENABLE_PICKUP_CREATION|ENABLE_DELIVERY_CHALLAN)$/.test(key) && value !== "false") bad("Disable " + key);
  }
  let auth;
  try { auth = new URL(vars.SUPABASE_URL); } catch {}
  if (!auth || auth.protocol !== "https:" || !/^[a-z]{20}\.supabase\.co$/.test(auth.hostname) ||
      auth.pathname !== "/" || auth.username || auth.password || auth.port || auth.search || auth.hash ||
      auth.hostname === new URL(prodVars.SUPABASE_URL).hostname) bad("Use a separate hosted Supabase project, not the production endpoint");
  if (!vars.ALLOWED_ORIGINS || !String(vars.ALLOWED_ORIGINS).split(",").every((entry) => {
    try {
      const u = new URL(entry.trim());
      return u.protocol === "https:" && u.origin === entry.trim() &&
        /(?:-|\.)(staging|pilot)(?:[.-]|$)/i.test(u.hostname) &&
        !String(prodVars.ALLOWED_ORIGINS ?? "").split(",").some((v) => v.trim() === u.origin);
    } catch { return false; }
  })) bad("Allow only explicit staging panel HTTPS origins");
  for (const [section,binding,fields] of stagingStorage) {
    const rows = c[section] ?? [];
    if (section === "kv_namespaces" && Array.isArray(rows) && rows.length === 0) continue;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.binding !== binding) {
      bad("Expected exactly one isolated " + binding + " binding"); continue;
    }
    const row = rows[0];
    for (const field of fields) {
      if (field.startsWith("preview_") && row[field] === undefined) continue;
      const value = row[field];
      const reused = (prod[section] ?? []).some((p) => fields.some((f) => String(p[f] ?? "").toLowerCase() === String(value ?? "").toLowerCase()));
      const valid = typeof value === "string" && (
        field.endsWith("_name") ? /^pss-[a-z0-9-]*(?:staging|pilot)[a-z0-9-]*$/.test(value) :
        /^[0-9a-f]{32}$/i.test(value) || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value));
      if (!valid || reused) bad(binding + "." + field + " must identify a separate staging resource");
    }
  }
  return [...new Set(issues)];
}

function readConfig(file) {
  const {config,error} = ts.parseConfigFileTextToJson(file instanceof URL ? file.pathname : file, readFileSync(file,"utf8"));
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText,"\n"));
  return config;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const prod = readConfig(new URL("../worker/wrangler.jsonc",import.meta.url));
  const file = process.argv[2];
  if (file === "--self-test") {
    const fake = {
      name:"pss-api-staging", main:prod.main,
      vars:{ENVIRONMENT:"staging",KYC_TEST_MODE:"true",ENABLE_PROVIDER_CALLS:"false",
        DELHIVERY_ENABLE_SHIPMENT_CREATION:"false",DELHIVERY_ENABLE_PICKUP_CREATION:"false",
        SUPABASE_URL:"https://abcdefghijklmnopqrst.supabase.co",ALLOWED_ORIGINS:"https://pss-client-staging.example.com"},
      d1_databases:[{binding:"DB",database_name:"pss-d1-staging",database_id:"00000000-0000-4000-a000-000000000001"}],
      r2_buckets:[{binding:"FILES",bucket_name:"pss-private-staging"}],
    };
    assert.deepEqual(pilotConfigProblems(fake,prod),[]);
    for (const altered of [
      {...fake,vars:{...fake.vars,ENABLE_PROVIDER_CALLS:"true"}},
      {...fake,vars:{...fake.vars,SUPABASE_URL:prod.vars.SUPABASE_URL}},
      {...fake,vars:{...fake.vars,ALLOWED_ORIGINS:prod.vars.ALLOWED_ORIGINS}},
      {...fake,vars:{...fake.vars,DELHIVERY_API_TOKEN:"not-a-real-token"}},
      {...fake,d1_databases:[{...fake.d1_databases[0],database_id:prod.d1_databases[0].database_id.toUpperCase()}]},
      {...fake,r2_buckets:prod.r2_buckets},
      {...fake,kv_namespaces:prod.kv_namespaces},
      {...fake,route:"client.psslogistics.in/*"},
      {...fake,triggers:{crons:["* * * * *"]}},
      {...fake,env:{production:{vars:{ENVIRONMENT:"production"}}}},
      prod,
      readConfig(new URL("../worker/wrangler.staging.example.jsonc",import.meta.url)),
    ]) assert.ok(pilotConfigProblems(altered,prod).length > 0);
    console.log("Pilot config guard passed: approved fixture and 12 unsafe/incomplete configurations.");
  } else if (!file) {
    console.error("Usage: node tools/check-pilot-config.mjs <isolated-wrangler.jsonc> | --self-test");
    process.exitCode = 2;
  } else {
    const issues = pilotConfigProblems(readConfig(file),prod);
    if (issues.length) {
      console.error("Pilot configuration rejected:\n" + issues.map((issue) => "- " + issue).join("\n"));
      process.exitCode = 1;
    } else {
      console.log("Pilot config passes static checks. Verify the resources, secrets, and accounts independently before any hosted deployment.");
    }
  }
}
