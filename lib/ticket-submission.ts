/** One in-flight creation; retries of the same payload must reuse its key. */
export function createTicketSubmission(makeKey: () => string = () => crypto.randomUUID()) {
  let active = false;
  const pending = new Map<string, string>();
  return {
    begin(signature: string) {
      if (active) return null;
      const key = pending.get(signature) ?? makeKey();
      pending.set(signature, key);
      active = true;
      return key;
    },
    finish(signature: string, accepted: boolean) {
      if (accepted) pending.delete(signature);
      active = false;
    },
  };
}
