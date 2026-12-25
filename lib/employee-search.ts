import { allNavigationItems } from "@/components/navigation/navigation-config";
import type { AssignedClient, DemoEmployee, EmployeeActivity, EmployeeTask, DemoNotification, DemoShipment } from "@/lib/employee-data";

export type EmployeeSearchResult = { id: string; type: string; title: string; detail: string; href: string; keywords: string };

export function getEmployeeSearchIndex(
  currentEmployee: DemoEmployee, clients: AssignedClient[], tasks: EmployeeTask[],
  activity: EmployeeActivity[], notifications: DemoNotification[], shipments: DemoShipment[] = [],
): EmployeeSearchResult[] {
  const permits = (permission: string) => currentEmployee.permissions.some(key => key === permission);
  const assigned = new Set(currentEmployee.assignedClientIds);
  const pages = allNavigationItems.filter(item => permits(item.permission)).map(item => ({
    id: `page-${item.href}`, type: "Page", title: item.title, detail: "Workspace page", href: item.href, keywords: `${item.title} ${item.href}`,
  }));
  const profile = permits("admin.profile.view") ? [{
    id: "employee-profile", type: "Employee", title: currentEmployee.name, detail: `${currentEmployee.role} · ${currentEmployee.employeeId}`, href: "/dashboard/profile",
    keywords: `${currentEmployee.name} ${currentEmployee.email} ${currentEmployee.employeeId} ${currentEmployee.workspace} ${currentEmployee.role}`,
  }] : [];
  const clientResults = permits("admin.clients.view") ? clients.filter(client => assigned.has(client.id)).map(client => ({
    id: `client-${client.id}`, type: "Client", title: client.name, detail: `${client.status} · ${client.lastActivity}`, href: `/dashboard/myClients/${encodeURIComponent(client.id)}`,
    keywords: `${client.name} ${client.status} ${client.lastActivity}`,
  })) : [];
  const taskResults = permits("admin.tasks.view") ? tasks.filter(task => !task.clientId || assigned.has(task.clientId)).map(task => ({
    id: `task-${task.id}`, type: "Task", title: task.title, detail: `${task.id} · ${task.context} · ${task.status}`, href: "/dashboard/myTasks",
    keywords: `${task.id} ${task.title} ${task.context} ${task.status} ${task.priority}`,
  })) : [];
  const activityResults = permits("admin.activity.view") ? activity.map(item => ({
    id: `activity-${item.id}`, type: "Activity", title: item.title, detail: `${item.detail} · ${item.time}`, href: "/dashboard/myActivity", keywords: `${item.id} ${item.title} ${item.detail}`,
  })) : [];
  const notificationResults = permits("admin.notifications.view") ? notifications.map(item => ({
    id: `notification-${item.id}`, type: "Notification", title: item.title, detail: item.detail, href: "/dashboard/notifications", keywords: `${item.id} ${item.title} ${item.detail}`,
  })) : [];
  const shipmentResults = permits("admin.tracking.view") ? shipments.filter(shipment => assigned.has(shipment.clientId)).map(shipment => ({
    id: `shipment-${shipment.id}`, type: "Shipment", title: shipment.id, detail: `${shipment.route} · ${shipment.status}`, href: `/dashboard/tracking?id=${encodeURIComponent(shipment.id)}`,
    keywords: `${shipment.id} ${shipment.route} ${shipment.status}`,
  })) : [];
  return [...profile, ...pages, ...clientResults, ...taskResults, ...activityResults, ...notificationResults, ...shipmentResults];
}

export function searchEmployeeMaster(query: string, currentEmployee: DemoEmployee, clients: AssignedClient[], tasks: EmployeeTask[], activity: EmployeeActivity[], notifications: DemoNotification[]) {
  return searchEmployeeIndex(query, getEmployeeSearchIndex(currentEmployee, clients, tasks, activity, notifications));
}

export function searchEmployeeIndex(query: string, index: EmployeeSearchResult[]) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  return index.map(result => ({
    result,
    score: result.title.toLowerCase() === normalized ? 100 : result.title.toLowerCase().startsWith(normalized) ? 80 : result.keywords.toLowerCase().includes(normalized) ? 25 : 0,
  })).filter(({ score }) => score).sort((a, b) => b.score - a.score || a.result.title.localeCompare(b.result.title)).slice(0, 12).map(({ result }) => result);
}
