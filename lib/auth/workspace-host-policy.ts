// Employee workspace hosts are addresses, never access credentials.
export const WORKSPACE_SUFFIX = "admin.psslogistics.in";
export const SHARED_EMPLOYEE_SIGN_IN = "https://admin-pss.vercel.app/sign-in";
const slugPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const reserved = new Set(["www", "api", "employee", "client", "admin", "master", "auth", "mail", "smtp", "support", "status", "static", "assets", "cdn", "dashboard", "login", "sign-in", "vercel", "localhost"]);

export function normalizeWorkspaceSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value.trim().toLowerCase();
  return slugPattern.test(slug) && !reserved.has(slug) && !slug.startsWith("xn--") ? slug : null;
}

export function workspaceHost(value: unknown): string | null {
  const slug = normalizeWorkspaceSlug(value);
  return slug && slug === value ? `${slug}.${WORKSPACE_SUFFIX}` : null;
}

// A shared host is not a wildcard fallback. Only explicit known domains,
// current Vercel deployment aliases, or loopback are accepted by the app.
export type WorkspaceHost = { kind: "workspace"; slug: string; hostname: string } | { kind: "shared"; hostname: string } | { kind: "invalid" };
const sharedHosts = new Set([WORKSPACE_SUFFIX, "employee.psslogistics.in", "admin-pss.vercel.app", "localhost", "127.0.0.1"]);
export function classifyWorkspaceHost(authority: string | null | undefined, deploymentAliases: readonly (string | undefined)[] = []): WorkspaceHost {
  if (typeof authority !== "string" || authority.length > 260) return { kind: "invalid" };
  const match = authority.toLowerCase().match(/^([a-z0-9.-]+)(?::([0-9]{1,5}))?$/);
  if (!match || Number(match[2] ?? 443) < 1 || Number(match[2] ?? 443) > 65535) return { kind: "invalid" };
  const [, hostname, port] = match;
  if (hostname.endsWith(`.${WORKSPACE_SUFFIX}`)) {
    const slug = hostname.slice(0, -WORKSPACE_SUFFIX.length - 1);
    if (workspaceHost(slug) !== hostname || (port !== undefined && port !== "443")) return { kind: "invalid" };
    return { kind: "workspace", slug, hostname };
  }
  const isLoopback = hostname === "localhost" || hostname === "127.0.0.1";
  const isTrustedAlias = deploymentAliases.some(alias => typeof alias === "string" && /^[a-z0-9.-]+\.vercel\.app$/.test(alias.toLowerCase()) && alias.toLowerCase() === hostname);
  if ((sharedHosts.has(hostname) || isTrustedAlias) && (isLoopback || port === undefined || port === "443")) return { kind: "shared", hostname };
  return { kind: "invalid" };
}

export function employeeWorkspaceOriginSlug(origin: string | null): string | null {
  if (typeof origin !== "string" || !origin.startsWith("https://")) return null;
  const host = classifyWorkspaceHost(origin.slice("https://".length));
  return host.kind === "workspace" && origin === `https://${host.hostname}` ? host.slug : null;
}

export function workspaceIdentityMatches(slug: string, verifiedUserId: string, context: unknown, employee: unknown): boolean {
  if (!workspaceHost(slug) || !verifiedUserId || !context || typeof context !== "object" || !employee || typeof employee !== "object") return false;
  const claims = context as { user_id?: unknown; profile_status?: unknown; employment_status?: unknown; roles?: unknown; audience?: unknown };
  const record = employee as { user_id?: unknown; workspace_slug?: unknown; employment_status?: unknown };
  if (!Array.isArray(claims.roles) || claims.roles.some(role => !role || typeof role !== "object")) return false;
  const roles = claims.roles as Array<{ scope?: unknown; role_code?: unknown }>;
  return claims.user_id === verifiedUserId &&
    claims.profile_status === "active" && claims.employment_status === "active" &&
    (claims.audience === undefined || claims.audience === "employee") &&
    roles.some(role => role.scope === "employee") &&
    !roles.some(role => role.scope === "system" || role.role_code === "super_admin") &&
    record.user_id === verifiedUserId && record.employment_status === "active" && record.workspace_slug === slug;
}

export function publicWorkspacePath(pathname: string, method: string): boolean {
  return (method === "GET" || method === "HEAD") && ["/", "/sign-in", "/access-denied", "/auth/callback"].includes(pathname);
}
