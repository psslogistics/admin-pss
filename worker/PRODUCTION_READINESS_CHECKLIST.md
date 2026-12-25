# Worker production readiness checklist (25 Dec 2026)

Scope: candidate branched from deployed commit 9d854a255bef94c110cec151135c438b8fe0657f. All verification uses synthetic/local fixtures. No production write, provider call, rate-card change, deployment or new paid service.

| Reel item | Worker evidence / disposition |
|---|---|
| 1 Redis cache | Use existing native Workers KV token cache and isolate-local TTL caching; no Redis service. New LRU limits auth (2048), dashboard (256), shipment counts (256), and serviceability (512). Auth cache stores digest + context without raw token; dashboard uses full effective role/scope/revocation fingerprint and serviceability keys include tenant. No correctness dependency on cache hits. |
| 2–4 Search debounce, lazy images, WebP | Panel frontend responsibility. Worker supports existing client-scoped literal search and bounded pages. |
| 5 Pagination | Existing stable, tenant-scoped shipment (50 max), support and notifications (100 max), and integration-register paging. New additive /v1/notifications?view=unread_count returns exact visible unread total without materializing messages; preserves previous response shapes. |
| 6 N+1 queries | Existing shipment tracking events batched over page IDs, one client-name lookup, grouped status counts, parallel page/count queries and targeted indexes (20260920, 20260927, 20261020, 20261031, 202612240001 migrations). New unread aggregate eliminates full-message fetch for badges. No live query performance claim. |
| 7 Compression | Managed platform/static delivery; no manual compression of private responses or already-compressed carrier PDFs/images. No extra billing infrastructure. |
| 8–13 UI/UX | Frontend responsibility; Worker returns explicit empty pages, success/failure and retryable error states. |
| 14 Argon2id | Supabase Auth owns existing password hashes. No user credential migration, hash replacement or password reset. |
| 15 Server-side API keys | Existing credential binding and SHA-256/pepper compatibility preserve issued keys. Client-facing bearer requires active auth context and revocation check; internal cache no raw access tokens. |
| 16 RBAC | Existing system/employee/client/API scopes, explicit revokes, tenant membership, scoped provider policies; exercised by permissions/security/employee fixtures. Cache cannot share across API credentials, roles, permissions or revocations. |
| 17 SQL injection | Existing bound queries with allowlisted sort/status values and bounded search; no interpolation of raw user predicates introduced. |
| 18 Rate limiting | Existing atomic D1 request-rate admission for API routes and public tracking. Existing preview-specific 30/min isolate-local limiter remains approximate intentionally, avoiding increased D1 writes; no claim of a global quota for preview. |
| 19 Secure cookies | Worker does not issue portal cookies; frontend owns them. Existing origin restrictions, no-store, nosniff/frame-deny, and secure workspace identity recheck remain unchanged. |
| 20,22,23 Horizontal scaling/stateless/load balancing | Managed Cloudflare edge isolates; durable business state D1/R2, existing native routing and no correctness dependency on RAM caches. No external load tests or new paid balancer. |
| 21 Job queue | Existing D1 persisted retry queue and cron workers, bounded candidates/backoff and report occurrence ledger. No paid external queue or auto-retry of ambiguous carrier creates. |
| 24 Circuit breaker | Added bounded 512-entry isolate-local circuit for account+tenant+provider+read operation. Only transient transport/408/429/5xx failures can trip after 3; 20s cooldown, one half-open probe; no shipment creation, cancellation, pickup alignment, booking reconciliation, labels/LR/documents. Explicit unavailable on open; no invented rate or shipment result. Synthetic scope/recovery/concurrency checks. |
| 25 Idempotency | Existing D1 idempotency and reservation/atomic concurrency tests; same-key replay, changed payload conflict, document, notification, support and pricing paths. No new mutation semantics. |
| 26 Backups | Existing durable storage; formal approved backup/restore evidence is external handover work. No backup export or destructive restore. |
| 27 Structured logs | Existing request IDs and structured sanitized top-level errors. New complete dispatcher error boundary includes before-auth/public/webhook failures. Raw transport exception text, provider warehouse error log body, and scheduled raw errors no longer echoed; stable diagnostic tags retain correlation. Existing explicit carrier/business errors remain scoped; no claim all historical data clean. |
| 28 Tracing | Existing Wrangler Worker observability enabled; request-ID propagation and booking timing. No external OpenTelemetry collector or paid export added. |
| 29 Timeouts | 10s Supabase GET/auth/RPC/KYC/logout and Cloudflare usage deadlines; bounded/cancellable carrier response streams (12 MiB documents, 16 MiB text) including post-header stalls, normalized retryable 503 and provider unavailable. Existing provider read/header timeouts and retries retained. No automatic retry of mutations introduced. |
| 30 Integration tests | New resilience module tests plus expanded actual Worker HTTP tests; complete local Worker test suite, with Next-only HTTP test reserved for employee frontend candidate integration. |
| 31 Rollbacks | Existing deployment and exact-ref rollback rehearsal; no automatic live rollback performed. |
| 32 p95 latency | Existing Cloudflare Worker observability/metrics and booking timing; verify actual production p95 from owner dashboard. No thresholds or extra metrics subscription changed. |

The existing per-courier tariff formulas, provider feature flags, credential scopes, client wallet and staff credit semantics remain intact. Next-only HTTP test needs its own loopback build; do not point tests at real Supabase or carriers. New API changes are additive. This is a local candidate, not a deployed release.
