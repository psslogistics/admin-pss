import { createClient } from "@/lib/supabase/client";
import { getPssErrorDetails, type PssErrorDetails } from "@/lib/pss-error-details";
export { getPssErrorDetails } from "@/lib/pss-error-details";
export type { PssErrorCategory, PssErrorDetails } from "@/lib/pss-error-details";

const GET_CACHE_TTL_MS = 15_000;
const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 45_000;
const MAX_CACHE_ENTRIES = 32;
const getCache = new Map<string, { expiresAt: number; value: unknown }>();
const getInFlight = new Map<string, Promise<unknown>>();
let readGeneration = 0;
let sessionGeneration = 0;
let activeActor: string | null = null;
let workspaceActor: string | null = null;
let signedOut = false;
let authExpiryInFlight: Promise<void> | null = null;
let sessionInFlight: ReturnType<ReturnType<typeof createClient>["auth"]["getSession"]> | null = null;

function clearLegacySessionCache() {
  if (typeof window === "undefined") return;
  // Earlier versions persisted authenticated dashboard snapshots. Never
  // rehydrate authorization or client records from browser storage.
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const key = window.sessionStorage.key(i);
      if (key?.startsWith("pss-api:")) window.sessionStorage.removeItem(key);
    }
  } catch { /* Storage can be disabled. */ }
}

export function clearPssReadCaches() {
  readGeneration++;
  getCache.clear();
  getInFlight.clear();
  clearLegacySessionCache();
}

function resetActorState() {
  sessionGeneration++;
  activeActor = null;
  sessionInFlight = null;
  clearPssReadCaches();
}

export function clearPssSession() { signedOut = true; resetActorState(); }

/** Bind requests to the trusted server-layout identity, not a later browser session. */
export function bindPssWorkspaceActor(actor: string | null) {
  if (workspaceActor !== actor || signedOut) resetActorState();
  workspaceActor = actor;
  signedOut = false;
}

function getSession() {
  if (sessionInFlight) return sessionInFlight;
  const pending = createClient().auth.getSession();
  sessionInFlight = pending;
  void pending.finally(() => { if (sessionInFlight === pending) sessionInFlight = null; }).catch(() => undefined);
  return pending;
}

const expireAuthSession = () => {
  if (authExpiryInFlight) return authExpiryInFlight;
  clearPssSession();
  authExpiryInFlight = (async () => {
    try { await createClient().auth.signOut({ scope: "local" }); } catch { /* Local session may already be invalid. */ }
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("pss-auth-expired"));
  })().finally(() => { authExpiryInFlight = null; });
  return authExpiryInFlight;
};

export class PssApiError extends Error {
  readonly status: number;
  readonly payload: unknown;
  readonly details: PssErrorDetails;
  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "PssApiError";
    this.status = status;
    this.payload = payload;
    this.details = getPssErrorDetails(this);
  }
}

function accountChanged() {
  const message = "Your account changed. Reopen this workspace before continuing.";
  return new PssApiError(message, 401, { error: { category: "auth", user_safe_message: message, retryable: false } });
}
function sessionExpired() {
  const message = "Your session has expired. Please sign in again.";
  return new PssApiError(message, 401, { error: { category: "auth", user_safe_message: message } });
}

export async function pssApi<T>(path: string, { expectedUserId, ...init }: RequestInit & { expectedUserId?: string } = {}): Promise<T> {
  if (signedOut) throw sessionExpired();
  const startingGeneration = sessionGeneration;
  const { data: { session } } = await getSession();
  if (startingGeneration !== sessionGeneration) throw accountChanged();
  if (!session?.access_token) { await expireAuthSession(); throw sessionExpired(); }
  const actor = session.user.id;
  if ((expectedUserId && actor !== expectedUserId) || (workspaceActor && actor !== workspaceActor)) throw accountChanged();
  if (activeActor === null) { clearPssReadCaches(); activeActor = actor; }
  else if (activeActor !== actor) {
    resetActorState();
    activeActor = actor;
  }
  const actorGeneration = sessionGeneration;
  const baseUrl = process.env.NEXT_PUBLIC_PSS_API_URL;
  if (!baseUrl) throw new Error("PSS API is not configured.");
  // Accept only relative internal API paths; never send a bearer credential
  // to something which a caller may have mistaken for an external URL.
  if (!path.startsWith("/v1/") || path.startsWith("//") || path.includes("\\") || /[\r\n]/.test(path)) throw new Error("Invalid PSS API path.");
  const method = (init.method ?? "GET").toUpperCase();
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(method);
  const providerRefresh = !mutating && /[?&](?:refresh|refresh_provider)=1(?:&|$)/.test(path);
  const ordinaryGet = method === "GET" && !providerRefresh && init.cache !== "no-store" && !init.signal && !init.headers;
  // Only stable carrier capability metadata may survive a completed GET for
  // a short period. Authorization, shipments, tasks, clients, finance, and
  // account-specific data are fetched fresh; identical simultaneous GETs
  // still share one request. Never persist API payloads to sessionStorage.
  const cacheRead = ordinaryGet && path === "/v1/provider-capabilities";
  const cacheKey = `${actor}:${session.access_token}:${path}`;
  if (ordinaryGet) {
    const cached = cacheRead ? getCache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) return cached.value as T;
    const pending = getInFlight.get(cacheKey);
    if (pending) return pending as Promise<T>;
  }

  const requestGeneration = readGeneration;
  const currentActor = async () => {
    if (actorGeneration !== sessionGeneration) throw accountChanged();
    const { data } = await getSession();
    if (actorGeneration !== sessionGeneration || data.session?.user.id !== actor) throw accountChanged();
  };
  const request = (async () => {
    const controller = new AbortController();
    const artifactRequest = /^\/v1\/shipments\/[^/]+\/(?:label|sticker)(?:\?|$)/.test(path);
    const timeout = globalThis.setTimeout(() => controller.abort(), mutating || providerRefresh || artifactRequest ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
    const cancel = () => controller.abort();
    if (init.signal?.aborted) cancel();
    else init.signal?.addEventListener("abort", cancel, { once: true });
    try {
      const endpoint = `${baseUrl.replace(/\/$/, "")}${path}`;
      const idempotencyKey = mutating ? new Headers(init.headers).get("Idempotency-Key") ?? crypto.randomUUID() : undefined;
      const requestHeaders = (accessToken: string) => {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${accessToken}`);
        if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
        if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
        return headers;
      };
      const send = (token: string) => fetch(endpoint, { ...init, cache: "no-store", signal: controller.signal, headers: requestHeaders(token) });
      let response = await send(session.access_token);
      if (response.status === 401) {
        await currentActor();
        const refreshed = await createClient().auth.refreshSession();
        if (actorGeneration !== sessionGeneration || (refreshed.data.session && refreshed.data.session.user.id !== actor)) throw accountChanged();
        const refreshedToken = refreshed.data.session?.access_token;
        if (!refreshedToken) { await expireAuthSession(); throw sessionExpired(); }
        response = await send(refreshedToken);
      }
      const payload = await response.json().catch(() => null) as (T & { ok?: boolean; error?: { message?: string; user_safe_message?: string } }) | null;
      await currentActor();
      if (response.status === 401) { await expireAuthSession(); throw sessionExpired(); }
      if (!response.ok) throw new PssApiError(payload?.error?.user_safe_message || payload?.error?.message || `Request failed (${response.status}).`, response.status, payload);
      // A login page, proxy response or malformed 2xx must not be accepted
      // as an operational success. The Worker contract always returns ok:true.
      if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.ok !== true) {
        const message = mutating ? "The server did not confirm the operation. Check existing records before retrying." : "The server returned an invalid response. Refresh and try again.";
        throw new PssApiError(message, 502, { error: { category: "server", user_safe_message: message, retryable: !mutating } });
      }
      if (cacheRead && requestGeneration === readGeneration) {
        // Bound memory even if many access tokens rotate.
        if (getCache.size >= MAX_CACHE_ENTRIES) getCache.delete(getCache.keys().next().value!);
        getCache.set(cacheKey, { expiresAt: Date.now() + GET_CACHE_TTL_MS, value: payload });
      }
      return payload;
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        const message = mutating ? "The operation was interrupted. Check existing records before retrying." : "The request was interrupted. Refresh and try again.";
        throw new PssApiError(message, 408, { error: { category: "network", code: "PROVIDER_TIMEOUT", user_safe_message: message, retryable: !mutating } });
      }
      throw caught;
    } finally {
      // Invalidate even on an ambiguous write or provider refresh: the
      // server may have committed before the response was lost.
      if (mutating || providerRefresh) clearPssReadCaches();
      globalThis.clearTimeout(timeout);
      init.signal?.removeEventListener("abort", cancel);
    }
  })();
  if (ordinaryGet) {
    getInFlight.set(cacheKey, request);
    void request.finally(() => { if (getInFlight.get(cacheKey) === request) getInFlight.delete(cacheKey); }).catch(() => undefined);
  }
  return request;
}
