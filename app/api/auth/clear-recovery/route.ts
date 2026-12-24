import { NextResponse } from 'next/server';
import { RECOVERY_COOKIE, recoveryCookieOptions } from '@/lib/auth/recovery-marker';
export async function POST() {
  const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'private, no-store' } });
  response.cookies.set(RECOVERY_COOKIE, '', recoveryCookieOptions(0));
  // Expire the old, unbound marker at both known paths. It is never accepted.
  response.headers.append('Set-Cookie', 'pss_password_recovery=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure');
  response.headers.append('Set-Cookie', 'pss_password_recovery=; Path=/reset-password; Max-Age=0; HttpOnly; SameSite=Lax; Secure');
  return response;
}
