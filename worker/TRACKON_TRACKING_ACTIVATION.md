# Trackon D22808 tracking: operator activation checklist (isolated candidate)

## What works in this candidate

The existing Client, Employee and Super Admin shipment-tracking entry points use the same Worker path, `GET /v1/shipments/{id}/tracking`. A Trackon shipment can be refreshed only with a valid stored AWB, the shipment's exact Trackon provider-account ID, an active client policy, ready account, tracking permission, and the exact configured credential binding. An unauthorized staff viewer can read stored history only. Existing Delhivery, Fujiyama and GoodX API paths/keys, rate cards, client policies, wallets, booking, invoices and pickup behavior are not changed by this candidate.

The new read-only transport uses the legacy query parameter names already present in the source (`AWBNo`, `AppKey`, `userID`, `Password`) but only with an explicitly verified HTTPS URL, no redirects, a bounded deadline and response size. It only accepts a JSON response that binds dated, recognized scans to the exact AWB; no raw provider response, error body, URL containing a credential, or credential echo is returned to a browser or persisted. It will not change weight, rate, EDD, wallet or billing. A stale response cannot regress a shipment's confirmed terminal status. Repeated and concurrent exact scan refreshes do not create duplicate events. Revoked client policy or account changes during a response cannot apply the result to the new account.

The panel now displays stored history instead of claiming live refresh on unavailable/error results. Client Trackon label, waybill and POD actions are not offered as working. Carrier booking, quotes, labels, pickup, and webhook operations remain explicitly unsupported: the prior webhook lookup was not account-scoped. Public arbitrary non-imported AWBs are not looked up with Trackon account credentials.

## Not live: provider confirmation required

Existing inherited endpoint defaults are HTTP. They are removed in the candidate rather than converted or guessed. Do **not** deploy or turn on live tracking by replacing `http` with `https`. Do not scrape the carrier public tracking page. Keep the verified flag false until the provider confirms all of:

1. Exact supported HTTPS tracking endpoint, method, and authorization contract for D22808. Prefer an approved header-based credentials contract if offered; the legacy query-credential contract requires explicit confirmation and careful telemetry review before activation.
2. The current account-specific credential binding and authentication field names. Never copy a secret to a configuration file, ticket or handover document. The Worker reads only the existing named Trackon binding belonging to the exact saved account; no global fallback.
3. One approved, already existing test AWB for a real PSS shipment under the assigned account, not an arbitrary customer AWB or a booking request.
4. A redacted success/no-result/error response example, AWB identity fields, status dictionary, timezone-aware event timestamp format, and any pagination/rate constraints. The local parser uses conservative JSON/explicit-time validation; its synthetic fixture is not evidence that Trackon's actual format matches. Adapt isolated tests if the response contract differs, and do not enable live use until the approved fixture/live read-only acceptance succeeds.

## When approved

Use the exact saved Master provider account name (expected D22808, verify before configuring). Configure the provider-confirmed HTTPS URL without inline credentials, query or fragment and the exact account name in the Worker environment, leaving `TRACKON_TRACKING_CONTRACT_VERIFIED=false` during preparation. No provider account flags or secret bindings should be changed just for this release. Ensure the exact approved account's tracking and active client policy are present. At controlled activation, set `TRACKON_TRACKING_CONTRACT_VERIFIED=true` only after all above information is verified and an authorized limited real read-only acceptance test is approved.

```text
TRACKON_TRACKING_URL=<provider-confirmed HTTPS URL only>
TRACKON_TRACKING_VERIFIED_ACCOUNT=<exact existing saved account name>
TRACKON_TRACKING_CONTRACT_VERIFIED=false
```

A system-only Master provider-capabilities check must show Trackon enabled with tracking only after configuration, and the client courier policy must show eligible tracking but booking/quote/pickup unavailable. Use the approved stored test shipment, check exact AWB, independently match normalized status/time against the carrier result, verify a second live refresh adds no duplicate events and that a foreign/disabled account cannot fetch it. Confirm no invoice, wallet, shipment creation, labels, pickup or other provider actions ran. If the provider format or reliability is unverified, keep the flag false and report the gate. No production calls or configuration changes were performed during this isolated implementation.

Rollback: turn the verified flag false (retains stored scan history), never reinstate the insecure HTTP URLs or global fallback. No new migration or data repair is needed.

## Supplied Customer Tracking PDF (December 31 compatibility update)

The September D22808 archive used HTTP only for tracking, booking without docket, and 3x3 labels. None is an approved live URL. Tracking now supports the documented summaryTrack.AWBNO and sibling lstDetails, requires a successful ResponseStatus and converts the documented DD/MM/YYYY and 24-hour clock only with TRACKON_TRACKING_TIMEZONE=Asia/Kolkata explicitly confirmed by the carrier. Leave unset pending confirmation. An alternative zone or format needs separate review. The pre-existing ISO-offset format remains supported. AWB length is limited to 15. Only normalized statuses and sanitized city labels are retained, never free-text recipient descriptions. Unknown codes, pickup initiation without shipment evidence, malformed dates, conflicting scans, or details newer than the summary abort the refresh without applying a partial history. RTO delivery is not customer delivery. This is synthetic compatibility evidence, not real carrier acceptance. Confirm the exact production status table and authentication before enabling.

## Booking and label adapter (isolated, no carrier transport)

Supplied booking v2.02 POST documentation defines Book/Pickup/Rpickup, credentials in JSON, actual (not volumetric/chargeable) weight, receiver identity/address/contact, vendor pickup code or pickup address, an allowed transport service, and separately the service/AWB-series pairing. The pure booking adapter supports only Book, validates field limits, converts explicit data to documented string fields, rejects unapproved service values and accepts only the documented docket response with the selected 12-digit AWB series. Unknown outcomes require reconciliation; never automatically retry a carrier booking POST. The separate label adapter validates the 3x3 AWB, explicit successful ResponseStatus, exact AWB and operator-confirmed HTTPS private PDF origin/path. It never downloads or returns an artifact to the panel. Both adapters are exercised with synthetic fixtures. The staff/client/API route guards remain intact and no carrier calls are made.

Remaining activation prerequisites:
- Trackon must supply confirmed HTTPS endpoints, authentication field names, permitted D22808 service/series/transport combinations, customer/vendor pickup code ownership and a sanctioned test shipment. The supplied docs disagree about optional fields; resolve this and confirm exact request envelope, content type, response format, errors and booking idempotency or lookup-by-reference before live writes.
- Establish approved Trackon sales and provider-cost tariffs (weight rules, tax, risk/pickup/other charges, and fallback policy), account- and client-scoped eligibility, credit booking and client wallet reservation/reconciliation, then wire the adapter into that transactional shipment creation path. No Delhivery tariff reuse or bypass.
- Obtain label origin/path, document retention/privacy and auth details; verify actual PDF bytes with size/type limits, bounded HTTPS no-redirect retrieval, and authenticated tenant-scoped artifact storage/serving. No direct external label URL exposure.
- Pickup, reverse pickup, serviceability, quotes, webhook signatures and cancellation have not been approved or evidenced by these PDFs. Keep inactive until independently documented and validated.

No flag, secret, rate, invoice, wallet or live shipment has changed. This adapter is not a claim of production booking or label readiness.

## December 31, 14:36 IST: updated carrier documents (not activation)

Bhushan Mhatre sent three new specifications. They supersede the transport details above. No customer secrets, real AWBs or sample credentials are included here.

- Tracking: GET https://api.trackon.in/CrmApi/t1/AWBTrackingCustomer with AWBNo, AppKey, userID and Password. The table lists HH:MM while examples use HH:MM:SS. Both require an explicit validated time zone. Use a synthetic fetcher only until approved; avoid query string logging.
- Booking v2.02: POST https://api.trackon.in/CrmApi/Crm/UploadPickupRequestWithoutDockNo is the printed address, but the PDF hyperlink targets an older HTTP service. Never use that embedded target. Require written confirmation of the intended destination before submitting data.
- Label: https://api.trackon.in/CRM/CrmApi/Crm/GeneratePickupLabel3x3. Confirm HTTP method and payload encoding. Do not treat a sample file URL as an approved artifact source.

Do not enable live requests from these documents alone. Confirm the approved D22808 test AWB, time zone, service entitlements, credential binding, pickup semantics and all transaction prerequisites above. Never reuse the example account.

## December 31: preflight and integration boundary (supersedes earlier setup)

Tracking is pinned to the documented HTTPS endpoint. The D22808 account is selected in configuration, not activated. The named secret must resolve on that account. The production contract flag remains false and the time zone blank. No implicit time zone and no automatic submission.

Super Admin > Integrations > Couriers reports separate account, credential, contract, and clock checks. The read-only **Test tracking connection** button appears only for a prepared test. It is not an arbitrary AWB search. Before preparing a test, obtain one approved waybill for this account and verify that request tracing, HTTP logging and proxies will not retain query credentials. Use a controlled Worker deployment: set TRACKON_TEST_ACCOUNT to the reviewed account name, configure TRACKON_TEST_AWB as a private Worker secret, and explicitly opt in with TRACKON_TEST_ENABLED=true. Never store the AWB in source or public build variables. Do not change the global provider switch just to test. The button sends a bodyless POST /v1/trackon/connection-test limited to one test per minute. The Worker performs a single carrier GET and checks its success envelope and matching AWB; no scan times are interpreted. The response contains no scans, credentials or AWB. No shipment, billing or integration record is created; rate-limit counters still apply. Disable the test flag and remove both pilot settings when finished.

A match is not acceptance for live sync. Review time zone and scan mapping separately before enabling sync. The isolated booking and label transports require explicitly reviewed configuration and injected transport. They are not enabled by the pilot. A booking reference is claimed per provider account using integration_requests. Pending or ambiguous outcomes must be reconciled, never retried automatically. The label download validates origin and path, size, MIME type and PDF envelope only, not full PDF contents. Do not expose it without the authenticated shipment and private storage flow. Never turn on booking without verified commercial terms and staff-credit/client-wallet reconciliation.
