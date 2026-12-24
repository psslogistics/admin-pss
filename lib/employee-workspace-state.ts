// Shared transformations used by the authenticated employee workspace.
export function summaryCollectionsForPath(pathname: string) {
  if (pathname === "/dashboard") return "shipments,tickets,notifications,tasks,activity,preferences";
  if (pathname.startsWith("/dashboard/myClients")) return "shipments,tickets,notifications,preferences";
  if (pathname.startsWith("/dashboard/shipments") || pathname.startsWith("/dashboard/tracking")) return "shipments,notifications,preferences";
  if (pathname.startsWith("/dashboard/support")) return "tickets,notifications,preferences";
  if (pathname.startsWith("/dashboard/myTasks")) return "tasks,notifications,preferences";
  if (pathname.startsWith("/dashboard/myActivity")) return "activity,notifications,preferences";
  if (pathname.startsWith("/dashboard/settings")) return "preferences,notifications";
  return "notifications,preferences";
}
export function ticketStatus(value: unknown): "Open" | "In progress" | "Waiting" | "Resolved" | "Closed" | "Escalated" {
  const normalized = String(value ?? "").toLowerCase().replaceAll(" ", "_");
  switch (normalized) { case "in_progress": return "In progress"; case "waiting_for_client": case "waiting": return "Waiting"; case "resolved": return "Resolved"; case "closed": return "Closed"; case "escalated": return "Escalated"; default: return "Open"; }
}
export function ticketPriority(value: unknown): "Urgent" | "High" | "Normal" {
  switch (String(value ?? "").toLowerCase()) { case "urgent": return "Urgent"; case "high": return "High"; default: return "Normal"; }
}
export function dueDateInput(dueAt: string | null | undefined) {
  if (!dueAt) return "";
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  return ["year", "month", "day"].map(key => parts.find(part => part.type === key)?.value).join("-");
}
export function recordedShipmentWeight(row: { total_weight_kg?: number; weight_override_kg?: number }) {
  const valid = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
  return valid(row.weight_override_kg) ? row.weight_override_kg! : valid(row.total_weight_kg) ? row.total_weight_kg! : null;
}
// D1 timestamps without an explicit offset are UTC, not the browser's timezone.
function utcTicketTimestamp(value: string) {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value) ? value.replace(" ", "T") + "Z" : value;
  return Date.parse(normalized);
}
export function ticketSla(ticket: { status: string; createdAt: string; priority?: string; slaDueAt?: string | null; escalationState?: string }, now = Date.now()) {
  if (ticket.status === "Resolved" || ticket.status === "Closed") return { state: "Healthy" as const, label: ticket.status };
  if (ticket.status === "Escalated" || ticket.escalationState?.toLowerCase() === "escalated") return { state: "Escalated" as const, label: "Escalated to Super Admin" };
  if (ticket.escalationState?.toLowerCase() === "overdue") return { state: "Escalated" as const, label: "SLA exceeded — escalation due" };
  const hours = ticket.priority === "Urgent" ? 4 : ticket.priority === "High" ? 8 : 24;
  const created = utcTicketTimestamp(ticket.createdAt);
  // Older callers may omit the deadline; a persisted null explicitly means
  // no verified deadline exists. Never replace a persisted deadline.
  const deadline = ticket.slaDueAt === undefined ? created + hours * 3600000 : ticket.slaDueAt ? utcTicketTimestamp(ticket.slaDueAt) : NaN;
  if (!Number.isFinite(deadline)) return { state: "Due soon" as const, label: "SLA date unavailable" };
  const remaining = Math.max(0, deadline - now);
  const duration = Number.isFinite(created) && deadline > created ? deadline - created : hours * 3600000;
  const state = now >= deadline ? "Escalated" as const : remaining <= duration / 4 ? "Due soon" as const : "Healthy" as const;
  return { state, label: state === "Escalated" ? "SLA exceeded — escalation due" : `${Math.floor(remaining / 3600000)}h ${Math.floor((remaining % 3600000) / 60000)}m remaining` };
}

export function validScheduleTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  try { new Intl.DateTimeFormat("en-IN", { timeZone: value }).format(new Date(0)); return true; } catch { return false; }
}

export function emailReportRecipient(delivery: unknown, recipient: unknown): string | null {
  if (delivery !== "email" || typeof recipient !== "string") return null;
  const email = recipient.trim();
  return email.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) ? email : null;
}
