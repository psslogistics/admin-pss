// Bounded, metadata-only integration history for the Master workspace.
// Keep existing endpoints unchanged for backwards compatibility.
export const INTEGRATION_PAGE_LIMIT = 50;
// Historical label callback event IDs contained expiring bearer tokens.
// Redact the old representation in metadata and search without changing the
// stored deduplication key or any new hashed event ID.
export const SAFE_WEBHOOK_EVENT_ID_SQL = "CASE WHEN event_id LIKE 'delhivery:label:%' AND event_id NOT LIKE 'delhivery:label:sha256:%' THEN 'delhivery:label:[redacted]' ELSE event_id END";
type Feed = "keys" | "webhooks" | "requests";
type PageInput = { kind: Feed; search: string; clientId: string; status: string; cursor: { at: string; id: string } | null };
const fields = {
  keys: { table: "api_keys", time: "created_at", select: "id, client_id, name, key_prefix, environment, status, expires_at, last_used_at, created_at, revoked_at", search: ["id", "client_id", "name", "key_prefix", "environment", "status"], statuses: ["active","revoked","expired"] },
  webhooks: { table: "webhook_events", time: "created_at", select: `id, provider, ${SAFE_WEBHOOK_EVENT_ID_SQL} AS event_id, event_type, signature_valid, status, processed_at, created_at`, search: ["id", "provider", SAFE_WEBHOOK_EVENT_ID_SQL, "event_type", "status"], statuses: ["received","processed","failed","ignored"] },
  requests: { table: "integration_requests", time: "updated_at", select: "id, provider, client_id, operation, provider_request_id, status, attempt_count, error_code, created_at, updated_at", search: ["id", "provider", "client_id", "operation", "provider_request_id", "status", "error_code"], statuses: ["pending","succeeded","failed","retrying"] },
} as const;
export function parseIntegrationPage(params: URLSearchParams): PageInput | null {
  const kind = params.get("kind") ?? "keys";
  if (kind !== "keys" && kind !== "webhooks" && kind !== "requests") return null;
  const search = (params.get("search") ?? "").trim().toLowerCase();
  const clientId = (params.get("client_id") ?? "").trim();
  const status = (params.get("status") ?? "").trim().toLowerCase();
  if (search.length > 120 || clientId.length > 100 || (clientId && kind === "webhooks") || (status && !(fields[kind].statuses as readonly string[]).includes(status))) return null;
  const token = params.get("cursor");
  let cursor: PageInput["cursor"] = null;
  if (token) {
    if (token.length > 400) return null;
    try {
      const parsed = JSON.parse(token) as { at?: unknown; id?: unknown };
      if (typeof parsed.at !== "string" || !/^[0-9T:.Z+ -]{10,40}$/.test(parsed.at) || !Number.isFinite(Date.parse(parsed.at)) || typeof parsed.id !== "string" || !parsed.id.trim() || parsed.id.length > 128) return null;
      cursor = { at: parsed.at, id: parsed.id };
    } catch { return null; }
  }
  return { kind, search, clientId, status, cursor };
}
export function integrationPageQuery(input: PageInput) {
  const feed = fields[input.kind];
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (input.clientId) { where.push("client_id = ?"); args.push(input.clientId); }
  if (input.status) { where.push("status = ?"); args.push(input.status); }
  if (input.search) {
    where.push("(" + feed.search.map(col => "instr(lower(coalesce(" + col + ",'')), ?) > 0").join(" OR ") + ")");
    for (const _ of feed.search) args.push(input.search);
  }
  if (input.cursor) { where.push("(" + feed.time + ", id) < (?, ?)"); args.push(input.cursor.at, input.cursor.id); }
  const sql = "SELECT " + feed.select + " FROM " + feed.table + (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY " + feed.time + " DESC, id DESC LIMIT ?";
  args.push(INTEGRATION_PAGE_LIMIT + 1);
  return { sql, args, time: feed.time };
}
export function shapeIntegrationPage(rows: Record<string,unknown>[], time: "created_at"|"updated_at") {
  const data = rows.slice(0, INTEGRATION_PAGE_LIMIT);
  const last = data.at(-1);
  const next_cursor = rows.length > INTEGRATION_PAGE_LIMIT && last ? JSON.stringify({ at: last[time], id: last.id }) : null;
  return { data, pagination: { limit: INTEGRATION_PAGE_LIMIT, has_more: next_cursor !== null, next_cursor } };
}
