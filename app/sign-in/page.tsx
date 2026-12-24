import AuthScreen from "@/components/auth/auth-screen";
import { headers } from "next/headers";
import { classifyRequestHost } from "@/lib/auth/workspace-routing";

export default async function SignInPage() {
  const host = classifyRequestHost((await headers()).get("host"));
  return <AuthScreen uniqueWorkspace={host.kind === "workspace"} />;
}
