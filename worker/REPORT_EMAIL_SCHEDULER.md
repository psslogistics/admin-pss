# Email-only report schedules — isolated pilot readiness

## Current state

This candidate implements persisted employee-owned shipment CSV schedules, not automatic production mail. **No email binding, sending domain, verified destination, or enable flag is added to the production Wrangler configuration.** PSS Cloudflare Email Sending currently has no available sending zone; domain onboarding and recipient approval remain an operational gate. Do not change DNS, pay for a provider, send a real email, or flip the delivery switch without explicit authorization.

## Behavior

- Select precisely one assigned active client in Employee Reports. Creating a schedule requires View, Export, and Schedule permission and a root-approved recipient for this client. It saves **paused**. No email on creation.
- Daily, weekly on local Monday, or monthly on the local first day; timezone and time are explicit. Enable requires a second deliberate action. First occurrence is strictly in the future. DST missing times skip that occurrence; repeated times use the earlier instance only.
- A 5-minute Worker sweep claims at most five due occurrences. Durable unique `(schedule_id, occurrence_at)` claim plus atomic next-run advancement prevents concurrent ticks or cron retries from duplicating an occurrence. If more than 24 hours late, the occurrence is blocked and the schedule pauses instead of sending a stale report. Missed intervening recurrences are never backfilled.
- A service-role-only Supabase RPC rechecks employee status, password state, active role, client assignment/status, View/Export/Schedule grants and explicit revokes at request and twice during dispatch, including immediately before the send. No user bearer or password stored. Failure is fail-closed.
- CSV contains PSS/LR/AWB/tracking references, courier, origin/destination, status, recorded weight, pieces, dates and delay days. It excludes test records, declared value, costs and contact data. Max 5,000 records and 4 MiB; oversized or malformed data blocks the occurrence rather than sending a truncated report. Spreadsheet formula prefixes escaped. Manual Report export remains unchanged.
- Email sent via a typed provider interface with one address only. A successful provider receipt records its message ID, not delivery confirmation. Definitive destination errors block and pause; missing receipt, timeout/error of uncertain outcome, or abandoned claim/sending past 15 minutes require administrator review. No automatic retries of a possibly-sent occurrence. Pausing cannot recall emails already handed to the provider.
- Employees can pause and enable their own schedules only. Organization administrators can inspect schedules for an explicitly selected client and pause or acknowledge a reviewed ambiguous occurrence; they cannot activate an employee's schedule. Recovery acknowledges review to paused, retains immutable occurrence ledger, and never reruns previous occurrences. Up to ten persisted schedules per employee/client in this pilot.

## Deployment prerequisites (all **pending**, no changes applied)

1. Review and apply additive D1 migration `worker/migrations/202612220003_report_email_schedules.sql` (two tables and indexes). D1 deployment workflow applies migrations before Worker publish. The separate `supabase/migrations/20261222163121_report_delivery_authorization.sql` was applied to PSS Supabase on 22 December 2026 with migration version 20261222163121. Verified SECURITY INVOKER and service_role-only execution; authenticated/anon denied. No user permissions were granted.
2. Confirm PSS ownership of a sending DNS zone and onboard approved sender through Cloudflare Email Service (or separately approve a compatible provider). Confirm the specific destination addresses are **Cloudflare verified destinations** in the same account, and each client has authorized its recipient. An allowlist alone is not proof of Cloudflare verification.
3. Add a Worker email binding **only after** sender/destination ownership is verified. Restrict both sender and destination addresses at the binding level. Example schematic, not a live config:

    ```jsonc
    "send_email": [{"name":"REPORT_EMAIL","allowed_sender_addresses":["verified-sender@approved-domain.example"],"allowed_destination_addresses":["verified-recipient@example.test"]}]
    ```

    Root-controlled configuration: `REPORT_EMAIL_SENDER`, `REPORT_EMAIL_APPROVED_RECIPIENTS_JSON` (object keyed by exact client UUID, value array of verified recipient email addresses), `REPORT_EMAIL_ENABLED` (default absent/false). `SUPABASE_SERVICE_ROLE_KEY` must be a Worker-only secret. Never place secrets/actual addresses in source, public UI configuration or browser storage. Ensure approved recipients are actually verified destination addresses before enabling; paid plans can charge for unverified destinations. Use only reviewed provider limits. No `remote:true` local bindings for testing.
4. Confirm isolated schema, authenticated Employee UX, actual recipient approval, and a single explicitly authorized non-sensitive synthetic pilot email before live client reporting. Leave delivery disabled until owner approval. Validate Cloudflare account activity for the accepted message ID, not a guess based on sweep telemetry.

Official reference: [Cloudflare Email Sending Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) and [Cloudflare restricted send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/); verified destination sends are free per [Cloudflare pricing](https://developers.cloudflare.com/email-service/platform/pricing/). PSS sender domain remains unconfigured.

## Operator endpoints

All schedule endpoints require authenticated staff and an exact `client_id`. `GET /v1/report-email-schedules?client_id=UUID` lists scoped schedules, approved recipients/configuration readiness, and last occurrence status. `POST /v1/report-email-schedules` with `Idempotency-Key` accepts `{client_id, report:"shipments", delivery:"email", recipient_email, frequency, local_time, time_zone}` and creates paused. `PATCH /v1/report-email-schedules/:id` with `{client_id, action:"pause"|"resume"}` manages an authorized employee-owned schedule. Organization root review after checking the carrier/email provider ledger: `PATCH ...` with `{client_id, action:"acknowledge_review", reviewed:true}`; this returns needs-review schedule to paused, without sending. The Employee panel exposes the owner workflow; administrator acknowledgement is a controlled API operation, not yet a Master UI button.

## Isolated verification

- `node --experimental-strip-types --test worker/tools/report-email-scheduler.test.mjs` — real Worker route with mocked authenticated context/D1 and fake Email binding; no network except a mocked exact Supabase RPC.
- `node --experimental-strip-types --test worker/tools/scheduled-job-status.test.mjs worker/tools/ticket-sla-sweep.test.mjs` — verifies all three cron sweeps remain independently observable. Successful dispatch sweep does not imply email delivery.
- `PGLITE_MODULE_PATH=<isolated-installed-module> node worker/tools/report-email-auth-rpc-acceptance.mjs` — the actual Supabase SQL in isolated Postgres with anon, authenticated, service-role authorization checks. No production dependency was added.
- `npm run test:report-schedule-preview`; TypeScript and exact Next build; `npx wrangler deploy --config worker/wrangler.jsonc --dry-run` (no production change).


### Pause, archive, restore
The additive migration `worker/migrations/202612230001_report_email_schedule_archive.sql` retains the existing rows, unique request keys, and all historical occurrences. Only a paused schedule with no in-flight claim/send may be archived. Administrator review must be acknowledged first; historical ambiguous outcomes remain recorded. Archived schedules do not consume the ten unarchived slots per employee/client. Restore uses the same identity, checks the quota atomically, and stays paused with no next occurrence; the authorized owner has to enable recurring delivery separately. An identical archived schedule cannot be silently recreated, and restoring cannot replay prior runs. No recipient or sender configuration is changed by archive/restore.
