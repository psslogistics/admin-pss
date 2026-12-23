# Fujiyama PSS API

Fujiyama integrations call PSS only. Delhivery credentials remain private in
the PSS Worker and are never sent to Fujiyama.

## Authentication

Use separate one-time live secrets for tracking and booking:

```http
Authorization: ApiKey <FUJIYAMA_TRACKING_API_KEY>
```

and:

```http
Authorization: ApiKey <FUJIYAMA_BOOKING_API_KEY>
```

The tracking key contains only `tracking.read`; the booking key contains only
`shipments.create`.

The key is tenant-scoped to Fujiyama's client record. It cannot read or create
records for another client.

Before enabling live API-key bookings, the Worker must have the
`SUPABASE_SERVICE_ROLE_KEY` configured as a Cloudflare secret. It is used only
server-side to verify the API key's own client's approved KYC profile; it is
never returned to or accepted from Fujiyama. If the secret or Supabase lookup
is unavailable, booking fails closed with `KYC_LOOKUP_UNAVAILABLE` and no
shipment or wallet charge is created.

## Tracking

Tracking is read-only. PSS resolves the shipment within Fujiyama's tenant,
refreshes the assigned Delhivery account through the PSS Worker, persists any
normalized provider event, and returns the combined PSS history. Delhivery
credentials are never exposed to Fujiyama. An API key resolves exactly a stored
tracking number, LR, provider reference, master AWB, or box AWB belonging to
its own client. An unknown reference returns HTTP 200 with `found: false` and
an empty `events` array; shared carrier accounts do not prove ownership of an
unregistered shipment. New master/box aliases matching more than one booking
return HTTP 409. A confirmed stored delivery or return is retained even if a
later provider response is empty or contains an earlier status.

```bash
curl --fail-with-body --request GET \
  'https://pss-api.psslogisticsadmin.workers.dev/v1/fujiyama/tracking?trackingType=VENDOR-AWB&awb=314893714' \
  --header 'Authorization: ApiKey <FUJIYAMA_TRACKING_API_KEY>'
```

The response is a normalized PSS response. Delhivery's raw response and
credentials are not exposed.

## Booking

Booking uses the same server-side PSS rate-card, wallet, audit, idempotency,
and Delhivery B2B flow as the client panel. Send a unique
`Idempotency-Key` for every booking attempt.

### Optional staged invoice flow

The existing booking key can be used for a two-step invoice upload when the
invoice should not be embedded as Base64 in the booking JSON. First call
`POST /v1/shipments/documents/stage` with the same booking key:

```json
{
  "documents": [{
    "name": "invoice-1001.pdf",
    "content_type": "application/pdf",
    "body_base64": "<BASE64_INVOICE>"
  }]
}
```

Send a unique `Idempotency-Key`. The response returns a document `object_key`.
Then send that value in the booking request as `invoice_document_ref` and omit
`invoice_documents`. PSS validates the staged file, attaches it to the
shipment, forwards it to Delhivery, and removes the temporary staged object.
The reference is tenant-scoped and cannot be reused by another client.

New staged uploads expire after 24 hours. A concurrent upload with the same
key may return `409 STAGED_INVOICE_IN_PROGRESS`; a temporary storage failure
returns `503 STAGED_INVOICE_RETRY`. Retry with exactly the same stage key and
file body; the server reuses the original temporary objects. The same key with
different content is rejected. A consumed reference cannot be used for another
booking. Replay the original booking request/key to retrieve the existing
shipment; an expired `410 STAGED_INVOICE_EXPIRED` requires a new upload key.
If permanent invoice storage fails before a managed booking reaches the
courier, the shipment is marked as an exception and the temporary upload
remains available for a fresh booking attempt with a new booking key.


This is only a payload-size convenience; an actual invoice is still required
for Delhivery B2B bookings. A placeholder, empty, or invalid document remains
invalid. For declared values of ₹50,000 or more, the invoice and valid E-Way
Bill requirements below still apply.

### Low-value Delivery Challan mode

For Fujiyama bookings below ₹50,000, if no invoice file or staged invoice
reference is supplied, PSS automatically generates a transport Delivery
Challan from the supplied shipment details. The PDF filename is the invoice
number followed by `.pdf`; when no invoice number is supplied, the order ID is
used. PSS sends it to Delhivery as a `DELIVERY_CHALLAN` document. The optional
`"document_mode": "delivery_challan"` remains supported for clarity. This mode
is Fujiyama-only and is not available for high-value shipments. Delhivery
remains authoritative; if the assigned account does not accept this document
type, the provider error is returned and the shipment is not treated as
successfully booked.
The production feature flag is currently disabled until Delhivery confirms
acceptance of this document type.

`order_id` is required and is used as the provider invoice reference when a
separate `invoice_number` is not supplied. For Fujiyama API keys, the Worker
infers the forward/reverse lane and Delhivery provider from the tenant-scoped
key. City and state are resolved from each six-digit pincode.

The pickup address is used as the shipment's consignor address. Fujiyama does
not need to send `warehouse_id`; for API bookings PSS automatically registers
or reuses the matching Delhivery pickup facility for that address. Delhivery
must still accept the facility registration before the manifest can be
created. A `warehouse_id` may be sent when a previously verified PSS warehouse
should be used explicitly.

```bash
curl --fail-with-body --request POST \
  'https://pss-api.psslogisticsadmin.workers.dev/v1/fujiyama/bookings' \
  --header 'Authorization: ApiKey <FUJIYAMA_BOOKING_API_KEY>' \
  --header 'Content-Type: application/json' \
  --header 'Idempotency-Key: fujiyama-order-<YOUR_UNIQUE_ID>' \
  --data '{
    "order_id": "FJM-2026-000001",
    "origin": {
      "name": "Fujiyama Power Systems",
      "address": "Complete pickup address",
      "pincode": "110015",
      "phone": "<10_DIGIT_PHONE>"
    },
    "destination": {
      "name": "Consignee",
      "address": "Complete destination address",
      "pincode": "400001",
      "phone": "<10_DIGIT_PHONE>"
    },
    "package": {
      "weight_kg": 20,
      "pieces": 1,
      "dimensions_cm": {"length": 10, "width": 10, "height": 10}
    },
    "declared_value": 1000,
    "invoice_document": {"name":"invoice.pdf","content_type":"application/pdf","base64":"<BASE64_INVOICE>"}
  }'
```

For declared values of ₹50,000 or more, include an `eway_bill` object with a
12-digit `number` and a valid `document`. If it is omitted for a high-value
shipment, the API rejects the request before contacting Delhivery. The Worker
applies the corresponding Fujiyama rate card, recalculates pricing, checks the
wallet, and then submits the Delhivery B2B booking. The Delhivery/provider
amount is never returned as the client billing amount.

## Booking response and courier documents

The booking call waits for Delhivery's LR, master AWB, shipper LR copy, and A4
label. Allow at least 120 seconds for the HTTP request, including the booking
itself and the roughly 60-second document wait after Delhivery acknowledges it.
A completed handoff returns HTTP 201 with `data.handoff_status = "ready"`,
`data.lr_number`, `data.master_awb`, and `data.documents`.

Decode `body_base64` on the `delhivery-lr-copy-*.pdf` and
`delhivery-label-*.pdf` document entries to save the PDFs directly from the
booking response. Each entry also includes a `download_path` usable with
the tracking key. The booking response includes inline PDFs up to 16 MiB
of combined PDF bytes.

If Delhivery takes longer, HTTP 202 identifies the existing shipment.
Continue with the returned `status_path` and the tracking key. A retry of
the original POST must reuse the same payload and `Idempotency-Key`.

## Key lifecycle

Create and revoke keys from the Super Admin API-key workspace. Secrets are
shown once only; if a key is lost, revoke it and issue a replacement. Never
put a Delhivery token in Fujiyama's application.

## Local verification

From the `admin-pss` repository, run:

```bash
node worker/tools/fujiyama-contract-acceptance.mjs
node --experimental-strip-types worker/tools/pricing-engine-acceptance.mjs
```

The first command verifies the route, scope, tenant-isolation, reference
return, and documentation contract without contacting a courier or creating a
shipment.
