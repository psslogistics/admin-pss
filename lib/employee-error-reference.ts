/** Next server errors may carry an opaque digest. Never expose raw exception
 * messages, stacks, query strings, or arbitrary diagnostic payloads. */
export function safeEmployeeErrorReference(digest: unknown): string | undefined {
  return typeof digest === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(digest) ? digest : undefined;
}
