import { requireEmployeePermission } from "@/lib/auth/server";
import EmployeeBilling from "@/components/dashboard/employee-billing";

export default async function EmployeeBillingPage() {
  await requireEmployeePermission("admin.billing.view");
  return <EmployeeBilling />;
}
