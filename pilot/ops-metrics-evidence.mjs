import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MAX_INPUT_BYTES = 16_384;
const isCount = n => Number.isSafeInteger(n) && n >= 0;
const isP95 = n => n === null || (Number.isFinite(n) && n > 0);
const required = ["window_start_utc","window_end_utc","deployment_version","http_requests","http_5xx","worker_exceptions","p95_http_ms"];
const timestamp = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value));

function readWindow(data) {
  if (typeof data !== "object" || data === null || Array.isArray(data)
    || Object.keys(data).length !== required.length || !required.every(k => Object.hasOwn(data,k))
    || !timestamp(data.window_start_utc) || !timestamp(data.window_end_utc)
    || Date.parse(data.window_end_utc) <= Date.parse(data.window_start_utc)
    || typeof data.deployment_version !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(data.deployment_version)
    || !isCount(data.http_requests) || !isCount(data.http_5xx) || !isCount(data.worker_exceptions)
    || data.http_5xx > data.http_requests || !isP95(data.p95_http_ms)
    || (data.http_requests === 0 && (data.http_5xx !== 0 || data.p95_http_ms !== null))) {
    throw new Error("Invalid aggregate evidence; use only the documented fields");
  }
  return data;
}

export function evaluateMetrics(current, baseline = null) {
  const c = readWindow(current);
  const b = baseline === null ? null : readWindow(baseline);
  const minSamples = 50;
  // A small sample can still contain an incident, but isn't sufficient for p95 comparisons.
  const comparable = b !== null && Date.parse(b.window_end_utc) <= Date.parse(c.window_start_utc)
    && Date.parse(b.window_end_utc) - Date.parse(b.window_start_utc) === Date.parse(c.window_end_utc) - Date.parse(c.window_start_utc)
    && c.http_requests >= minSamples && b.http_requests >= minSamples
    && c.p95_http_ms !== null && b.p95_http_ms !== null;
  const reasons = [];
  if (c.http_5xx > 0) reasons.push("http_5xx_observed");
  if (c.worker_exceptions > 0) reasons.push("worker_exception_observed");
  if (comparable && c.p95_http_ms >= b.p95_http_ms * 2) reasons.push("p95_at_least_double_baseline");
  return {
    window_start_utc:c.window_start_utc,
    window_end_utc:c.window_end_utc,
    deployment_version:c.deployment_version,
    http_requests:c.http_requests,
    http_5xx:c.http_5xx,
    http_5xx_percent:c.http_requests === 0 ? null : Number((c.http_5xx / c.http_requests * 100).toFixed(3)),
    worker_exceptions:c.worker_exceptions,
    p95_http_ms:c.p95_http_ms,
    p95_comparison: comparable ? "comparable_window" : "insufficient_comparable_data",
    triage: reasons.length > 0 ? "investigate" : c.http_requests < minSamples || c.p95_http_ms === null ? "insufficient_sample" : "no_signal_in_observed_window",
    reasons,
  };
}

function fromFile(path) {
  if (statSync(path).size > MAX_INPUT_BYTES) throw new Error("Aggregate evidence file too large");
  return JSON.parse(readFileSync(path,"utf8"));
}
function main() {
  try {
    if (process.argv.length !== 3 && process.argv.length !== 4) throw new Error("Usage: node pilot/ops-metrics-evidence.mjs current.json [baseline.json]");
    const result = evaluateMetrics(fromFile(process.argv[2]), process.argv[3] ? fromFile(process.argv[3]) : null);
    console.log(JSON.stringify(result,null,2));
    if (result.triage === "investigate") process.exitCode = 1;
  } catch {
    console.error("Could not evaluate aggregate evidence. Supply the allowed aggregate fields only; no raw logs or customer data.");
    process.exitCode = 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
