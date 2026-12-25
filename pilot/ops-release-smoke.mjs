import { pathToFileURL } from "node:url";
const productionBase = "https://pss-api.psslogisticsadmin.workers.dev";

// No mutation, bearer token, cookie, carrier call, or workload injection.
export async function smoke({ base = productionBase, fetchImpl = fetch, signal = () => AbortSignal.timeout(5_000) } = {}) {
  const options = () => ({ method: "GET", redirect: "error", cache: "no-store", headers: { Accept: "application/json" }, signal: signal() });
  const health = await fetchImpl(`${base}/health`, options());
  if (health.status !== 200 || !health.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error("Worker health HTTP or media type mismatch");
  const data = await health.json();
  if (data?.ok !== true || data?.environment !== "production") throw new Error("Worker health response mismatch");
  const anonymous = await fetchImpl(`${base}/v1/me`, options());
  if (anonymous.status !== 401) throw new Error("Unauthenticated account request was not denied");
}

async function main() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await smoke();
      console.log("Worker smoke passed: public health and anonymous access denial. Check the deployment version separately.");
      return;
    } catch {
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 5_000));
    }
  }
  console.error("Worker smoke failed; investigate the exact version and migration state. No automatic database or Worker rollback.");
  process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
