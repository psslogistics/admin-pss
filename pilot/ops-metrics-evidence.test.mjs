import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateMetrics } from "./ops-metrics-evidence.mjs";
const base={window_start_utc:"2026-12-25T15:00:00Z",window_end_utc:"2026-12-25T16:00:00Z",deployment_version:"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",http_requests:100,http_5xx:0,worker_exceptions:0,p95_http_ms:400};
const current={...base,window_start_utc:"2026-12-25T16:00:00Z",window_end_utc:"2026-12-25T17:00:00Z"};
test("aggregate read, no signal not a blanket health claim", () => {
  const r=evaluateMetrics(current,base);
  assert.equal(r.triage,"no_signal_in_observed_window");
  assert.equal(r.p95_comparison,"comparable_window");
});
test("any observed server exception or 5xx triggers review, even small samples", () => {
  const r=evaluateMetrics({...current,http_requests:2,http_5xx:1,worker_exceptions:1},base);
  assert.equal(r.triage,"investigate");
  assert.equal(r.http_5xx_percent,50);
  assert.deepEqual(r.reasons,["http_5xx_observed","worker_exception_observed"]);
});
test("doubling p95 on comparable windows triggers review", () => {
  const r=evaluateMetrics({...current,p95_http_ms:800},base);
  assert.equal(r.triage,"investigate");
  assert.deepEqual(r.reasons,["p95_at_least_double_baseline"]);
});
test("no false p95 estimate from p99, tiny sample or absent data", () => {
  assert.equal(evaluateMetrics({...current,p95_http_ms:null},base).triage,"insufficient_sample");
  assert.equal(evaluateMetrics({...current,p95_http_ms:800,http_requests:1},base).p95_comparison,"insufficient_comparable_data");
  assert.equal(evaluateMetrics({...current,http_requests:0,p95_http_ms:null}).http_5xx_percent,null);
  assert.throws(() => evaluateMetrics({...current,p99_http_ms:900}),/Invalid aggregate/);
});
test("different or overlapping window duration not considered comparable", () => {
  assert.equal(evaluateMetrics({...current,window_start_utc:"2026-12-25T16:30:00Z"},base).p95_comparison,"insufficient_comparable_data");
  assert.equal(evaluateMetrics({...current,window_start_utc:"2026-12-25T15:30:00Z",window_end_utc:"2026-12-25T16:30:00Z"},base).p95_comparison,"insufficient_comparable_data");
});
test("strict fields reject raw log payload, invalid counts, bad version and missing percentiles", () => {
  for (const data of [{...current,user:"should-never-ingest"}, {...current,http_5xx:101}, {...current,http_requests:-1}, {...current,p95_http_ms:Infinity}, {...current,deployment_version:"invalid"}, {...current,window_start_utc:"not date"}]) assert.throws(() => evaluateMetrics(data),/Invalid aggregate/);
});
