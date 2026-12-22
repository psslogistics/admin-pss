import EmployeePickupDesk from "@/components/dashboard/employee-pickup-desk";
import { requireEmployeePermission } from "@/lib/auth/server";
export default async function PickupPage() { await requireEmployeePermission("admin.pickup.view"); return <EmployeePickupDesk />; }
