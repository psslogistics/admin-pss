# Managed temporary invoice stages — release and retention
Candidate extends combined baseline 70e01f5. It requires D1 migration
202612230002_staged_invoice_uploads.sql before deploying the Worker. Do not
activate the separate cleanup gate until PSS confirms 24-hour temporary
retention (plus a one-hour safety grace). This is not an R2 lifecycle policy.

- New stage requests reserve a tenant-scoped, hashed idempotency key and
  immutable manifest before R2 writes. A five-minute renewable lease prevents
  duplicate callers writing different random objects. Conditional create and
  exact content digest/metadata permit recovery of an ambiguous successful put
  without overwriting or creating another object. A failed D1 finalization
  retains the manifest. No binary contents in D1.
- Existing legacy stage references and prior cached stage responses remain
  usable under the original flow. No inventory scanning or migration of
  historical objects. Never delete old abandoned objects based solely on a
  prefix; their ownership and live references need a separate approved audit.
- Managed references are accepted only for the matching client, ready/live
  upload, exact manifest and content hash, not after recorded consumption.
  Temporary files are marked consumed only after permanent shipment documents
  and required E-Way copy have succeeded. Failed deletion is tracked and
  retried later; the already-used ref stays unavailable. The managed booking
  flow reserves the booking key before permanent copying.
- Optional STAGED_INVOICE_CLEANUP_ENABLED=true allows a scheduled sweep of
  expired managed stages, after 24 hours plus one hour grace. At most five
  stages / 100 known objects per sweep; failures back off for one hour so that
  they do not starve other stages. Only exact manifest keys in the new v2
  namespace can be deleted. A corresponding shipment_documents record prevents
  deletion. No bucket listing; no changes to genuine permanent R2 records,
  providers, client keys, or R2 lifecycle. Cleaned tombstones are retained for
  seven days then pruned in bounded batches. Cleanup telemetry is available
  once its optional job has actually run.
- This is a best-effort asynchronous cleanup design, not an R2 billing hard cap.
  Production usage, actual provider response time, legacy abandoned objects,
  retention acceptance and any hard budget remain separate checks. Do not
  promise that free usage cannot be exceeded. No real usage or lifecycle was
  read or changed. The cleanup gate is off by default; normal on-booking
  temporary disposal still operates.

## Booking reservation and interruption safety
A second additive migration, `202612230003_staged_invoice_booking_reservations.sql`,
must be applied before the follow-up Worker. New v2 managed booking claims reserve
the exact entire managed-reference set in one atomic D1 batch, scoped to client,
shipment and hashed booking key. Concurrent different keys or overlapping sets
cannot both claim a file. No new provider call is made without confirmation.

Every managed permanent-copy path is reserved before R2 put. A successful put
and document record atomically remove the pending copy reservation; a failed or
ambiguous put is compensated only if no referenced permanent document exists.
If checking or deleting fails, the exact unresolved copy reservation remains.
A safely failed pre-carrier booking is an inert exception, and releases its own
stage claims only after its terminal failure is persisted and no unresolved
copy intent remains. Already-copied files are retained on that exception's
document records rather than blindly deleting permanent files. Retry a proven
pre-carrier compensated failure with a fresh booking key; the old draft cannot
be retried as a different carrier submission.

The durable attempt marker records the carrier-start boundary and remains
independent of stage expiration. Created drafts without a provider reference
do not appear carrier-confirmed. An unknown carrier outcome is review-only:
same-key calls replay the original response, other keys cannot reuse the same
managed references, and the fresh-manifest automatic/manual retry routes will
not submit this managed attempt again. Existing known job/reference polling can
continue. Manual retry of managed records requires operator resolution with a
verified carrier response; legacy inline documents and legacy staged references
keep the prior behavior. Expired-but-unconsumed claims are excluded from
temporary cleanup even when the optional gate is enabled. Cleanup remains OFF
by default. Review unresolved copy intents and exact provider references before
any approved manual action. There is no automatic permanent-object cleanup or
billing promise, and no blind retry after an ambiguous result.
