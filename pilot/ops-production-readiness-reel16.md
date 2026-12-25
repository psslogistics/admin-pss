# Production-readiness follow-up: 16 prompts (operations companion)

Reviewed exact approved 32-point baseline (Admin/Worker 524a4bf55aa9fedbd70f2bea8add639290e9f92e, Client aa68b0ef29c2ea7c371793abd3e27785e71b8cfd, Master 87c1a73280989343a9f76695d92faec6597cea1d). This follow-up is an isolated candidate; it is not a second production deployment. This file documents operations evidence, not the full report from the independently assigned screen/auth/Worker reviewers.

| # | Prompt | Operations status |
|---|---|---|
| 1 | CDN | Existing managed CDN verified: three public sign-in pages and same-origin hashed JS assets HTTP 200, `Server: Vercel` and `Cache-Control: public, max-age=31536000, immutable` for sampled assets. Client and Master returned CDN HIT, Employee MISS on observed read; a MISS is normal on uncached assets. No additional CDN or DNS change. |
| 2 | Database indexes | Worker source/query-plan reviewer owns exact beneficial index changes; no speculative migration from ops. |
| 3 | Page-based code splitting | Next App Router already code-splits by route. Candidate adds a safe local webpack manifest checker, and checks the Employee webpack build before Worker CI release. Exact sampled build evidence below. This isn't proof of every bundle, or an access-control check. |
| 4 | Connection pooling | Supabase clients use managed REST/auth HTTPS; the Data API has built-in pooling. D1 is bound to the Worker with `env.DB`, not opened per request as a Postgres TCP connection. No app-level database driver or private connection URL found in tracked panel runtime source. No duplicate connection pool, paid dedicated pooler, changes to Supabase pool modes, or new database credentials. |
| 5 | Dark mode | Panel UI reviewers verify accessible system/theme behavior; ops does not create another theme. |
| 6 | Toasts | Panel UI reviewers own feedback; never announce parcel/payment/price success before authoritative confirmation. |
| 7 | Clear form errors | Panel and Worker reviewers own safe visible errors, request IDs and validation. No sensitive payloads in diagnostic output. |
| 8 | Undo | UI owner assesses reversible local actions. No irreversible financial/booking/permissions "undo" without explicit compatible operational controls. |
| 9 | Two-factor login | Auth reviewer owns isolated Web/Auth/RBAC verification. No security weakening, customer password/2FA changes, newly exposed endpoint or production Auth settings in ops candidate. |
| 10 | Row-level security | Auth/database reviewer owns SQL policy and negative tests. Operations review does not change database grants or existing row visibility. |
| 11 | Verify webhook signatures | Worker reviewer owns exact signature logic and fail-closed tests, no live forged callback/test credentials. |
| 12 | Dependency updates | Fresh `npm audit --json --ignore-scripts` on each approved locked checkout: zero vulnerabilities at every severity, exit 0. No forced version upgrades or lock changes merely for checklist completion. Candidate adds bounded high/critical advisory gate to existing Admin Worker release/PR CI. Client/Master exact lock audit remains a predeployment check; do not deploy untested dependency changes. |
| 13 | Error tracking | Existing Cloudflare native Worker observability, structured request IDs, error redaction, cron job status and post-release aggregate metric evaluator; Worker reviewer improves exact coverage. No new external telemetry exporter, customer payload or paid tracker; do not infer p95 from p99. |
| 14 | Feature flags | Worker/auth reviewers own behavior and negative tests. Keep existing gated email dispatch, Trackon, employee workspace and sensitive password operation flags disabled until individually validated and authorized. Do not expose production flags from local staging. |
| 15 | Health checks | Existing `/health` and anonymous denial smoke plus serialized release guards in the approved 32-point workflow; Worker reviewer handles any endpoint-specific gaps. Public health is not a full backend test; exact release version and scoped signed-in behavior still need independent checks. |
| 16 | Staging site | PSS selected local-only staging. Repaired existing isolated rate-card staging site (actual Master parser and Worker with disposable test storage), then automated loopback HTTP test with two independent runs, no production keys or carrier calls. No hosted staging provisioned. |

## CDN and connection reference

- Vercel automatically serves content-hashed static assets via its edge CDN: https://vercel.com/docs/caching/cdn-cache and https://vercel.com/docs/caching/cache-control-headers. The probe was unauthenticated and read only a public sign-in page and one linked same-origin static asset per panel. The static result does not imply every route is cacheable; authenticated API and tenant-specific responses must remain private/no-store.
- Next App Router splits by route segments: https://nextjs.org/docs/app/guides/production-checklist and https://nextjs.org/docs/app/guides/prefetching. Shared layouts and common dependencies remain normal; private route code is not a security boundary. Enforce auth/RBAC server-side.
- Supabase client REST API connection pool is managed as documented at https://supabase.com/docs/guides/database/connecting-to-postgres/serverless-drivers and https://supabase.com/docs/guides/database/connection-management. Cloudflare Worker D1 binding uses https://developers.cloudflare.com/d1/worker-api/d1-database/.
- Do not tune pool sizes or open direct connections on a live Free project without measured usage and verified privileges. No extra pooler/CDN service is justified.

## Verified build samples (webpack production build, approved baseline)

```sh
# Run from Admin checkout after each panel builds with an isolated synthetic environment.
node pilot/ops-build-routes.mjs employee /path/to/admin-pss/.next
node pilot/ops-build-routes.mjs client /path/to/client-pss/.next
node pilot/ops-build-routes.mjs master /path/to/master-pss/.next
```

The helper parses only the known JSON assignment from generated manifests (never executes emitted JavaScript), verifies the declared App Router route, confirms the actual nonempty content-hashed page-entry artifact exists inside the selected build, and rejects sampled private route entries included in public sign-in manifests. Current webpack manifest format is version-specific: future bundler changes require reviewing the checker, not silently treating missing evidence as success.

| Panel | Samples | Page-entry bytes (not total page payload) |
|---|---|---|
| Employee | sign-in, shipments, billing | 12,903; 12,861; 11,417 |
| Client | sign-in, allShipments, rateCheck | 152; 35,542; 17,770 |
| Master | login, sign-in, clients, rate-cards | 4,340; 4,340; 154; 11,708 |

All ten sample entry artifacts are distinct; sampled private route entries absent from sign-in manifests. Shared chunks are normal. The actual legacy Client rateCalculator alias redirects to rateCheck; billing alias redirects to billingInvoiceManagement. Entry bytes are not bundle total or measured actual user page transfer.

To assess current versions, run `npm audit --json --ignore-scripts` from each exact locked checkout (query advisory registry, do not run npm audit fix automatically). On Dec 26, 2026 00:01 IST each of the three approved baselines reported zero low, moderate, high or critical advisories and successful exit. Audit is a time-scoped advisory lookup, not a guarantee of future vulnerabilities.

## Repaired actual local staging site

The prior console failed HTTP 500 when the Master parser calculated source SHA-256 (`crypto.subtle.digest` was absent); it also assumed the obsolete metadata upsert and save-without-reviewed-fingerprint path. The repaired local fixture supplies Web Crypto, models conditional insert/update with exact previous source identity and requires preview digest/revision/fingerprint before save. A deliberately mismatched file hash is rejected without storing metadata/object. The actual browser-workflow POST route remains loopback bound and rejects bad origin or missing marker.

The user-facing local console remains launched at `http://127.0.0.1:8791/` through `node --experimental-strip-types pilot/staging-console.mjs` on the computer containing the sibling Master checkout. Select **Run rate-card pilot**. Stop the process with Ctrl+C; the fixture starts empty per run and uses synthetic test data only. No external users or public DNS need to access it.

Automated proof:
```sh
node --test pilot/staging-console-http.test.mjs
node pilot/run.mjs --with-panels
```

The single HTTP regression starts on a disposable ephemeral loopback port, sends no credentials and does not inherit production secrets, expects no-store/labelled synthetic page HTTP 200, deny invalid Origin and test marker with HTTP 403, and performs two complete independent POST runs. Both runs verify all seven scenario checks: preview no-write, mismatch no-write, exact reviewed saves, blocked unreviewed combined activation, staged shared/exact-courier activation, malformed/incomplete input denied, prior exact quote unchanged. Freight ₹60/₹220 are synthetic fixture results, not commercial client prices. The cross-panel test requires authorized sibling Client and Master checkouts with locked dependencies installed; single-project CI cannot claim this cross-panel browser staging site passed by skipping it.

The separate approved pilot recovery, real encrypted backup acceptance and carrier/Finance/receiving-team gates from the 32-point checklist remain in force. Do not infer customer acceptance, full backup restore, paid hosting, MFA enrollment or live carrier behavior from synthetic staging.

Combined candidate dependency: the second-reel CI includes worker/tools/webhook-health-hardening.test.mjs from the independently tested Worker changes (plus the expanded bounded-request-body regression already in deploy CI). Merge and test that commit with this ops candidate before any production release; the ops-only intermediate is not separately deployable.
