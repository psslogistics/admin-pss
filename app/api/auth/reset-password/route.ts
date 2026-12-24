import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getRecoveryActor } from '@/lib/auth/recovery-actor';
import { validRecoveryProof, RECOVERY_COOKIE, recoveryCookieOptions } from '@/lib/auth/recovery-marker';

const headers = { 'Cache-Control': 'private, no-store' };
function fail(error:string,status:number,changed?:boolean|null) { return NextResponse.json({ ok: false, error, ...(changed===undefined?{}:{password_changed:changed}) }, { status, headers }); }
export async function POST(request: Request) {
  const actor = await getRecoveryActor();
  if (!actor.ok) return fail(actor.error, actor.status);
  const body = await request.json().catch(() => null) as { password?: unknown; required?: unknown; contextToken?: unknown } | null;
  if (!body || typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 256 || typeof body.required !== 'boolean') return fail('Password must be 8–256 characters and the request valid.', 400);
  const required = body.required;
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!validRecoveryProof(secret, body.contextToken, actor, required ? 'required-submit' : 'recovery-submit')) return fail('Your password setup session has changed or expired. Reload the reset page and try again.', 409);
  if (required) {
    if (actor.profile.must_change_password !== true) return fail('Password setup is not required for this account.', 403);
  } else if (!validRecoveryProof(secret, (await cookies()).get(RECOVERY_COOKIE)?.value, actor, 'recovery-cookie')) {
    return fail('Open the secure password-reset link sent to your email.', 401);
  }
  // Forward the exact verified caller session to the common Worker endpoint.
  // Never send a password to an arbitrary destination or retry a mutation.
  let endpoint: URL;
  try {
    endpoint=new URL(`${(process.env.NEXT_PUBLIC_PSS_API_URL||"").replace(/\/$/,"")}/v1/auth/password-change`);
    if(endpoint.protocol!=="https:"&&!(endpoint.protocol==="http:"&&["127.0.0.1","localhost"].includes(endpoint.hostname)))return fail("Password change is not configured securely.",503);
  } catch { return fail("Password change is temporarily unavailable.",503); }
  let response: Response;
  try{
    response=await fetch(endpoint,{method:"POST",redirect:"error",cache:"no-store",headers:{Authorization:`Bearer ${actor.accessToken}`,"content-type":"application/json"},body:JSON.stringify({password:body.password,expected_user_id:actor.userId,expected_session_id:actor.sessionId,required}),signal:AbortSignal.timeout(55000)});
  }catch{return fail("Password change could not be confirmed. Try signing in with the new password before attempting another change.",503,null);}
  const result=await response.json().catch(()=>null) as {ok?:unknown;password_changed?:unknown;setup_complete?:unknown;user_id?:unknown;error?:{message?:unknown}}|null;
  if(!response.ok){
    const message=typeof result?.error?.message==="string"?result.error.message:"Password change was not confirmed. Try signing in again before retrying.";
    return fail(message,response.status,result?.password_changed===true?true:result?.password_changed===null?null:response.status>=500?null:undefined);
  }
  if(result?.ok!==true||result.password_changed!==true||result.setup_complete!==true||result.user_id!==actor.userId)return fail("Password change was not confirmed for your account. Sign in again before retrying.",503,null);
  const completed=NextResponse.json({ok:true},{headers});
  completed.cookies.set(RECOVERY_COOKIE,"",recoveryCookieOptions(0));
  return completed;
}
