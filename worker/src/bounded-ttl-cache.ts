/** Isolate-local, bounded TTL/LRU cache. Correctness never depends on hits. */
export class BoundedTtlCache<T extends { expiresAt: number }> {
  private readonly entries = new Map<string, T>();
  constructor(private readonly capacity: number, private readonly now = Date.now) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error("Invalid cache capacity");
  }
  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (!value) return undefined;
    this.entries.delete(key);
    if (value.expiresAt <= this.now()) return undefined;
    // Promote only live entries, never extend their absolute TTL.
    this.entries.set(key, value);
    return value;
  }
  set(key: string, value: T): void {
    this.entries.delete(key);
    if (value.expiresAt <= this.now()) return;
    // Evict expired keys under capacity pressure, then oldest recently used.
    if (this.entries.size >= this.capacity) {
      const now = this.now();
      for (const [existingKey, existing] of this.entries) {
        if (existing.expiresAt <= now) this.entries.delete(existingKey);
      }
    }
    while (this.entries.size >= this.capacity) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    this.entries.set(key, value);
  }
  clear(): void { this.entries.clear(); }
  get size(): number { return this.entries.size; }
}

/** Cache partitions are unambiguous and include the complete effective auth state. */
export function dashboardCacheKey(auth: {
  userId?: string; clientId?: string; apiKeyId?: string; audience: string; system: boolean;
  clientIds: Iterable<string>; roles: Iterable<string>; scopes: Iterable<string>;
  permissions: Iterable<string>; revokedPermissions?: Iterable<string>;
}, view: string, collections: Iterable<string>): string {
  return JSON.stringify([
    auth.userId ?? null, auth.clientId ?? null, auth.apiKeyId ?? null, auth.audience, auth.system,
    [...auth.clientIds].sort(), [...auth.roles].sort(), [...auth.scopes].sort(),
    [...auth.permissions].sort(), [...(auth.revokedPermissions ?? [])].sort(), view,
    [...collections].sort(),
  ]);
}
