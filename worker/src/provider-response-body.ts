import { UpstreamTimeoutError, withUpstreamDeadline } from "./upstream-deadline";

/** Bound untrusted provider bytes and stalled streams; cancel without waiting on
 * an uncooperative underlying cancellation operation. Never auto-repeat writes. */
export async function readProviderResponseBytes(response: Response, maxBytes: number, timeoutMs: number): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > maxBytes) {
    void response.body?.cancel("provider_response_too_large").catch(() => undefined);
    throw new Error("provider_response_too_large");
  }
  try {
    return await withUpstreamDeadline(timeoutMs, async signal => {
      if (!response.body) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > maxBytes) throw new Error("provider_response_too_large");
        return bytes;
      }
      const reader = response.body.getReader();
      const cancel = () => { void reader.cancel("provider_timeout").catch(() => undefined); };
      signal.addEventListener("abort", cancel, { once: true });
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (!signal.aborted) {
          const part = await reader.read();
          if (signal.aborted) throw new Error("provider_timeout");
          if (part.done) break;
          total += part.value.byteLength;
          if (total > maxBytes) {
            void reader.cancel("provider_response_too_large").catch(() => undefined);
            throw new Error("provider_response_too_large");
          }
          chunks.push(part.value);
        }
        if (signal.aborted) throw new Error("provider_timeout");
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        return bytes;
      } finally {
        signal.removeEventListener("abort", cancel);
        reader.releaseLock();
      }
    });
  } catch (caught) {
    if (caught instanceof UpstreamTimeoutError) throw new Error("provider_timeout");
    throw caught;
  }
}
