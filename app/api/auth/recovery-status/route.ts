import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getRecoveryActor } from '@/lib/auth/recovery-actor';
import { issueRecoveryProof, validRecoveryProof, RECOVERY_COOKIE } from '@/lib/auth/recovery-marker';

const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  const actor = await getRecoveryActor();
  if (!actor.ok) return NextResponse.json({ allowed: false, error: actor.error }, { status: actor.status, headers });
  const required = new URL(request.url).searchParams.get('required') === '1';
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (required) {
    if (actor.profile.must_change_password !== true) return NextResponse.json({ allowed: false, error: 'Password setup is not required.' }, { status: 403, headers });
  } else if (!validRecoveryProof(secret, (await cookies()).get(RECOVERY_COOKIE)?.value, actor, 'recovery-cookie')) {
    return NextResponse.json({ allowed: false, error: 'Open the secure reset link sent to your email.' }, { status: 401, headers });
  }
  const contextToken = issueRecoveryProof(secret, actor, required ? 'required-submit' : 'recovery-submit');
  if (!contextToken) return NextResponse.json({ allowed: false, error: 'Password reset is temporarily unavailable.' }, { status: 503, headers });
  return NextResponse.json({ allowed: true, contextToken }, { headers });
}
