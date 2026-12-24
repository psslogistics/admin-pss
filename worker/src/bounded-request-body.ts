// Enforce the actual UTF-8/body byte limit while reading a request, not after a
// platform arrayBuffer()/text() has buffered an untrusted stream. Keep memory
// proportional to bytes received, including streams split into tiny chunks.
export function cancelRequestBody(request: Request): void {
  try { if (request.body && !request.body.locked) void request.body.cancel().catch(() => undefined); } catch { /* best effort */ }
}
export async function readBoundedRequestBytes(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("INVALID_REQUEST_BODY");
  const declared = request.headers.get("content-length");
  // Header is only a fast rejection hint; it is never used as the actual size.
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    cancelRequestBody(request);
    throw new Error("PAYLOAD_TOO_LARGE");
  }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let ended = false, total = 0;
  let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  try {
    if (request.bodyUsed) throw new Error("INVALID_REQUEST_BODY");
    if (!request.body) return bytes;
    reader = request.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) { ended = true; return bytes.subarray(0, total); }
      if (!(value instanceof Uint8Array)) throw new Error("INVALID_REQUEST_BODY");
      // Test before copying or decoding the next chunk, including multibyte text.
      if (value.byteLength > maxBytes - total) throw new Error("PAYLOAD_TOO_LARGE");
      if (!value.byteLength) continue;
      const needed = total + value.byteLength;
      if (needed > bytes.byteLength) {
        const capacity = Math.min(maxBytes, Math.max(needed, 8192, bytes.byteLength * 2));
        const next = new Uint8Array(capacity);
        next.set(bytes.subarray(0, total));
        bytes = next;
      }
      bytes.set(value, total);
      total = needed;
    }
  } catch (caught) {
    if (caught instanceof Error && caught.message === "PAYLOAD_TOO_LARGE") throw new Error("PAYLOAD_TOO_LARGE");
    throw new Error("INVALID_REQUEST_BODY");
  } finally {
    if (reader) {
      if (!ended) {
        // Do not await cancellation: a hostile/custom stream could never settle.
        try { void reader.cancel().catch(() => undefined); } catch { /* best effort */ }
      }
      try { reader.releaseLock(); } catch { /* already released */ }
    }
  }
}
export async function readBoundedRequestText(request:Request,maxBytes:number):Promise<string> {
  // Decode once so split multibyte sequences and a leading BOM preserve valid
  // decoded-text semantics; malformed UTF-8 must not mutate a record or password.
  const bytes=await readBoundedRequestBytes(request,maxBytes);
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{throw new Error("INVALID_REQUEST_BODY");}
}