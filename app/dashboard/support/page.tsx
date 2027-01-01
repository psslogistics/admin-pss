import WorkspacePage from "@/components/dashboard/workspace-page";
import { requireEmployeeAccess, requireEmployeePermission } from "@/lib/auth/server";
export default async function SupportPage() { const actor = await requireEmployeeAccess(); await requireEmployeePermission(actor.permissions.includes("admin.support.view") ? "admin.support.view" : "admin.tickets.view"); return <WorkspacePage kind="support" />; }
