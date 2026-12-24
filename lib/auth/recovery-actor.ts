import { createClient } from "@/lib/supabase/server";
import { classifyRequestHost } from "@/lib/auth/workspace-routing";
import { workspaceIdentityMatches } from "@/lib/auth/workspace-host-policy";
import { headers } from "next/headers";

export type RecoveryProfile = { id: string; status: string; must_change_password: boolean; updated_at: string };
type Failure = { ok: false; status: 401 | 403 | 503; error: string };
type Success = { ok: true; supabase: Awaited<ReturnType<typeof createClient>>; userId: string; sessionId: string; accessToken: string; profile: RecoveryProfile };
type AuthContext = { user_id?: string; profile_status?: string; employment_status?: string; roles?: Array<{scope?: string; role_code?: string}> };

export async function getRecoveryActor(): Promise<Failure | Success> {
  const denied = { ok: false, status: 403, error: "Employee access is not available." } as const;
  try {
    const host = classifyRequestHost((await headers()).get("host"));
    if (host.kind === "invalid") return denied;
    const supabase = await createClient();
    // getUser verifies current Auth session remotely, and getClaims binds it to
    // the JWT's verified session identifier. User metadata is not consulted.
    const { data: { session } } = await supabase.auth.getSession();
    const accessToken = session?.access_token;
    if (!accessToken) return { ok:false,status:401,error:"Your session has expired. Sign in again." };
    const { data: { user }, error: userError } = await supabase.auth.getUser(accessToken);
    const { data: claims, error: claimsError } = await supabase.auth.getClaims(accessToken);
    const sessionId = claims?.claims?.session_id;
    if (userError || claimsError || !user || claims?.claims?.sub !== user.id || typeof sessionId !== "string" || !sessionId) return { ok:false, status:401, error:"Your session has expired. Sign in again." };
    const [{ data: context, error: contextError }, { data: profile, error: profileError }] = await Promise.all([
      supabase.rpc("get_auth_context"),
      supabase.from("profiles").select("id,status,must_change_password,updated_at").eq("id", user.id).maybeSingle(),
    ]);
    if (contextError || profileError) return { ok:false, status:503, error:"Employee access could not be verified. Try again." };
    const actor = context as AuthContext | null;
    const system = actor?.roles?.some(role => role.scope === "system" || role.role_code === "super_admin") === true;
    const employee = actor?.roles?.some(role => role.scope === "employee") === true;
    if (actor?.user_id !== user.id || actor.profile_status !== "active" || profile?.id !== user.id || profile.status !== "active" ||
        (!system && (!employee || actor.employment_status !== "active")) || typeof profile.must_change_password !== "boolean" || !profile.updated_at) return denied;
    if (host.kind === "workspace") {
      const { data: record, error } = await supabase.from("employee_profiles").select("user_id,workspace_slug,employment_status").eq("user_id", user.id).maybeSingle();
      if (error) return { ok:false, status:503, error:"Employee access could not be verified. Try again." };
      if (!workspaceIdentityMatches(host.slug, user.id, context, record)) return denied;
    }
    return { ok:true, supabase, userId:user.id, sessionId, accessToken, profile:profile as RecoveryProfile };
  } catch { return { ok:false, status:503, error:"Employee access could not be verified. Try again." }; }
}
