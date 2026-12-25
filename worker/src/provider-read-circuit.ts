/** Circuit breaking is an isolate-local optimization, not shipment state.
 * Never gate carrier create, cancel, pickup alignment, document download or
 * booking reconciliation. Scope by verified caller/client + account + operation. */
const READ_OPERATIONS = new Set(["tracking", "serviceability", "serviceability_route", "pickup_status", "pickup_slots", "freight_charges"]);
export function providerReadCircuitKey(provider: string, operation: string, clientId?: string, accountId?: string | null): string | null {
  if (!READ_OPERATIONS.has(operation) || !clientId || !accountId) return null;
  return JSON.stringify([provider, clientId, accountId, operation]);
}
type Outcome = "transient" | "completed" | "neutral";
type State = { failures: number; openUntil: number; probe: boolean; epoch: number; observedAt: number };
type Ticket = { key: string; state: State; epoch: number };
type Admission = { allowed: true; ticket: Ticket } | { allowed: false; retryAfterMs: number };
export class ProviderReadCircuit {
  private readonly states = new Map<string, State>();
  constructor(private readonly capacity = 512, private readonly threshold = 3, private readonly cooldownMs = 20_000, private readonly now = () => Date.now()) {}
  begin(key: string): Admission {
    const now = this.now();
    let state = this.states.get(key);
    if (state && now - state.observedAt > 5 * 60_000) {
      this.states.delete(key);
      state = undefined;
    }
    if (!state) {
      // Eviction cannot block or authorize a shipment; losing circuit state
      // only allows the read attempt to go through the existing policy checks.
      while (this.states.size >= this.capacity) {
        const oldest = this.states.keys().next();
        if (oldest.done) break;
        this.states.delete(oldest.value);
      }
      state = { failures: 0, openUntil: 0, probe: false, epoch: 0, observedAt: now };
      this.states.set(key, state);
    } else {
      this.states.delete(key); this.states.set(key, state);
    }
    if (state.openUntil > now || state.probe) return { allowed: false, retryAfterMs: Math.max(1, state.openUntil - now, state.probe ? 1000 : 0) };
    if (state.openUntil !== 0) state.probe = true;
    state.observedAt = now;
    return { allowed: true, ticket: { key, state, epoch: state.epoch } };
  }
  finish(ticket: Ticket, outcome: Outcome): void {
    const state = this.states.get(ticket.key);
    // An evicted generation or concurrent result from before a trip cannot
    // accidentally close/reopen a circuit belonging to a newer probe.
    if (!state || state !== ticket.state || state.epoch !== ticket.epoch) return;
    const now = this.now();
    state.observedAt = now;
    const probe = state.probe;
    state.probe = false;
    if (outcome === "neutral" && !probe) return;
    if (outcome === "completed" || outcome === "neutral") {
      state.failures = 0; state.openUntil = 0;
      return;
    }
    state.failures += 1;
    if (probe || state.failures >= this.threshold) {
      state.openUntil = now + this.cooldownMs;
      state.epoch += 1;
    }
  }
  get size() { return this.states.size; }
}

export function providerReadOutcome(result: { status?: string; providerStatus?: unknown; error?: unknown }): Outcome {
  const code = Number(result.providerStatus ?? 0);
  if (result.status === "failed" && (code === 408 || code === 429 || code >= 500 ||
      result.error === "provider_timeout" || (code === 0 && result.error === "provider_request_failed"))) return "transient";
  // Explicit carrier responses (including 404, denial or unserviceable) end
  // the transport failure streak, never turn a business denial into success.
  if (code >= 100 || result.status === "accepted") return "completed";
  return "neutral";
}
