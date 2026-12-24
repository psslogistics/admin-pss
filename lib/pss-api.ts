import { createClient } from "@/lib/supabase/client";
import { getPssErrorDetails, type PssErrorDetails } from "@/lib/pss-error-details";
export { getPssErrorDetails } from "@/lib/pss-error-details";
export type { PssErrorCategory, PssErrorDetails } from "@/lib/pss-error-details";

const GET_CACHE_TTL_MS = 15_000;
const SESSION_CACHE_TTL_MS = 60_000;
const STALE_SESSION_CACHE_TTL_MS = 120_000;
const MAX_SESSION_CACHE_BYTES = 1_500_000;
const getCache = new Map<string, { expiresAt: number; value: unknown }>();
const getInFlight = new Map<string, Promise<unknown>>();
let authExpiryInFlight: Promise<void> | null = null;
const expireAuthSession = () => {
  if (authExpiryInFlight) return authExpiryInFlight;
  authExpiryInFlight = (async () => {
    getCache.clear();
    getInFlight.clear();
    try { await createClient().auth.signOut({ scope: "local" }); } catch { /* the local session may already be invalid */ }
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("pss-auth-expired"));
  })().finally(() => { authExpiryInFlight = null; });
  return authExpiryInFlight;
};
let sessionInFlight: ReturnType<ReturnType<typeof createClient>["auth"]["getSession"]> | null = null;
const isSessionCachedRead = (path: string) => path.startsWith("/v1/dashboard/summary") || path === "/v1/provider-capabilities" || path === "/v1/provider-account-policies";
const sessionKey = (userId: string, path: string) => `pss-api:${userId}:${path}`;

export class PssApiError extends Error { readonly status: number; readonly payload: unknown; readonly details: PssErrorDetails; constructor(message: string, status: number, payload: unknown) { super(message); this.name = "PssApiError"; this.status = status; this.payload = payload; this.details = getPssErrorDetails(this); } }

export async function pssApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!sessionInFlight) {
    sessionInFlight = createClient().auth.getSession().finally(() => { sessionInFlight = null; });
  }
  const { data: { session } } = await sessionInFlight;
  if (!session?.access_token) { await expireAuthSession(); throw new Error("Your session has expired. Please sign in again."); }
  const baseUrl = process.env.NEXT_PUBLIC_PSS_API_URL;
  if (!baseUrl) throw new Error("PSS API is not configured.");
  const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes((init.method ?? "GET").toUpperCase());
  const cacheRead = !mutating && init.cache !== "no-store";
  const cacheKey = `${session.user.id}:${path}`;
  let staleValue: T | undefined;
  if (cacheRead) {
    const cached = getCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.value as T;
    if (isSessionCachedRead(path)) {
      try {
        const stored = JSON.parse(sessionStorage.getItem(sessionKey(session.user.id, path)) ?? "null") as { expiresAt?: number; value?: T } | null;
        if (stored?.expiresAt && stored.expiresAt > Date.now() && stored.value !== undefined) {
          getCache.set(cacheKey, { expiresAt: stored.expiresAt, value: stored.value });
          return stored.value;
        }
        if (stored?.expiresAt && stored.value !== undefined && Date.now() - stored.expiresAt <= STALE_SESSION_CACHE_TTL_MS) staleValue = stored.value;
      } catch { /* session storage is an optional acceleration layer */ }
    }
    const pending = getInFlight.get(cacheKey);
    if (pending) return pending as Promise<T>;
  }
  const request = (async () => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  try {
    const endpoint = `${baseUrl.replace(/\/$/, "")}${path}`;
    const idempotencyKey = mutating ? (new Headers(init.headers).get("Idempotency-Key") ?? crypto.randomUUID()) : undefined;
    const requestHeaders = (accessToken: string) => ({ Authorization: `Bearer ${accessToken}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}), ...init.headers });
    let response = await fetch(endpoint, { ...init, signal: controller.signal, headers: requestHeaders(session.access_token) });
    if (response.status === 401) {
      const refreshed = await createClient().auth.refreshSession();
      const refreshedToken = refreshed.data.session?.access_token;
      if (refreshedToken) response = await fetch(endpoint, { ...init, signal: controller.signal, headers: requestHeaders(refreshedToken) });
      else { await expireAuthSession(); throw new PssApiError("Your session has expired. Please sign in again.", 401, { error: { category: "auth", user_safe_message: "Your session has expired. Please sign in again." } }); }
    }
    const payload = await response.json().catch(() => ({})) as T & { error?: { message?: string; user_safe_message?: string } };
    if (response.status === 401) { await expireAuthSession(); throw new PssApiError("Your session has expired. Please sign in again.", 401, payload); }
    if (!response.ok) throw new PssApiError(payload.error?.user_safe_message || payload.error?.message || `Request failed (${response.status}).`, response.status, payload);
    if (cacheRead) {
      const expiresAt = Date.now() + GET_CACHE_TTL_MS;
      getCache.set(cacheKey, { expiresAt, value: payload });
      if (isSessionCachedRead(path)) {
        try { const serialized = JSON.stringify({ expiresAt: Date.now() + SESSION_CACHE_TTL_MS, value: payload }); if (serialized.length <= MAX_SESSION_CACHE_BYTES) sessionStorage.setItem(sessionKey(session.user.id, path), serialized); } catch { /* ignore quota or privacy-mode failures */ }
      }
    } else if (mutating) {
      getCache.clear();
      if (path.startsWith("/v1/notifications/")) {
        // After a confirmed per-notification write, don't rehydrate the
        // dashboard from its old recent-unread snapshot.
        try {
          const prefix = sessionKey(session.user.id, "/v1/dashboard/summary");
          for (let i = sessionStorage.length - 1; i >= 0; i--) {
            const key = sessionStorage.key(i);
            if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
          }
        } catch { /* optional browser storage */ }
      }
    }
    return payload;
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === "AbortError") throw new PssApiError("The production API timed out. Check the Worker deployment and try again.", 408, { error: { code: "PROVIDER_TIMEOUT" } });
    throw caught;
  } finally { window.clearTimeout(timeout); }
  })();
  if (cacheRead) {
    getInFlight.set(cacheKey, request);
    void request.finally(() => getInFlight.delete(cacheKey)).catch(() => undefined);
  }
  if (staleValue !== undefined) {
    void request.catch(() => undefined);
    return (staleValue && typeof staleValue === "object" ? { ...(staleValue as Record<string, unknown>), stale_data: true } : staleValue) as T;
  }
  return request;
}
