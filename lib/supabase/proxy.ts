import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { authCookieOptions, classifyRequestHost } from '@/lib/auth/workspace-routing'
import { publicWorkspacePath, workspaceIdentityMatches } from '@/lib/auth/workspace-host-policy'

export async function updateSession(request: NextRequest) {
  // Neither a request parameter nor forwarded-host is an employee identity.
  // Vercel routes only configured hostnames, then we check the real Host value.
  const authority = request.headers.get('host') ?? '';
  const host = classifyRequestHost(authority);
  if (host.kind === 'invalid') return new NextResponse('Unknown employee workspace.', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });

  let response = NextResponse.next({ request })
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (items, cacheHeaders) => {
          items.forEach(({ name, value }) => request.cookies.set(name, value));
          const next = NextResponse.next({ request });
          response.cookies.getAll().forEach(item => next.cookies.set(item));
          items.forEach(({ name, value, options }) => next.cookies.set(name, value, options));
          Object.entries(cacheHeaders).forEach(([key, value]) => next.headers.set(key, value));
          response = next;
        }
      },
      cookieOptions: authCookieOptions(authority, request.nextUrl.protocol === 'https:')
    },
  )

  if (host.kind === 'shared') { await supabase.auth.getClaims(); return response; }
  const finish = (next: NextResponse) => {
    response.cookies.getAll().forEach(item => next.cookies.set(item));
    next.headers.set('Cache-Control', 'private, no-store, max-age=0');
    const vary = next.headers.get('Vary');
    next.headers.set('Vary', vary ? `${vary}, Cookie` : 'Cookie');
    return next;
  };
  const deny = (status: 401 | 403 | 503) => {
    const message = status === 401 ? 'Sign in with your employee account.' : status === 503 ? 'Employee access could not be verified. Try again.' : 'This workspace is not available for your current account.';
    if (request.nextUrl.pathname.startsWith('/api/')) return finish(NextResponse.json({ error: message }, { status }));
    // Canonical validated host only. Never redirect to a caller-specified URL.
    const path = status === 401 ? '/sign-in' : status === 503 ? '/access-denied?reason=database' : '/access-denied?reason=workspace';
    return finish(NextResponse.redirect(`https://${host.hostname}${path}`));
  };

  // The login and denial screens do not reveal identity or operational data.
  // Callback exchanges a one-time code and is guarded again on its next request.
  if (publicWorkspacePath(request.nextUrl.pathname, request.method)) return finish(response);

  try {
    const { data: claimsResult, error: claimsError } = await supabase.auth.getClaims();
    const userId = claimsResult?.claims?.sub;
    if (claimsError || !userId) return deny(401);
    const [{ data: context, error: contextError }, { data: employee, error: employeeError }] = await Promise.all([
      supabase.rpc('get_auth_context'),
      supabase.from('employee_profiles').select('user_id,workspace_slug,employment_status').eq('user_id', userId).maybeSingle(),
    ]);
    if (contextError || employeeError) return deny(503);
    if (!workspaceIdentityMatches(host.slug, userId, context, employee)) return deny(403);
    return finish(response);
  } catch { return deny(503); }
}
