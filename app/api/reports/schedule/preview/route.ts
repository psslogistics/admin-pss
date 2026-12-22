import { NextResponse } from "next/server";
import { requireEmployeeAccess } from "@/lib/auth/server";
import { emailReportRecipient, validScheduleTimezone } from "@/lib/employee-workspace-state";
import { createClient } from "@/lib/supabase/server";

const frequencies = new Set(["daily", "weekly", "monthly"]);
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

function errorResponse(status: number, code: string, userMessage: string, technicalMessage = userMessage) {
  const requestId = crypto.randomUUID();
  return NextResponse.json({ error: { category: status === 403 ? "permission" : status >= 500 ? "server" : "request", code, user_safe_message: userMessage, technical_message: technicalMessage, retryable: false, stale_data: false, request_id: requestId } }, { status, headers: { "x-request-id": requestId } });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const claims = await supabase.auth.getClaims();
  if (!claims.data?.claims?.sub) return errorResponse(401, "AUTHENTICATION_REQUIRED", "Your session is missing or expired.");

  const actor = await requireEmployeeAccess();
  const { data: allowed, error: permissionError } = await supabase.rpc("has_permission", { required_permission: "admin.reports.schedule" });
  if (permissionError) return errorResponse(500, "REPORT_SCHEDULE_PERMISSION_CHECK_FAILED", "The report scheduling permission could not be checked.", permissionError.message);
  if (!allowed) return errorResponse(403, "REPORT_SCHEDULE_PERMISSION_DENIED", "You do not have permission to schedule reports.");

  let payload: { report?: unknown; frequency?: unknown; time?: unknown; timezone?: unknown; delivery?: unknown; recipientEmail?: unknown; clientId?: unknown };
  try { payload = await request.json(); } catch { return errorResponse(400, "REPORT_SCHEDULE_PAYLOAD_INVALID", "Provide a valid JSON scheduling request."); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return errorResponse(400, "REPORT_SCHEDULE_PAYLOAD_INVALID", "Provide a JSON scheduling object.");
  const report = payload.report === "shipments" ? payload.report : null;
  const frequency = typeof payload.frequency === "string" && frequencies.has(payload.frequency) ? payload.frequency : null;
  const time = typeof payload.time === "string" && timePattern.test(payload.time) ? payload.time : null;
  const timezone = validScheduleTimezone(payload.timezone) ? payload.timezone : null;
  const recipientEmail = emailReportRecipient(payload.delivery, payload.recipientEmail);
  const clientId = typeof payload.clientId === "string" && payload.clientId.trim() ? payload.clientId.trim() : undefined;
  if (!clientId || !report || !frequency || !time || !timezone || !recipientEmail) {
    return errorResponse(400, "REPORT_SCHEDULE_PAYLOAD_INVALID", "Choose a shipment report, frequency, time, timezone, and one valid email recipient. Email is the only automated report delivery method.");
  }
  if (!actor.assignedClientIds.includes(clientId) || !actor.permissions.includes("admin.reports.view") || !actor.permissions.includes("admin.reports.export")) return errorResponse(403, "REPORT_SCHEDULE_CLIENT_SCOPE_DENIED", "This client is outside your assigned scope.");

  return NextResponse.json({ ok: true, dryRun: true, scheduleCreated: false, externalDeliveryStarted: false, validated: { report, frequency, time, timezone, delivery: "email", recipientEmail, clientId }, message: "Schedule syntax validated only. This does not approve the recipient or create a recurring job; use the Email schedules panel." });
}
