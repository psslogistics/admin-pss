import { ErrorScreen } from "@/components/errors/error-screen";
import { headers } from "next/headers";
import { classifyRequestHost } from "@/lib/auth/workspace-routing";

export default async function AccessDeniedPage() {
  const host = classifyRequestHost((await headers()).get("host"));
  return host.kind === "workspace"
    ? <ErrorScreen statusCode={403} title="Workspace unavailable" description="Sign in with the employee account assigned to this workspace. If your access was changed, ask your Super Admin for the correct link." homeUrl="/sign-in" />
    : <ErrorScreen statusCode={403} title="Access denied" description="This workspace is not available for your current role. Ask a Super Admin to assign eligible access." />;
}
