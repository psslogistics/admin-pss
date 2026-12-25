# Employee second production-readiness checklist – 26 Dec 2026 (local time)

Exact parent: `524a4bf55aa9fedbd70f2bea8add639290e9f92e`. Isolated Employee frontend candidate only. No Worker, DNS, live tariff, permission grant, API key, financial/booking action, production data, auth configuration or hosted staging changes.

| # | Reel prompt | Employee frontend conclusion |
|---:|---|---|
| 1 | CDN | Existing Vercel/Next CDN architecture and hashed static chunks; prior hero optimized WebP; local HTTP checks immutable chunk caching. Hosting/CDN is managed, no paid external CDN or live DNS change. |
| 2 | Database indexes | Database/Worker audit owns index/query plan changes. No new table or schema required by frontend. |
| 3 | Split code by page | Existing Next routes already split. The workspace page previously statically imported the notification register for every task/profile/settings/support screen; now dynamically imports it with a proper loading state. Production build loadable manifest confirms standalone 4,784-byte notification chunk. |
| 4 | Connection pooling | Existing Employee frontend uses managed Supabase REST/Auth and Worker APIs, not raw Postgres connections. Database implementation and limits are separate. |
| 5 | Dark mode | Static pre-paint initializer, safe storage access, persistent explicit Light/Dark, device theme fallback/reset, cross-tab and system event support, deterministic initial markup, native control color scheme. No sensitive data in storage; preference only. |
| 6 | Toast messages | Typed, dismissible, accessible confirmation/error/info toast for tasks, settings, profile, created support ticket, and filter reset. No false-green error or auto-dismiss for operational outcomes; reply remains actionable inline. |
| 7 | Clear form errors | Trim/validate task title; visible linked error summaries, persistent ticket labels; profile form duplicate-submit lock and exact confirmed response. A Supabase RLS-filtered zero-row update formerly could report success; now verifies same actor + returned id + values. Retains draft on failure. |
| 8 | Undo | One-step reset/undo for current shipment search/client/status/sort filters only, in memory. New edits or changed actor/assignment invalidate undo. Only GET requests; no shipment, invoice, wallet, task or carrier reversal. |
| 9 | Two-factor login | Auth-specific separate workstream; no change to existing login/session credential flow or requirement in this frontend batch. |
| 10 | Row-level security | Existing policy and Worker gates remain; frontend pins profile update to trusted workspace actor and requires exact returned row, including zero-row RLS denial. No RLS policy grant or schema change in this candidate. |
| 11 | Webhook signatures | Worker/provider responsibility, not browser verification. No secret exposed or signature weakened. |
| 12 | Updated dependencies | Package/lockfiles unchanged from exact tested integrated release; no new runtime dependency. Audit status belongs to CI/backend check; no unnecessary version churn. |
| 13 | Error tracking | Existing server/Worker request ID/log architecture; Employee route/global error boundaries log and display only bounded, opaque Next digest (no stack, exception or raw payload); recovery Home is same-origin and does not leave unique workspace. No third-party logging account or telemetry payload. |
| 14 | Feature flags | Existing Worker provider capability/server gates remain authoritative. No browser flag can enable protected carrier functionality, and none added without a new feature requirement. |
| 15 | Health checks | Existing Worker health and provider-health scope owned by backend. Local Next HTTP sign-in/static asset checks verify Employee frontend, not live production health or external acceptance. |
| 16 | Staging site | Local private clone, synthetic loopback build/services and synthetic rendered fixtures, no hosted site or live data. |

## Verification

- `node --experimental-strip-types --test tests/employee-second-readiness.test.mjs`: 4/4, including actual pinned Supabase JS synthetic update/RLS response and exact returned profile row checks.
- `node --experimental-strip-types tests/employee-second-readiness-ui.mjs` with existing isolated `PSS_UI_TEST_DEPS`: actual Employee theme and WorkspacePage form/feedback rehearsal, including unavailable localStorage, dark preference before body, OS/cross-tab events, denied and confirmed outcomes, locked duplicate profile submission, whitespace-only task validation and linked ticket labels.
- `node tests/employee-production-readiness-ui.mjs` with the same fixture dependency directory: actual Employee shipment/tracking page, including scope, paging, debouncing, safe retry, retained input focus and confirmed clipboard failure; new local-only reset and Undo.
- 61/61 combined Employee unit/regression tests, 7/7 tracking, 7/7 permission parity, 9/9 task and 6/6 profile checks, production 40/40 webpack route build and TypeScript. Existing synthetic Next HTTP workspace/auth/PKCE fixture passed; new `tests/employee-theme-next-http.mjs` verifies pre-paint initializer, static chunk immutable response and hero after a synthetic loopback build.
- Prior list-effect cleanup removes redundant synchronous state resets (request keys now drive pending state) and remounts tracking state only when requested shipment URL changes. Task reminder date uses a minute-clock state, not an impure Date.now() calculation during render. Existing provider loading-state effect intentionally retained (one pre-existing selective lint violation).

This checklist does not assert real provider acceptance, full backup restore, client/Finance/receiving-team handover, production CDN measurements, or MFA deployment.
