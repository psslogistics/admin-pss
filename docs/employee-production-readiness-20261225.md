# Employee panel: 32 production-readiness prompts (25 Dec 2026)

Exact production parent: `9d854a255bef94c110cec151135c438b8fe0657f`. This is an isolated frontend-only candidate, not a deployment. No Worker, pricing, account, wallet, booking, auth-cookie configuration, database, credential, DNS, or paid service changes.

| # | Prompt | Evidence and disposition |
|---:|---|---|
| 1 | Redis caching | Native alternative implemented: bounded 15-second permit-scoped, session-token-specific provider-capability cache, equivalent concurrent GET coalescing. Authorization, client and financial snapshots never persist. Clear on writes, logout and actor change; old GETs cannot repopulate invalidated cache. No Redis subscription. |
| 2 | Debounce search | Existing tracking/shipments 300 ms server debounce retained and fixed to keep focus, not expose stale rows or reset pagination for unchanged normalized input. New 150 ms global search debounce and prebuilt index while open. |
| 3 | Lazy-load images | No offscreen operation photos; Next Image reserves the above-fold logo dimensions and prioritizes it. Login background is critical and intentionally eager. |
| 4 | WebP | Existing 1536×1024 hero converted from 1,977,615 bytes PNG to 156,700 bytes WebP, 92.1% reduction; mean pixel absolute error 1.96/255, PSNR 37.77 dB. Same framing/dimensions, static middleware exclusion. Original kept. |
| 5 | Paginate API | Existing 50-row tracking/shipments plus bounded finance/task/ticket/notification paging. Added strict scoped page checks (offset, limit, duplicate IDs, next, total, has_more, foreign rows). |
| 6 | Fix N+1 | Existing Worker dashboard batch and page tracking-event batch, parallel independent Supabase reads and route-dependent collections. New request coalescing/index reuse removes redundant client work without caching tenant records. Worker SQL query audit separate. |
| 7 | Brotli | Managed Vercel/CDN compression; no duplicate app-side service. Production encoding not measured in this local candidate. |
| 8 | Skeleton loaders | Added stable bootstrap/register/tracking skeletons and accessible status, supplementing existing Next route skeletons. |
| 9 | Optimistic UI | Confirmed writes only for credit booking, payment, pickup, permission, invoice and carrier state. Existing server-confirmed UI updates preserved. New strict ok:true envelope rejects 2xx HTML or false acknowledgments. |
| 10 | CLS | Fixed input unmount/focus loss and stable pending layout; preserved image dimensions, min-height, logo boxes. No browser CLS metric claimed. |
| 11 | Responsive | Existing responsive grid, nav, wide table scroll, touch targets; added responsive skeletons, retry wrapping. |
| 12 | Empty states | Tracking/loading/error distinct; malformed/foreign pages are not empty results; retry available; clipboard/label/carrier action failure retains confirmed details. |
| 13 | Transitions | Existing subtle CSS transitions preserved; honor reduced-motion for application-wide nonessential CSS animations/transitions, with text status. |
| 14 | Argon2id | Supabase-hosted Auth owns managed password hashing; no browser hashing/storage or unsupported custom credential migration. |
| 15 | Server API keys | Existing server-only Supabase admin import; browser publishable key only. Prevent Authorization override, reject external request destination, same actor on refreshed token. |
| 16 | RBAC | Existing server route/Worker permissions, scope/host guards. Added trusted layout actor bind, layout remount on user change, all global search types gated, profile nav gated, logout invalidates in-flight requests. |
| 17 | SQL injection | Frontend URLSearchParams/encoded IDs, no added SQL. Worker/Supabase DB-side auditing separate. |
| 18 | Rate limiting | Server/Worker feature; client debounce/dedupe reduces avoidable calls. No client-only security claim. |
| 19 | Secure cookies | Existing unique workspace cookie __Host-pss-employee-auth secure true, SameSite=Lax, path=/, no Domain; shared browser/SSR explicitly derive Secure from HTTPS. SSR applies SDK cache headers. Existing shared-domain compatibility preserved; unique DNS/TLS separate. |
| 20 | Horizontal scaling | Managed Vercel/Cloudflare, no new servers. Backend capacity evidence separate. |
| 21 | Job queue | Worker/ops concern; no browser persistent jobs or paid queue. |
| 22 | Stateless servers | Existing stateless Next UI and Worker/Supabase auth; cache is rebuildable optional browser state. |
| 23 | Load balancing | Managed platform, no added balancing service. |
| 24 | Circuit breakers | Backend carrier resilience separate; UI shows confirmed stored results and honest errors. |
| 25 | Idempotency | Existing operation keys kept. Preserve same key and caller metadata across one same-actor 401 retry; reject cross-actor retry, malformed success and external endpoint. |
| 26 | Backups | Real authorized DB/R2/Auth recovery remains operational gate, not solved by frontend. |
| 27 | Structured logs | Worker responsibility; existing frontend safe category and request ID retained. No secrets or raw records logged. |
| 28 | OpenTelemetry | Backend/platform observability workstream; no browser telemetry/paid vendor. |
| 29 | Timeouts | 15 s GET, 45 s mutations/provider refresh/label, AbortController and caller cancellation; unknown write outcome must be checked before retry. |
| 30 | Integration tests | 11/11 new regression tests, actual rendered UI rehearsal, 45/45 prior Employee cases, 7/7 tracking and 7/7 permission contracts, 40/40 Next Webpack production routes and strict TypeScript, actual isolated Next HTTP workspace/auth/PKCE/cookie acceptance. |
| 31 | Rollbacks | Ops/CI workstream. Separate exact-base local commit, no production change; candidate reversible. |
| 32 | p95 | Worker/platform telemetry audit; no invented frontend metric. |

## Reproduce locally

- `node --experimental-strip-types --test tests/employee-production-readiness.test.mjs`
- `PSS_UI_TEST_DEPS=<isolated jsdom installation> node tests/employee-production-readiness-ui.mjs`
- Existing non-HTTP Employee tests; `npm run test:tracking-refresh`, `npm run test:permission-parity`.
- Build with matching dependency tree, synthetic localhost auth/API URLs and synthetic keys using `npm run build -- --webpack`. Windows local dependency junction prevents default Turbopack resolving Next; use the same validated webpack build approach as prior candidate.
- `node --experimental-strip-types --test worker/tools/employee-workspace-next-http.test.mjs` after synthetic loopback build.

Actual rendered UI checks: 50/1 pagination, one debounced search, input focus survives loading, no stale/false-empty data, strict scope rejection, retry and truthful clipboard failure while retaining verified shipment details.

No production performance metric beyond directly measured image-byte savings, no third-party/courier live test, no formal receiving/Finance acceptance claimed.


Selective ESLint still flags four pre-existing hook rules for synchronous setState in existing tracking/shipments/provider effects; the manifest/build TypeScript and executable tests pass. No disabled linter rule or auth behavior change is introduced.
