# PSS isolated pilot acceptance

## Run locally

From the admin-pss checkout, use Node 22 and install the project's locked dependencies. Run:

```sh
node pilot/run.mjs
node pilot/run.mjs --with-panels
```

The second command expects sibling client-pss and master-pss checkouts, each with its locked dependencies installed. The disposable runtime requires a writable temporary directory. Neither command deploys anything, reads production credentials, copies customer data, or sends requests to a carrier. The recovery check loads the real Worker bundle into two separate loopback runtimes with disposable D1 and R2, blocks outbound fetches, and verifies the private-document download against the same content hash before and after recovery. The application's regular authentication and document-scope checks remain active.

## Browser staging console on 007

With the sibling master-pss checkout available, run `node pilot/staging-console.mjs` from admin-pss, then open http://127.0.0.1:8791/ on the same computer and select **Run rate-card pilot**. Stop the server with Ctrl+C. The console is not the full Client/Master panel: it drives the real Master upload parser and real Worker handler with synthetic auth and in-memory storage. Each run starts empty, previews without saving, saves two source cards, publishes the shared baseline, then compares and activates the exact courier through a separate review. It verifies both rate scopes and confirms invalid imports cannot change the active quote. No production credentials, cloud resources, carrier calls, or customer data are needed.
## Prepare a hosted pilot only once resources exist

Use a separately authorized staging Supabase project and staging-only identities, D1 database, private R2 bucket, Worker name and panel origins. Use the staging template as a starting point. No production data, service-role credentials, courier accounts, live webhooks, custom production routes or cron triggers. Keep real-provider calls and pickup/shipment creation disabled. If using KV, it must be separate. Keep environment secrets only in the new staging project and verify that panel preview env vars target staging services before signing in.

Run `node pilot/check-pilot-config.mjs path/to/wrangler.pilot.jsonc` before deployment. The guard compares the configuration with the checked-in production configuration; it cannot verify the identity of cloud resources or credentials, so independently confirm them against the dashboards and do not use `--remote` on an unidentified database. The staging example intentionally fails until provisioned. Static validation is not approval to deploy.

## External acceptance evidence

- Save preview and active version evidence for the intended staging account; verify an invalid upload leaves the previous quote and version unchanged.
- Record the carrier-confirmed ODA lane/service code and a non-ODA control, approved rate/divisor and redacted Finance invoice. Synthetic calculations are not Finance approval.
- Have the named receiving operator verify role boundaries and alert receipt. Separately confirm encrypted backup retention and the approved rollback target; the local drill does not change hosted traffic.
- Obtain written pilot sign-off from the named PSS/client representative. Record the timestamp and exclusions before enabling any live operation.
