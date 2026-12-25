# Production-readiness operations checklist

Candidate reviewed against Admin/Worker commit 9d854a255bef94c110cec151135c438b8fe0657f (Dec 25, 2026), Client commit 2f7113a802c78edf5ae7517f8a762c5609689e85 and Master commit 84fb5f306d924da45481af43ab831036edf1d936. The live release at review time was Worker e75da7a5-d462-4f08-abee-5265177f353e, with CI 51803221290 and all three matching Vercel deployments reported successful. The changes in this candidate are local only. They do not move data, incur additional service subscriptions, expose secrets, or change real carrier jobs.

## Operations interpretation of the 32 prompts

This is the operations portion of the checklist; the Client, Employee, Master and Worker source owners review the remaining screen and request-specific items separately. Existing features are not implemented twice. "Prepared" means isolated code/test evidence, not live acceptance.

| Prompt | Evidence and decision |
|---|---|
| 1 Redis caching | No new Redis service. Cloudflare KV already used for provider token caching, with a D1 source of truth. Other caching must be scoped, bounded, invalidated and no-store for sensitive data. Cached provider tokens are not a cache of all requests; Worker reviewers verify further candidates. |
| 5 Pagination | The current Worker has bounded register pages, but not every possible query is proven optimal. Review query plans and actual bounded loading rather than shifting entire data sets into the browser. |
| 6 N+1 | Existing query indexes and batch changes are retained; confirm specific expensive queries with local synthetic fixtures. No blanket claim about every endpoint or D1 production query plan. |
| 7 Brotli | Managed by Vercel CDN, confirmed HTTP 200 / Content-Encoding: br for the three public sign-in responses in this review. See https://vercel.com/docs/how-vercel-cdn-works/compression. Do not double-compress or cache private authenticated API responses. Worker JSON/edge handling should be measured separately before claiming universal Brotli support. |
| 14 Argon2id | Supabase manages account authentication (bcrypt with a salt for native password storage; imported hashes can support Argon2). Do not create a competing password table, double-hash, or rotate existing users/keys merely to change algorithms. See https://supabase.com/docs/guides/auth/password-security. The forced password-rotation/recovery issue remains a distinct security-owner/isolated Auth pilot gate. Do not claim native Argon2id. |
| 15 Server-side keys | CI secrets scoped only to remote steps; no credential in smoke or synthetic tests. Public publishable Supabase key is intentionally not a server secret. Existing server-only carrier and service keys must not be exported or changed for this checklist. |
| 16 RBAC | Existing Employee permission catalogue, role contracts and real assigned-client signed-in checks; synthetic malicious-scope tests remain in CI. Direct Auth RPC and forced recovery require separate verified security approval before remediation. |
| 17 SQL injection | Existing D1 prepared statements and bound values; dynamic SQL identifier choices require source-level review, not a blanket assurance. No new SQL or migration in this candidate. |
| 18 Rate limiting | Atomic D1 rate admission and route inventory are exercised in local tests; previous deployment verified 257-attempt synthetic contention. Do not load-test current real users. |
| 19 Secure cookies | Existing `__Host-` policy/recovery marker and cross-host security tests. HTTPS/TLS proof needed before enabling employee workspace links, and signing in remains host-scoped. No widening domains or disabling TLS. |
| 20 Horizontal scaling | Cloudflare Worker / Vercel execution is managed; no manually created worker fleet. D1 backpressure, database quotas, provider throughput and latency remain limiting factors. No claim of infinite scalability. |
| 21 Heavy-work queue | Existing five-minute cron and D1 provider booking retry queue: 20261015 migration; bounded pending candidates (10), retry timestamps, provider reference reconciliation, support SLA, shipment maintenance and report occurrence tracking. Do not replace with paid new service absent measured need; distinguish worker state from actual carrier delivery. |
| 22 Stateless servers | Durable business records in D1/Supabase/R2; transient token cache in KV. Per-isolate caches may not be correctness or financial authorities. Existing code must not rely on process memory for durable idempotency or permissions. |
| 23 Load balancing | Vercel/Cloudflare managed routing, not a customer-controlled load balancer. No DNS/root domain changes. Monitor regional errors and throughput rather than duplicating edge load balancing. |
| 24 Circuit breaker | Worker owner is reviewing per-provider resilience and safe handling of ambiguous writes. Existing bounded retries and provider status flags are not a blanket circuit breaker guarantee; never auto-retry a carrier mutation when acceptance is unknown. |
| 25 Idempotency | Existing client/endpoint/request-hash scoped keys, document claims and support retry regression suites. CI retains concurrent synthetic tests and request-replay checks. Do not bind idempotency to a caller-uncontrolled unscoped key. |
| 26 Automated backups | A real private-document restoration drill in `pilot/pilot-runtime-recovery.mjs` is already automated in credential-free CI, with separate disposable D1/R2 instances and exact document hash. This is **not** a production backup. Provider D1 Time Travel (30-day window observed Dec 23) is not a separate matching backup of R2 or Supabase Auth. Need owner-approved encrypted production backup, retention, matching invoice/PDF, isolated destination, restoration proof and explicit backup owner before scheduling exports. See checklist below. |
| 27 Structured logging | Worker emits JSON events/job states/timing, and generic internal-error redaction contract is in CI. Older provider exception paths require source review; no raw logs or secret-bearing request payloads in evidence. Cloudflare observability is enabled, sampling 1.0 in checked-in configuration; watch future cost, avoid increasing sampling. |
| 28 OpenTelemetry tracing | Provider request IDs, cloud-native observability, request timing and cron telemetry are current low-cost equivalents for correlation. No full end-to-end OpenTelemetry exporter or tracing proof; do not enable third-party export of customer/carrier metadata or buy a tracing subscription. |
| 29 API timeouts | Existing bounded provider calls use AbortController/AbortSignal, Trackon bounded timeout and email authorization timeout; Worker owner reviews omitted cases. Do not introduce retries that can duplicate money or shipment operations. |
| 30 Integration tests | Local staging pilot plus Worker/route tests are already in CI. Candidate adds first-receipt dispute-window tests to the permanent deploy/PR workflow and tests for new operations guards. Actual named client/carrier acceptance still required. |
| 31 Automated rollbacks | Candidate serializes releases, rechecks current Worker-path identity before each remote mutation and runs post-deploy smoke. Local source rollback rehearsal verifies exact prior Git tree (including binary changes). Actual code rollback requires explicit owner approval and migration compatibility check; no automated database rewind or blindly redeploying old code. |
| 32 p95 latency monitoring | Cloudflare dashboard built-in metrics and per-booking duration; aggregate-only local evaluator prepared for comparably sampled p95 windows, 5xx and exceptions. The Dec 25 22:13 IST observation was 107 invocations, 95 HTTP, zero 5xx/exceptions and 3.04 s **p99**; no p95 was recorded, do not fabricate one from p99. No raw payload exports, new external metrics service or production stress test. |

UI tasks 2–4 and 8–13 (debounce, lazy images, WebP, skeletons, safe optimistic UI, layout shifts, responsive screens, empty states and transition/reduced-motion) belong to the individual panel reviewers. Financial and parcel creation screens must never display successful optimistic mutation before authoritative confirmation.

## Release control

1. Verify exact commit and tree, CI on synthetic data, dependency audit, and any migrations. Obtain authorization for the actual release version and deployment scope.
2. The Worker workflow uses a single concurrency group with running jobs **not** cancelled. Before the invoice-reference metadata repair, D1 migration command and Worker release, it reads current master through a read-only GitHub token. Exact release head or positively verified equivalent deployment-trigger paths can proceed; a truncated/missing/invalid Git tree fails closed. A newer differing Worker tree causes a pre-mutation run to skip, and a change after potentially applying metadata repair or migration causes failure and operator review, not green success. Frontend-only commits with identical Worker-trigger paths don't suppress a pending Worker release. Serialization reduces race conditions; it cannot eliminate a branch update between the final read and an atomic remote command, and no separate manually run production deploy is supported concurrently.
3. Run public smoke after deploy (max three attempts, two small GETs each, no credentials). Expect `/health` JSON with `ok: true, environment: production` and unauthorized `GET /v1/me` denied with HTTP 401. Failed smoke fails the run, but doesn't undo migrations or trigger remote rollback. Check exact Cloudflare deployment version separately; HTTP success is not proof of the version or all user flows.
4. Also check Vercel deployment SHAs and signed-in role/tenant boundaries. Keep report delivery, carrier (Trackon) activation, external backup restore and DNS/TLS individually gated. No test invoice, payment or live shipment unless separately authorized.
5. Record UTC timestamps, exact source trees, CI run, version, migration state, public HTTP results, signed-in acceptance, and observed metric windows.

## Source-only rollback rehearsal

On an authorized local checkout, run:

```sh
node pilot/ops-rollback-rehearsal.mjs /path/to/admin-pss <full-previous-commit> <full-current-commit>
```

The tool clones only the local Git directory, uses a disposable Git index, checks reverse application of the binary diff, and verifies the resulting source tree hash against the prior commit. It does not touch the caller's branch/index or deploy, rewind D1, alter R2, or restore account data. Changed migration paths are flagged; even with no migration change, data/business effects after deployment remain possible.

Rehearsal in this review: previous Admin/Worker 44432c7c8f378af6e7f8729bffe3458d60478b4f and live 9d854a255bef94c110cec151135c438b8fe0657f produced expected and restored tree 6d82decc54d25d467278546fa1b52a0b3cd2fb99, no changed migration paths. This evidence is not approval to deploy the prior version. A real incident response should stop affected actions where explicitly authorized, collect exact version and migration status, choose forward fix or compatible rollback, obtain operator approval, and recheck signed-in operations and metrics. Database rollback must be a separately planned recovery, not coupled to code rollback.

## Aggregate metrics evaluator

Open the approved Cloudflare Worker Metrics view for exact deployment version, HTTP-only duration/5xx and Worker exceptions. Record comparable window lengths, excluding cron from HTTP request counts; no raw logs, shipment identifiers, names, credentials or request bodies. Capture both current and previous comparable aggregate windows if available. Do not infer p95 from p99. Save only this JSON shape on the authorized local computer (synthetic example):

```json
{
  "window_start_utc": "2026-12-25T16:00:00Z",
  "window_end_utc": "2026-12-25T17:00:00Z",
  "deployment_version": "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
  "http_requests": 100,
  "http_5xx": 0,
  "worker_exceptions": 0,
  "p95_http_ms": null
}
```

```sh
node pilot/ops-metrics-evidence.mjs current.json baseline.json
```

Omit baseline file when absent. Exit 1 is a provisional review signal (any observed 5xx/exception or p95 at least double the comparable baseline with 50+ requests per window); exit 2 means invalid evidence. An empty/too-small sample or missing p95 is explicitly insufficient, not zero latency. Equal non-overlapping window lengths are a preliminary comparison only: check traffic mix, provider incidents, region, version and seasonality before attributing a change. No automatic API changes, alerts, external exports, or remediation are performed. Use existing hourly monitoring while obtaining acceptance; agree long-term SLO and receiving owner separately.

## Real backup and cost acceptance

- Identify a named PSS primary and backup operator plus Finance/data owner. Confirm approved private encrypted storage and access/retention schedule for **D1, matching private R2 documents, and separate Supabase Auth/KYC evidence**. Confirm provider-supported export and recovery on the actual subscribed plan; don't assume free backup download availability. Review each subscription's current billing state before adding new jobs.
- Do not run full production exports, in-place Time Travel, object-copy jobs, TLS changes or data pruning without approved scope. They can expose private documents, overwrite live state, consume quota or incur cost. Redact sensitive data; no customer records in CI logs/artifacts. A real restore specimen is one approved finalized invoice and matching private PDF, with an encrypted backup copy, owner-recorded hash, timestamp and isolated readback; Finance and receiving operator sign off. Retain the synthetic recovery test as a prerequisite, not a substitute.
- Current review's R2 dashboard evidence from Dec 25 showed 392.72 MB storage, 31 Class A, 43 Class B and $0 billable. Historical observed data only; no guaranteed hard provider cap or allowance change. Inspect dashboard against actual included quotas, using 75/90/98% as internal watch/alert/critical triage; no unsolicited deletion, paid plan, card submission or binding removal. D1 dashboard has configured-credential-dependent usage monitoring (`worker/src/cloudflare-usage.ts`); "not configured" must not be reported as zero dollars.
- Use the already approved Zoho/PSS verified email provider and explicit sender/recipient gate only after the mail administrator confirms entitlement. Do not open a paid service, change root MX or disclose keys. Keep customer schedules disabled until isolated and internal-recipient test confirmation.

Combined release requirement: these workflows explicitly invoke the Worker resilience and Employee frontend regression test files from the coordinated implementation. Merge the corresponding tested source commits with this candidate before using the new workflow. The ops-only checkout intentionally does not contain those independently developed tests. Do not deploy this intermediate commit on its own.
