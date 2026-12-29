/** Provider health only needs the latest row for each of the four states.
 * Use the existing provider/status/updated_at index rather than materializing
 * all integration history. Client-scoped health never reads another tenant's
 * last operation. No schema migration or new index is required. */
const PROVIDERS = ["delhivery", "ekart", "trackon", "xpressbees", "rivigo"] as const;
const STATES = ["pending", "succeeded", "failed", "retrying"] as const;
export type ProviderHealthRow = { id: string; provider: typeof PROVIDERS[number]; status: typeof STATES[number]; error_code: string | null; updated_at: string | null };
// D1 permits at most five compound SELECT terms per statement, including
// statements in a batch. Keep the indexed four-state lookup per provider;
// execute all five reads in one D1 batch rather than a 20-term compound.
export function latestProviderHealthQueries(clientId?: string) {
  return PROVIDERS.map(provider => {
    const args: string[] = [];
    const selects = STATES.map(status => {
      args.push(provider, status, ...(clientId ? [clientId] : []));
      return `SELECT * FROM (SELECT id, provider, status, error_code, updated_at
        FROM integration_requests WHERE provider = ? AND status = ?${clientId ? " AND client_id = ?" : ""}
        ORDER BY updated_at DESC, id DESC LIMIT 1)`;
    });
    return { sql: selects.join(" UNION ALL "), args };
  });
}
export function pickLatestProviderHealth(rows: ProviderHealthRow[], preferTerminal: boolean) {
  const selected = new Map<string, ProviderHealthRow>();
  for (const row of rows) {
    const last = selected.get(row.provider);
    const at = row.updated_at ?? "", lastAt = last?.updated_at ?? "";
    const rowPending = row.status === "pending", lastPending = last?.status === "pending";
    const tieWinner = preferTerminal && rowPending !== lastPending ? !rowPending : row.id > (last?.id ?? "");
    if (!last || at > lastAt || (at === lastAt && tieWinner)) selected.set(row.provider, row);
  }
  return selected;
}
export async function latestProviderHealth(db: D1Database, clientId?: string, preferTerminal = false) {
  const statements = latestProviderHealthQueries(clientId).map(({sql,args}) => db.prepare(sql).bind(...args));
  const results = await db.batch<ProviderHealthRow>(statements);
  // D1 normally rejects the entire batch on SQL failure. Never hide a
  // missing/failed result as a healthy or empty provider snapshot.
  if (results.length !== statements.length || results.some(result => !result.success || !Array.isArray(result.results))) {
    throw new Error("Provider health query failed");
  }
  return pickLatestProviderHealth(results.flatMap(result => result.results), preferTerminal);
}

// UI availability must reflect the same live gates as providerRequest.
// Local rate-card quoting remains separate: disabling live courier calls
// does not delete tariff availability or alter the user's existing prices.
export function effectiveProviderAvailability(provider:string, env:{
  ENABLE_PROVIDER_CALLS?:string;EKART_ENABLE_PROVIDER_CALLS?:string;RIVIGO_ENABLE_PROVIDER_CALLS?:string;
  DELHIVERY_ENABLE_SHIPMENT_CREATION?:string;XPRESSBEES_ENABLE_SHIPMENT_CREATION?:string;
},configured:boolean, capability:{booking:boolean;tracking:boolean;labels:boolean;rates:boolean}) {
  const allowed = (PROVIDERS as readonly string[]).includes(provider) && configured && env.ENABLE_PROVIDER_CALLS === "true"
    && (provider !== "ekart" || env.EKART_ENABLE_PROVIDER_CALLS === "true")
    && (provider !== "rivigo" || env.RIVIGO_ENABLE_PROVIDER_CALLS === "true");
  const booking = allowed && capability.booking && provider !== "trackon"
    && (provider !== "delhivery" || env.DELHIVERY_ENABLE_SHIPMENT_CREATION === "true")
    && (provider !== "xpressbees" || env.XPRESSBEES_ENABLE_SHIPMENT_CREATION === "true");
  return {available_for_client:allowed,enabled:allowed,booking_enabled:booking,
    tracking_enabled:allowed && capability.tracking,label_enabled:allowed && provider==="delhivery" && capability.labels,
    rate_enabled:capability.rates};
}
