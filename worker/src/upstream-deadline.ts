/** A hard deadline covers both the fetch headers and body consumption. */
export class UpstreamTimeoutError extends Error {
  constructor() { super("UPSTREAM_TIMEOUT"); this.name = "UpstreamTimeoutError"; }
}

export async function withUpstreamDeadline<T>(timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first so the stable error wins even if the fetch aborts immediately.
      reject(new UpstreamTimeoutError());
      controller.abort();
    }, timeoutMs);
  });
  try {
    // The race also bounds mocks or transports that do not respect AbortSignal.
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
