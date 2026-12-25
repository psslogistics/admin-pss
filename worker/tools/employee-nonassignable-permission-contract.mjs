import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [masterCatalogue, rolesApi, overrideApi, rolesPage, employeeDetail] = await Promise.all([
  readFile(new URL("../../../master-pss/supabase/migrations/202610240001_super_admin_task_permission_catalog.sql", import.meta.url), "utf8"),
  readFile(new URL("../../../master-pss/app/api/admin/roles/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../../../master-pss/app/api/admin/employee-permission-override/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../../../master-pss/app/(admin)/roles-permissions/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../../../master-pss/components/admin/employee-detail.tsx", import.meta.url), "utf8"),
]);
const checks = [
  ["catalogue contains non-assignable permissions", masterCatalogue, /, false, 'employee'/],
  ["role API filters employee assignment", rolesApi, /eq\("assignable_to_employee", true\)/],
  ["override API filters employee assignment", overrideApi, /not an assignable Admin permission/],
  // The added pending/error protection is stricter than the old exact
  // !assignable-only expression. Check the actual respective UI, not a
  // concatenated source that lets another file satisfy the assertion.
  ["role UI disables non-assignable permissions and pending writes", rolesPage, /disabled=\{systemRole\(selected\)\s*\|\|\s*!assignable\s*\|\|\s*accessWritePending\s*\|\|\s*Boolean\(rolesLoadError\)\}/],
  ["employee UI disables non-assignable permissions and pending writes", employeeDetail, /disabled=\{!assignable\s*\|\|\s*pending\}/],
];
for (const [label, source, pattern] of checks) assert.match(source, pattern, label);
console.log(`Employee non-assignable permission contract passed (${checks.length} checks).`);
