const TARGETS: Record<string, readonly string[]> = {
  "ops.draft.workflow": ["ticket-sla","booking-retry","provider-references","billing-deferred","provider-weight","tracking-refresh","pickup-refresh","new-process"],
  "ops.draft.notifications": ["shipments","operations","finance","support","other-event"],
  "ops.draft.channels": ["email","whatsapp","sms"],
  "ops.draft.settings": ["retention-policy","report-timezone","wallet-approval","operational-alerts","other-settings"],
};
const DRAFT_KINDS = new Set(Object.keys(TARGETS));
const containsCredential = (value: string) => /(?:\b(?:password|token|secret|api[_ -]?key|authorization|credential)\b\s*[:=]\s*\S|\bbearer\s+[A-Za-z0-9._-]{6,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/i.test(value);
export const isOperationsDraftKind = (kind: string) => kind.toLowerCase().startsWith("ops.draft.");
export const isKnownOperationsDraft = (kind: string) => DRAFT_KINDS.has(kind);

export function validOperationsDraft(input: Record<string, unknown>): boolean {
  const kind = typeof input.kind === "string" ? input.kind.trim() : "";
  if (!isKnownOperationsDraft(kind) || input.client_id != null || (input.meta != null && input.meta !== "")) return false;
  if (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 100) return false;
  if (input.detail != null && (typeof input.detail !== "string" || input.detail.length > 500)) return false;
  if (input.status !== "draft" && input.status !== "archived") return false;
  const p = input.payload;
  if (!p || typeof p !== "object" || Array.isArray(p) || Object.keys(p).sort().join(",") !== "enabled,proposal,target,version") return false;
  const obj = p as Record<string, unknown>;
  return obj.version === 1 && obj.enabled === false &&
    typeof obj.target === "string" && TARGETS[kind].includes(obj.target) &&
    typeof obj.proposal === "string" && obj.proposal.trim().length > 0 && obj.proposal.trim().length <= 500 && !containsCredential(obj.proposal) && !containsCredential(input.title) && !containsCredential(String(input.detail ?? ""));
}
