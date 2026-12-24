import { classifyWorkspaceHost, type WorkspaceHost } from "./workspace-host-policy";
export { normalizeWorkspaceSlug, workspaceHost, SHARED_EMPLOYEE_SIGN_IN } from "./workspace-host-policy";

export function classifyRequestHost(authority: string | null | undefined): WorkspaceHost {
  return classifyWorkspaceHost(authority, [process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_BRANCH_URL]);
}

/** Existing shared-domain sessions retain their legacy scope; unique workspaces
 * use a distinct host-only cookie storage key. They never consume a shared root
 * cookie or another employee's workspace session. */
export function authCookieOptions(authority: string, secure: boolean) {
  if (classifyWorkspaceHost(authority).kind === "workspace") {
    return { name: "__Host-pss-employee-auth", path: "/", sameSite: "lax" as const, secure: true };
  }
  const hostname = authority.toLowerCase().split(":")[0];
  const root = "psslogistics.in";
  return { ...(hostname === root || hostname.endsWith(`.${root}`) ? { domain: `.${root}` } : {}), sameSite: "lax" as const, secure };
}

export function safeNextPath(value: string | null) {
  if (!value || !value.startsWith("/") || value.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(value)) return "/dashboard";
  try {
    if (new URL(value, "https://workspace.invalid").origin !== "https://workspace.invalid") return "/dashboard";
  } catch { return "/dashboard"; }
  return value;
}
