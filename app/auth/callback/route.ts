import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { classifyRequestHost, safeNextPath } from '@/lib/auth/workspace-routing'
import { issueRecoveryProof, RECOVERY_COOKIE, recoveryCookieOptions } from '@/lib/auth/recovery-marker'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const host = classifyRequestHost(request.headers.get('host'));
  if (host.kind === 'invalid') return new NextResponse('Unknown employee workspace.', { status: 404 });
  const origin = host.kind === 'workspace' ? `https://${host.hostname}` : url.origin
  const code = url.searchParams.get('code')
  const next = safeNextPath(url.searchParams.get('next'))
  const fail = () => {
    const response = NextResponse.redirect(new URL('/sign-in?error=reset-link-required', origin));
    response.cookies.set(RECOVERY_COOKIE, '', recoveryCookieOptions(0));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  const flowId = url.searchParams.get('sb_flow_id');
  if (flowId !== null && !/^[a-zA-Z0-9_-]{8,64}$/.test(flowId)) return fail();
  if (next === '/reset-password' && !code) return fail();
  const response = NextResponse.redirect(new URL(next, origin));
  response.headers.set('Cache-Control', 'private, no-store');
  // Do not let a normal sign-in leave an earlier recovery marker active.
  response.cookies.set(RECOVERY_COOKIE, '', recoveryCookieOptions(0));
  if (code) {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.auth.exchangeCodeForSession(code, flowId === null ? undefined : { flowId });
      if (error || !data.session || !data.user) return fail();
      if (next === '/reset-password') {
        const redirectType = (data as typeof data & { redirectType?: string | null }).redirectType;
        if (redirectType !== 'recovery') return fail();
        const { data: verified, error: verifyError } = await supabase.auth.getClaims(data.session.access_token);
        const sessionId = verified?.claims?.session_id;
        if (verifyError || verified?.claims?.sub !== data.user.id || typeof sessionId !== 'string' || !sessionId) return fail();
        const marker = issueRecoveryProof(process.env.SUPABASE_SERVICE_ROLE_KEY, {userId:data.user.id,sessionId}, 'recovery-cookie');
        if (!marker) return fail();
        response.cookies.set(RECOVERY_COOKIE, marker, recoveryCookieOptions());
      }
    } catch { return fail(); }
  }
  return response;
}
