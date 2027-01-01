"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { summaryCollectionsForPath, ticketStatus, ticketPriority, ticketSla, dueDateInput } from "@/lib/employee-workspace-state";
import { fetchEmployeeTaskPages, fetchEmployeeTicketPages, fetchEmployeeTicketMessagePages, type TaskCoverage } from "@/lib/employee-task-pagination";
import { createNotificationReadRequests } from "@/lib/employee-notifications";
import { createTicketSubmission } from "@/lib/ticket-submission";
import { createClient } from "@/lib/supabase/client";
import { verifiedEmployeeProfileWrite } from "@/lib/employee-profile-write";
import { isAdminPermission, type PermissionKey } from "@/lib/admin-permissions";
import { initialSettings, type AssignedClient, type DemoEmployee, type DemoNotification, type DemoShipment, type DemoTicket, type EmployeeActivity, type EmployeeSettings, type EmployeeTask, type TaskPriority, type TaskStatus, type TicketStatus } from "@/lib/employee-data";
import { bindPssWorkspaceActor, getPssErrorDetails, pssApi } from "@/lib/pss-api";

type EmployeeState = { employeeId: string; profile: DemoEmployee; tasks: EmployeeTask[]; tickets: DemoTicket[]; notifications: DemoNotification[]; activity: EmployeeActivity[]; settings: EmployeeSettings; shipments: DemoShipment[] };
type InitialIdentity = { id: string; name: string; email: string; employeeId: string; workspace: string; role: string; assignedClientIds?: string[]; assignedClients?: AssignedClient[] };
type EmployeeContextValue = EmployeeState & { hydrated: boolean; taskCoverage: TaskCoverage | null; ticketCoverage: TaskCoverage | null; bootstrapError: string; ticketMessagesError: string; employees: DemoEmployee[]; clients: AssignedClient[]; can: (permission: PermissionKey) => boolean; loadTicketMessages: (id: string) => Promise<{ error?: string; warning?: string }>; saveTask: (task: EmployeeTask) => Promise<{ error?: string }>; updateTask: (id: string, patch: Partial<EmployeeTask>) => Promise<{ error?: string }>; saveTicket: (ticket: DemoTicket, idempotencyKey: string) => Promise<{ error?: string }>; updateTicket: (id: string, patch: Partial<DemoTicket>) => Promise<{ error?: string }>; replyToTicket: (id: string, body: string) => Promise<{ error?: string }>; markNotificationRead: (id: string) => Promise<{ error?: string }>; addActivity: (title: string, detail: string, tone?: EmployeeActivity["tone"]) => Promise<{ error?: string }>; updateSettings: (patch: Partial<EmployeeSettings>) => Promise<{ error?: string }>; updateProfile: (patch: Partial<Pick<DemoEmployee, "name" | "phone">>) => Promise<{ error?: string }>; getVisibleClients: () => AssignedClient[]; getVisibleTickets: () => DemoTicket[] };
const emptyProfile: DemoEmployee = { id: "authenticated", name: "Authenticated employee", initials: "AE", role: "Employee", email: "", employeeId: "", workspace: "", assignedClientIds: [], permissions: [], panelRole: "admin" };
const actionError = (error: unknown, fallback: string) => getPssErrorDetails(error, fallback).message;
const defaultState = (): EmployeeState => ({ employeeId: emptyProfile.id, profile: emptyProfile, tasks: [], tickets: [], notifications: [], activity: [], settings: initialSettings, shipments: [] });
const EmployeeContext = createContext<EmployeeContextValue | null>(null);
const noPermissions: string[] = [];
function initials(name: string) { return name.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "AE"; }
function permissionSet(rows: Array<{ permission_key?: string }>, allowed: Set<string>) {
  return [...new Set(rows.map((row) => row.permission_key).filter((key): key is PermissionKey => Boolean(key && allowed.has(key) && isAdminPermission(key))))];
}

export function EmployeeProvider({ children, initialIdentity, initialPermissions = noPermissions }: { children: React.ReactNode; initialIdentity?: InitialIdentity; initialPermissions?: string[] }) {
  const initialState = useMemo<EmployeeState>(() => {
    if (!initialIdentity) return defaultState();
    return { ...defaultState(), employeeId: initialIdentity.id, profile: { ...emptyProfile, id: initialIdentity.id, name: initialIdentity.name, initials: initials(initialIdentity.name), role: initialIdentity.role, email: initialIdentity.email, employeeId: initialIdentity.employeeId, workspace: initialIdentity.workspace, assignedClientIds: initialIdentity.assignedClientIds ?? [], permissions: initialPermissions.filter((permission): permission is PermissionKey => isAdminPermission(permission)) } };
  }, [initialIdentity, initialPermissions]);
  const [state, setState] = useState<EmployeeState>(initialState);
  const [clients, setClients] = useState<AssignedClient[]>([]);
  const pathname = usePathname();
  const fullTaskPage = pathname === "/dashboard/myTasks";
  const fullSupportPage = pathname === "/dashboard/support";
  const summaryCollections = summaryCollectionsForPath(pathname);
  const loadKey = fullTaskPage || fullSupportPage ? `full:${summaryCollections}` : summaryCollections;
  // A request object changes for every actual transition, including A → B → A.
  // Comparing a completed load to this object hides old collections in the
  // render itself, rather than clearing state after the browser paints.
  const loadRequest = useMemo(() => ({ initialIdentity, initialPermissions, summaryCollections, fullTaskPage, fullSupportPage, loadKey }), [initialIdentity, initialPermissions, summaryCollections, fullTaskPage, fullSupportPage, loadKey]);
  const [storedTaskCoverage, setTaskCoverage] = useState<TaskCoverage | null>(null);
  const [storedTicketCoverage, setTicketCoverage] = useState<TaskCoverage | null>(null);
  const replySubmission = useRef(createTicketSubmission());
  const notificationRead = useRef(createNotificationReadRequests());
  const messageLoads = useRef(new Map<string, symbol>());
  const [completedRequest, setCompletedRequest] = useState<typeof loadRequest | null>(null);
  const hydrated = completedRequest === loadRequest;
  const taskCoverage = hydrated ? storedTaskCoverage : null;
  const ticketCoverage = hydrated ? storedTicketCoverage : null;
  const [storedBootstrapError, setBootstrapError] = useState("");
  const bootstrapError = hydrated ? storedBootstrapError : "";
  const [ticketMessagesError, setTicketMessagesError] = useState("");
  useEffect(() => { bindPssWorkspaceActor(initialIdentity?.id ?? null); }, [initialIdentity?.id]);
  useEffect(() => {
    let cancelled = false;
    messageLoads.current.clear();
    async function loadEmployee() {
      const supabase = createClient();
      // The dashboard layout has already performed the trusted server-side
      // access check. Read the locally cached session here so the client
      // bootstrap does not add another Supabase network round-trip before its
      // parallel workspace reads begin.
      const user = initialIdentity?.id
        ? { id: initialIdentity.id, email: initialIdentity.email, user_metadata: { full_name: initialIdentity.name } }
        : (await supabase.auth.getSession()).data.session?.user;
      if (!user) { if (!cancelled) { setTaskCoverage(null); setTicketCoverage(null); setBootstrapError("Your authenticated employee session could not be loaded. Sign in again to load production workspace data."); setCompletedRequest(loadRequest); } return; }
      // These reads are independent after the authenticated user is known.
      // Start them together so the employee workspace is not serialized behind
      // unrelated operational panels.
      // The Worker batches the independent employee dashboard collections in
      // one authenticated D1 batch. Ticket messages are only needed after a
      // ticket is opened, so start them in parallel but do not hold the first
      // dashboard paint on the full message table.
      let summaryLoadError = ""; const summaryPromise = pssApi<{ data: { tickets?: Array<Record<string, unknown>>; notifications?: Array<Record<string, unknown>>; shipments?: Array<Record<string, unknown>>; tasks?: Array<Record<string, unknown>>; activity?: Array<Record<string, unknown>>; preferences?: { email_notifications?: number | boolean; task_reminders?: number | boolean; compact_layout?: number | boolean } | null; permissions?: string[] } }>(`/v1/dashboard/summary?collections=${encodeURIComponent(summaryCollections.split(",").filter(item => !(fullTaskPage && item === "tasks") && !(fullSupportPage && item === "tickets")).join(","))}`, { cache: "no-store", expectedUserId: user.id }).catch((error) => { summaryLoadError = getPssErrorDetails(error, "The Admin dashboard summary is temporarily unavailable.").message; return { data: {} as { tickets?: Array<Record<string, unknown>>; notifications?: Array<Record<string, unknown>>; shipments?: Array<Record<string, unknown>>; tasks?: Array<Record<string, unknown>>; activity?: Array<Record<string, unknown>>; preferences?: { email_notifications?: number | boolean; task_reminders?: number | boolean; compact_layout?: number | boolean } | null; permissions?: string[] } }; });
      const [{ data: profile }, { data: employee }, { data: userRoles }, { data: assignments }, { data: catalogue }] = await Promise.all([
        supabase.from("profiles").select("id,email,display_name,phone,company_name").eq("id", user.id).maybeSingle(),
        supabase.from("employee_profiles").select("employee_code,workspace_slug,employment_status").eq("user_id", user.id).maybeSingle(),
        supabase.from("user_roles").select("role_id,is_active,roles(name)").eq("user_id", user.id).eq("is_active", true),
        supabase.from("employee_client_assignments").select("client_id,client_accounts(id,legal_name,status)").eq("employee_user_id", user.id),
        supabase.from("permissions").select("permission_key").eq("panel", "admin").eq("assignable_to_employee", true),
      ]);
      const roles = (userRoles ?? []) as Array<{ role_id?: string; roles?: { name?: string } | { name?: string }[] }>;
      const roleNames = roles.flatMap((item) => Array.isArray(item.roles) ? item.roles.map((role) => role.name) : [item.roles?.name]).filter((name): name is string => Boolean(name));
      const roleIds = roles.map((item) => item.role_id).filter((id): id is string => Boolean(id));
      const [{ data: rolePermissions, error: rolePermissionsError }, { data: overrides }, summaryResult] = await Promise.all([
        roleIds.length ? supabase.from("role_permissions").select("role_id,permission_key").in("role_id", roleIds) : Promise.resolve({ data: [], error: null }),
        supabase.from("employee_permission_overrides").select("permission_key,mode").eq("employee_user_id", user.id),
        summaryPromise,
      ]);
      const allowed = new Set([...initialPermissions, ...(catalogue ?? []).map((item) => item.permission_key)]);
      const summaryPermissions = summaryResult.data?.permissions;
      const apiPermissions = Array.isArray(summaryPermissions) ? summaryPermissions : null;
      const roleBasedPermissions = permissionSet((rolePermissions ?? []) as Array<{ permission_key?: string }>, allowed);
      // The server layout and protected routes use get_auth_context() plus
      // has_permission(). Keep the browser shell on that same snapshot so a
      // direct role query cannot expose a navigation item whose route/API is
      // denied by the authoritative RBAC function.
      const effectivePermissions = new Set<PermissionKey>(
        apiPermissions !== null
          ? apiPermissions.filter((permission): permission is PermissionKey => isAdminPermission(permission))
          : initialIdentity
            ? initialPermissions.filter((permission): permission is PermissionKey => isAdminPermission(permission))
          : roleIds.length > 0 && !rolePermissionsError
            ? roleBasedPermissions
            : [],
      );
      // Keep the Worker response as a fallback for deployments where both the
      // role query and the server snapshot are unavailable.
      if (!initialIdentity && !effectivePermissions.size && apiPermissions?.length) {
        for (const permission of apiPermissions) {
          if (allowed.has(permission) && isAdminPermission(permission)) effectivePermissions.add(permission);
        }
      }
      for (const override of (apiPermissions !== null || initialIdentity ? [] : overrides ?? []) as Array<{ permission_key?: string; mode?: string }>) {
        if (!override.permission_key || !allowed.has(override.permission_key) || !isAdminPermission(override.permission_key)) continue;
        if (override.mode === "grant") effectivePermissions.add(override.permission_key);
        if (override.mode === "revoke") effectivePermissions.delete(override.permission_key);
      }
      const queriedAssignedClientIds = (assignments ?? []).map((item) => item.client_id).filter(Boolean);
      // The server layout has already resolved the same authenticated scope
      // through get_auth_context. Keep that authoritative snapshot when a
      // browser-side RLS read is briefly empty during session restoration.
      const assignedClientIds = initialIdentity ? initialIdentity.assignedClientIds ?? [] : queriedAssignedClientIds;
      const queriedClients: AssignedClient[] = (assignments ?? []).flatMap((item) => { const client = Array.isArray(item.client_accounts) ? item.client_accounts[0] : item.client_accounts; return client ? [{ id: client.id, name: client.legal_name, contact: "", location: "", shipments: 0, status: client.status === "active" ? "Active" : client.status, lastActivity: "Live assignment activity" }] : []; });
      // A transient browser-side RLS read can return no assignment rows while
      // the trusted server layout has already resolved the employee scope.
      // Keep the client cards/count aligned with that server snapshot too.
      const loadedClients = (queriedClients.length ? queriedClients : (initialIdentity?.assignedClients ?? [])).filter(client => assignedClientIds.includes(client.id));
      let pagedTasks: Array<Record<string, unknown>> = [];
      let coverage: TaskCoverage | null = null;
      if (fullTaskPage && effectivePermissions.has("admin.tasks.view") && !summaryLoadError && !cancelled) {
        try {
          const result = await fetchEmployeeTaskPages((offset, limit) => pssApi(`/v1/tasks?limit=${limit}&offset=${offset}`, { cache: "no-store" }), () => cancelled);
          // A task from an unassigned client is never shown even if the server changes its response unexpectedly.
          if (result.rows.some(row => row.client_id ? !assignedClientIds.includes(String(row.client_id)) : row.assigned_to_user_id !== user.id)) throw new Error("The task service returned an unexpected client scope. Refresh to retry.");
          pagedTasks = result.rows; coverage = result.coverage;
        } catch (error) {
          const details = getPssErrorDetails(error, "Task records could not be loaded.");
          coverage = { status: "unavailable", loaded: 0, total: null, message: details.category === "auth" || details.category === "permission" ? details.message : "Task list could not be verified. Refresh to retry; no partial or stale records are shown." };
        }
      }
      let pagedTickets: Array<Record<string, unknown>> = [];
      let supportCoverage: TaskCoverage | null = null;
      if (fullSupportPage && (effectivePermissions.has("admin.support.view") || effectivePermissions.has("admin.tickets.view")) && !summaryLoadError && !cancelled) {
        try {
          const result = await fetchEmployeeTicketPages((offset, limit) => pssApi(`/v1/tickets?limit=${limit}&offset=${offset}`, { cache: "no-store" }), () => cancelled);
          if (result.rows.some(row => typeof row.client_id !== "string" || !assignedClientIds.includes(row.client_id))) throw new Error("The ticket service returned an unexpected client scope. Refresh to retry.");
          pagedTickets = result.rows; supportCoverage = result.coverage;
        } catch (error) {
          const details = getPssErrorDetails(error, "Ticket records could not be loaded.");
          supportCoverage = { status: "unavailable", loaded: 0, total: null, message: details.category === "auth" || details.category === "permission" ? details.message : "Ticket list could not be verified. Refresh to retry; no partial or stale records are shown." };
        }
      }
      let liveTickets: DemoTicket[] = []; let liveNotifications: DemoNotification[] = []; let liveShipments: DemoShipment[] = []; let liveTasks: EmployeeTask[] = []; let liveActivity: EmployeeActivity[] = [];
      let liveSettings: EmployeeSettings = initialSettings;
      try {
        const summary = summaryResult.data ?? {};
        const ticketRows = fullSupportPage ? pagedTickets : summary.tickets ?? [];
        const notificationRows = summary.notifications ?? [];
        const shipmentRows = summary.shipments ?? [];
        const taskRows = fullTaskPage ? pagedTasks : summary.tasks ?? [];
        const activityRows = summary.activity ?? [];
        liveTickets = ticketRows.map((row) => ({ id: String(row.id), shipmentId: typeof row.shipment_id === "string" ? row.shipment_id : undefined, assignedTo: typeof row.assigned_to_user_id === "string" ? row.assigned_to_user_id : null, clientId: String(row.client_id), title: String(row.title ?? "Support ticket"), description: String(row.description ?? ""), status: ticketStatus(row.status), priority: ticketPriority(row.priority), createdAt: String(row.created_at ?? ""), slaDueAt: row.sla_due_at === undefined ? undefined : typeof row.sla_due_at === "string" ? row.sla_due_at : null, escalationState: typeof row.escalation_state === "string" ? row.escalation_state : undefined, messages: [] }));
        liveNotifications = notificationRows.map((row) => ({ id: String(row.id), title: String(row.title ?? "Notification"), detail: String(row.message ?? ""), tone: row.type === "warning" ? "warning" : "info", read: Boolean(row.is_read) } as DemoNotification));
        liveShipments = shipmentRows.map((row) => ({ id: String(row.id), route: `${String(row.origin ?? "")} → ${String(row.destination ?? "")}`, status: String(row.status ?? "Booked"), eta: String(row.edd ?? "Pending"), clientId: String(row.client_id) }));
        liveTasks = taskRows.map((row) => ({ id: String(row.id), title: String(row.title ?? "Task"), context: String(row.description ?? ""), due: dueDateInput(row.due_at ? String(row.due_at) : undefined) || "No due date", dueAt: row.due_at ? String(row.due_at) : undefined, status: String(row.status ?? "pending").toLowerCase() === "cancelled" ? "Cancelled" : String(row.status ?? "pending").toLowerCase() === "completed" ? "Completed" : String(row.status ?? "pending").toLowerCase() === "in_progress" ? "In progress" : "Pending", priority: String(row.priority ?? "medium").toLowerCase() === "urgent" ? "Urgent" : String(row.priority ?? "medium").toLowerCase() === "high" ? "High" : String(row.priority ?? "medium").toLowerCase() === "low" ? "Low" : "Medium", clientId: row.client_id ? String(row.client_id) : undefined }));
        liveActivity = activityRows.map((row) => ({ id: String(row.id), title: String(row.action ?? "Activity"), detail: String(row.entity_type ?? "") + (row.entity_id ? ` · ${String(row.entity_id)}` : ""), time: row.created_at ? new Date(String(row.created_at)).toLocaleString() : "", tone: "blue" }));
        const preferences = summary.preferences;
        if (preferences) liveSettings = { emailNotifications: Boolean(preferences.email_notifications ?? true), taskReminders: Boolean(preferences.task_reminders ?? true), compactLayout: Boolean(preferences.compact_layout ?? false) };
      } catch { /* the authenticated panel can still render identity while the API is unavailable */ }
      if (!cancelled) {
        setBootstrapError(summaryLoadError);
        setTaskCoverage(coverage);
        setTicketCoverage(supportCoverage);
        const name = profile?.display_name || user.user_metadata?.full_name || user.email?.split("@")[0] || emptyProfile.name;
        setState((current) => ({ ...current, employeeId: user.id, profile: { id: user.id, name, initials: initials(name), role: roleNames.join(" · ") || "Employee", email: profile?.email || user.email || "", employeeId: employee?.employee_code || "", workspace: employee?.workspace_slug || "", assignedClientIds, permissions: [...effectivePermissions], panelRole: "admin", phone: profile?.phone || "", companyName: profile?.company_name || "" }, tickets: liveTickets, notifications: liveNotifications, shipments: liveShipments, tasks: liveTasks, activity: liveActivity, settings: liveSettings }));
        setClients(loadedClients.map((client) => ({ ...client, shipments: liveShipments.filter((shipment) => shipment.clientId === client.id).length }))); setCompletedRequest(loadRequest);

      }
    }
    void loadEmployee().catch((error) => { if (!cancelled) { const details = getPssErrorDetails(error, "The production workspace is temporarily unavailable."); setTaskCoverage(null); setTicketCoverage(null); setBootstrapError(`Production workspace could not be loaded: ${details.message}`); setCompletedRequest(loadRequest); } });
    return () => { cancelled = true; };
  }, [initialIdentity, initialPermissions, summaryCollections, fullTaskPage, fullSupportPage, loadRequest]);
  const commit = useCallback((change: (current: EmployeeState) => EmployeeState) => setState((current) => change(current)), []);
  const loadTicketMessages = useCallback(async (id: string) => {
    setTicketMessagesError("");
    const token = Symbol(id);
    messageLoads.current.set(id, token);
    const cancelled = () => messageLoads.current.get(id) !== token;
    try {
      const result = await fetchEmployeeTicketMessagePages((offset, limit) => pssApi(`/v1/tickets/${encodeURIComponent(id)}/messages?limit=${limit}&offset=${offset}`, { cache: "no-store" }), cancelled);
      if (result.rows.some(message => message.ticket_id !== id)) throw new Error("Ticket conversation scope could not be verified.");
      const messages = result.rows.reverse().map(message => ({ id: String(message.id), author: String(message.author_user_id ?? "Production user"), body: String(message.message ?? ""), time: message.created_at ? new Date(String(message.created_at)).toLocaleString() : "" }));
      if (cancelled()) return { error: "Superseded by a newer conversation request." };
      commit(current => ({ ...current, tickets: current.tickets.map(ticket => ticket.id === id ? { ...ticket, messages: [...messages, ...ticket.messages.filter(message => message.time === "Just now" && !messages.some(server => server.id === message.id))] } : ticket) }));
      return result.coverage.status === "limited" ? { warning: "Only the latest 2,000 messages are loaded; earlier conversation history exists." } : {};
    } catch (error) { return { error: actionError(error, "Ticket conversation history could not be loaded.") }; }
    finally { if (!cancelled()) messageLoads.current.delete(id); }
  }, [commit]);
  const addActivity = useCallback(async (_title: string, _detail: string, _tone: EmployeeActivity["tone"] = "blue") => { try { await pssApi("/v1/activity", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ action: _title, entity_type: "employee_workspace", details: { detail: _detail, tone: _tone } }) }); const result = await pssApi<{ data: Array<Record<string, unknown>> }>("/v1/activity"); commit((current) => ({ ...current, activity: result.data.map((row) => ({ id: String(row.id), title: String(row.action ?? "Activity"), detail: String(row.entity_type ?? "") + (row.entity_id ? ` · ${String(row.entity_id)}` : ""), time: row.created_at ? new Date(String(row.created_at)).toLocaleString() : "", tone: "blue" as EmployeeActivity["tone"] })) })); return {}; } catch (error) { return { error: actionError(error, "Activity could not be saved.") }; } }, [commit]);
  const saveTask = useCallback(async (task: EmployeeTask) => { try { const result = await pssApi<{ data: { id: string } }>("/v1/tasks", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ title: task.title, description: task.context, client_id: task.clientId, due_at: task.dueAt || null, priority: task.priority.toLowerCase() }) }); commit((current) => ({ ...current, tasks: [{ ...task, id: result.data.id }, ...current.tasks] })); return {}; } catch (error) { return { error: actionError(error, "Task could not be saved.") }; } }, [commit]);
  const updateTask = useCallback(async (id: string, patch: Partial<EmployeeTask>) => { try { const body = { ...(patch.status !== undefined ? { status: patch.status.toLowerCase().replaceAll(" ", "_") } : {}), ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.context !== undefined ? { description: patch.context } : {}), ...(patch.dueAt !== undefined ? { due_at: patch.dueAt || null } : {}), ...(patch.priority !== undefined ? { priority: patch.priority.toLowerCase() } : {}), ...(patch.clientId !== undefined ? { client_id: patch.clientId } : {}) }; await pssApi(`/v1/tasks/${id}`, { method: "PATCH", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) }); commit((current) => ({ ...current, tasks: current.tasks.map((task) => task.id === id ? { ...task, ...patch } : task) })); return {}; } catch (error) { return { error: actionError(error, "Task could not be updated.") }; } }, [commit]);
  const saveTicket = useCallback(async (ticket: DemoTicket, idempotencyKey: string) => { try { const result = await pssApi<{ data: { id: string } }>("/v1/tickets", { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: JSON.stringify({ title: ticket.title, description: ticket.description, client_id: ticket.clientId, shipment_id: ticket.shipmentId || undefined, priority: ticket.priority.toLowerCase() }) }); commit((current) => ({ ...current, tickets: current.tickets.some((existing) => existing.id === result.data.id) ? current.tickets : [{ ...ticket, id: result.data.id }, ...current.tickets] })); return {}; } catch (error) { return { error: actionError(error, "Ticket could not be saved.") }; } }, [commit]);
  const updateTicket = useCallback(async (id: string, patch: Partial<DemoTicket>) => { try { await pssApi(`/v1/tickets/${id}`, { method: "PATCH", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ assigned_to_user_id: patch.assignedTo, claim_unassigned: patch.assignedTo ? true : undefined, status: patch.status === "Waiting" ? "waiting_for_client" : patch.status?.toLowerCase().replaceAll(" ", "_") }) }); commit((current) => ({ ...current, tickets: current.tickets.map((ticket) => ticket.id === id ? { ...ticket, ...patch, ...(patch.status === "Escalated" ? { escalationState: "escalated" } : patch.status === "Resolved" || patch.status === "Closed" ? { escalationState: "normal" } : {}) } : ticket) })); return {}; } catch (error) { return { error: actionError(error, "Ticket could not be updated.") }; } }, [commit]);
  const replyToTicket = useCallback(async (id: string, body: string) => {
    const message = body.trim();
    const signature = JSON.stringify([state.employeeId, id, message]);
    const key = replySubmission.current.begin(signature);
    if (!key) return { error: "Another reply is being saved. Please wait." };
    let accepted = false;
    try {
      const result = await pssApi<{ data: { id: string; ticket_id: string } }>(`/v1/tickets/${encodeURIComponent(id)}/messages`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ message }) });
      if (!result?.data?.id || result.data.ticket_id !== id) throw new Error("The reply response could not be verified. Retry the same text.");
      commit((current) => ({ ...current, tickets: current.tickets.map((ticket) => ticket.id === id && !ticket.messages.some(item => item.id === result.data.id) ? { ...ticket, messages: [...ticket.messages, { id: result.data.id, author: current.profile.name, body: message, time: "Just now" }] } : ticket) }));
      accepted = true;
      return {};
    } catch (error) { return { error: actionError(error, "Reply could not be sent.") }; }
    finally { replySubmission.current.finish(signature, accepted); }
  }, [commit, state.employeeId]);
  const markNotificationRead = useCallback(async (id: string) => {
    const employeeId = state.employeeId;
    try {
      await notificationRead.current(employeeId, id, key => pssApi(`/v1/notifications/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Idempotency-Key": key }, body: JSON.stringify({ is_read: true }) }));
      commit(current => current.employeeId !== employeeId ? current : ({ ...current, notifications: current.notifications.map(item => item.id === id ? { ...item, read: true } : item) }));
      return {};
    } catch (error) { return { error: actionError(error, "Notification status could not be confirmed.") }; }
  }, [commit, state.employeeId]);
  const updateSettings = useCallback(async (patch: Partial<EmployeeSettings>) => {
    const next = { ...state.settings, ...patch };
    try {
      await pssApi("/v1/employee-preferences", { method: "PUT", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ email_notifications: next.emailNotifications, task_reminders: next.taskReminders, compact_layout: next.compactLayout }) });
      commit((current) => ({ ...current, settings: next }));
      return {};
    } catch (error) {
      return { error: actionError(error, "Workspace settings could not be saved.") };
    }
  }, [commit, state.settings]);
  const updateProfile = useCallback(async (patch: Partial<Pick<DemoEmployee, "name" | "phone">>) => {
    const expectedId = state.profile.id;
    if (!state.profile.permissions.includes("admin.profile.edit")) return { error: "You do not have permission to edit this profile." };
    const supabase = createClient();
    try {
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError || !auth.user || auth.user.id !== expectedId) return { error: "Your account changed. Reopen your workspace before editing your profile." };
      const update: { display_name?: string; phone?: string } = {};
      if (patch.name !== undefined) update.display_name = patch.name.trim();
      if (patch.phone !== undefined) update.phone = patch.phone.trim();
      // RLS may silently reject UPDATE with zero returned rows. A successful
      // HTTP status alone cannot prove the exact authenticated row was saved.
      const { data, error } = await supabase.from("profiles").update(update).eq("id", expectedId).select("id,display_name,phone").maybeSingle();
      if (error || !verifiedEmployeeProfileWrite(expectedId, update, data)) return { error: "The profile update could not be confirmed. Refresh your profile before retrying." };
      commit(current => current.profile.id !== expectedId ? current : ({ ...current, profile: { ...current.profile, ...(update.display_name!==undefined?{name:update.display_name,initials:initials(update.display_name)}:{}), ...(update.phone!==undefined?{phone:update.phone}:{}) } }));
      return {};
    } catch { return { error: "The profile update could not be confirmed. Refresh your profile before retrying." }; }
  }, [commit, state.profile.id, state.profile.permissions]);
  const value = useMemo<EmployeeContextValue>(() => {
    const ready = hydrated && !bootstrapError;
    // The shell remains mounted while pages load; its search/counts must not
    // retain old collections even though the main workspace is hidden.
    const safeProfile = initialIdentity && state.profile.id !== initialIdentity.id ? initialState.profile : state.profile;
    const contextState = ready ? state : { ...defaultState(), employeeId: safeProfile.id, profile: safeProfile, settings: safeProfile.id === state.profile.id ? state.settings : initialSettings };
    const visibleClients = ready ? clients : [];
    return { ...contextState, hydrated, taskCoverage, ticketCoverage, bootstrapError, ticketMessagesError, employees: [], clients: visibleClients, can: (permission) => contextState.profile.permissions.includes(permission) || (permission === "admin.support.view" && contextState.profile.permissions.includes("admin.tickets.view")), loadTicketMessages, saveTask, updateTask, saveTicket, updateTicket, replyToTicket, markNotificationRead, addActivity, updateSettings, updateProfile, getVisibleClients: () => visibleClients, getVisibleTickets: () => contextState.tickets.filter((ticket) => contextState.profile.assignedClientIds.includes(ticket.clientId)) };
  }, [state, hydrated, taskCoverage, ticketCoverage, bootstrapError, ticketMessagesError, clients, initialIdentity, initialState, loadTicketMessages, saveTask, updateTask, saveTicket, updateTicket, replyToTicket, markNotificationRead, addActivity, updateSettings, updateProfile]);
  return <EmployeeContext.Provider value={value}>{children}</EmployeeContext.Provider>;
}
export function useEmployee() { const value = useContext(EmployeeContext); if (!value) throw new Error("useEmployee must be used inside EmployeeProvider"); return value; }
export const formatSla = ticketSla;
export type { AssignedClient, DemoEmployee, DemoNotification, DemoShipment, DemoTicket, EmployeeActivity, EmployeeSettings, EmployeeTask, PermissionKey, TaskPriority, TaskStatus, TicketStatus };
