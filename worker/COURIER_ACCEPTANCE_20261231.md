# PSS courier checks | 31 December 2026

This is a release checklist, not permission to enable or bill a carrier. A configured account, an enabled client policy and a successful carrier transaction are three different things. Keep the previous production flags. Do not test by creating an arbitrary live shipment or paying from a client wallet.

## What can be tested

| Carrier | Isolated evidence | Required before live acceptance |
| --- | --- | --- |
| Delhivery | Existing B2B workflow, weight, labels, pickup and client/staff regression checks. | Verify a known shipment and existing tariff for the assigned client. Do not copy tariffs to another provider. |
| Trackon | Customer tracking, exact-waybill check, booking duplicate suppression and private label transport. | Approved existing D22808 AWB for the read-only check. Confirm scan time zone, permitted service/transport pair, label method and private file origin, pickup terms and reviewed prices before dispatch. See TRACKON_TRACKING_ACTIVATION.md. |
| Rivigo | Assigned-route serviceability validates origin/destination, availability, explicit errors and unknown payment modes. | Register approved sandbox account and authorized static egress. Test both a positive and negative lane. Separate contracts required for booking, tracking, pickup and callbacks. |
| XpressBees | Franchise POST tracking, prepaid coverage check, isolated B2C cost selection and single-parcel booking adapter. | Confirm matched account AWB and actual coverage response. Confirm courier ID, product scope and client tariff. The B2C calculator is not a B2B rate card. No manifest scheduling, labels or automated reverse acceptance implied. |
| Ekart | Forward PSS tracking with scoped account token, documented P/C format, gated ECONOMY request validation. | Register the correct environment-specific account and test an allocated AWB in staging. Confirm merchant ID allocation, carrier booking acknowledgement, retry handling, prices and pickup rules. No reverse flow enabled. |

## Operator verification

1. Open Super Admin > Integrations > Couriers. Review carrier settings and per-client policy separately. Do not treat a connection or previously stored history as a successful live test.
2. Validate the selected carrier and account before using an approved sample. No test fixtures in production. Keep secrets in server-side bindings only. For Ekart the account-specific JSON fields are merchant, base and authorization; the origin must match the configured staging or production base. Never copy the production authorization to staging.
3. Check an existing assigned shipment as the owning Client, a permitted employee and an unrelated test identity in isolation. Confirm reference, timeline and terminal state. Repeat a refresh: no duplicate events or wallet change. Reject mismatched references and carrier errors. Confirm stale tracking is identified as stored history.
4. For a future booking pilot, obtain approved service and tariffs, finance acceptance, a private document destination and a reconciliation owner. Verify real AWB, totals and credit/wallet posting exactly once, then validate label and pickup separately. Stop on ambiguous submission results; reconcile before retrying.
5. If any gate fails keep that operation off. Revert the panel commits and restore the prior Worker release if needed; no database migration is part of this batch.

Sources: Trackon customer, booking and 3x3 label PDFs (Dec 31); Rivigo sandbox correspondence (Oct 5); PSS XpressBees franchise PDF (Sep 24); Ekart PSS onboarding mail (Sep 15), https://api.ekartlogistics.com/api_docs/type/GettingStarted/version/v1 and https://api.ekartlogistics.com/api_docs/type/Non_Large/version/v2. These are contract sources, not proof of a production transaction.
