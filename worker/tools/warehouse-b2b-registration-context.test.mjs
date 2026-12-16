import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const source = new URL("../src/index.ts", import.meta.url);
const bundled = await build({
  stdin: { contents: await readFile(source, "utf8") + `
    delhiveryB2bBearer = async (_env, credential) =>
      JSON.parse(credential).jwt ?? null;
    export { delhiveryWarehouseProviderContext };
  `, resolveDir: fileURLToPath(new URL(".", source)), loader: "ts" },
  write: false, bundle: true, platform: "node", format: "esm",
});
const { delhiveryWarehouseProviderContext } = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64")
);
function fixture({ name = "PSSCHANDIGARHCARGO6 B2BC", credential, account = true } = {}) {
  return {
    DB: { prepare: () => ({ bind: (...args) => ({ first: async () => {
      assert.deepEqual(args, ["fixture-client", "fixture-account", "fixture-client", "fixture-client"]);
      return account ? { id: "fixture-account", account_name: name, credential_secret_name: "FIXTURE_ACCOUNT_CREDENTIAL" } : null;
    } }) }) },
    FIXTURE_ACCOUNT_CREDENTIAL: credential === undefined ? undefined : JSON.stringify(credential),
    DELHIVERY_API_TOKEN: "synthetic-other-account-legacy-token",
  };
}
const getContext = (env) => delhiveryWarehouseProviderContext(env, "fixture-client", "fixture-account", "fixture-request", 100);

test("Chandigarh 6 CFT B2B JWT can register warehouses without a legacy token", async () => {
  const r = await getContext(fixture({credential:{ jwt:"synthetic-b2b-session" }}));
  assert.equal(r.ok,true);
  assert.equal(r.token,"synthetic-b2b-session");
  assert.equal(r.warehouseApiToken,null, "another account's legacy token must not be reused");
});
test("the matching account-specific legacy fallback remains available", async () => {
  const r = await getContext(fixture({credential:{ jwt:"synthetic-b2b-session", warehouse_api_token:"synthetic-scoped-legacy" }}));
  assert.equal(r.ok,true);
  assert.equal(r.warehouseApiToken,"synthetic-scoped-legacy");
});
test("a missing or rejected B2B login and a non-assigned account stay blocked", async () => {
  for (const environment of [fixture(), fixture({credential:{token:"legacy-without-b2b-login"}}), fixture({credential:{jwt:"synthetic-b2b-session"},account:false})]) {
    assert.equal((await getContext(environment)).ok,false);
  }
});
