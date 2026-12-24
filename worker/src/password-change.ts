// Passwords travel only to the configured Supabase Auth endpoint using the
// caller's bearer token. No password, token, body hash, or raw provider message
// is stored or logged. The service key is used only for exact-profile CAS.
type PasswordEnv = { SUPABASE_URL: string; SUPABASE_PUBLISHABLE_KEY: string; SUPABASE_SERVICE_ROLE_KEY?: string; DB: D1Database };
type PasswordActor = { kind: "user" | "api"; userId?: string; accessToken?: string };
type PasswordProfile = { id: string; status: string; must_change_password: boolean; updated_at: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function tokenClaims(token: string): { sub?: unknown; session_id?: unknown } | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = new TextDecoder().decode(Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), char => char.charCodeAt(0)));
    return JSON.parse(payload) as { sub?: unknown; session_id?: unknown };
  } catch { return null; }
}
function response(body: Record<string, unknown>, status: number, headers: HeadersInit, retryAfter?: string) {
  const output = new Headers(headers);
  output.set("content-type","application/json; charset=utf-8");
  output.set("cache-control","private, no-store");
  if (retryAfter) output.set("retry-after",retryAfter);
  return new Response(JSON.stringify(body), { status, headers: output });
}
async function attemptLock(env: PasswordEnv, userId: string): Promise<boolean> {
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode("password-change:v1:"+userId));
  const key = [...new Uint8Array(bytes)].map(value=>value.toString(16).padStart(2,"0")).join("");
  const now = Math.floor(Date.now()/1000);
  // One durable claim per user for one minute; no password or request fingerprint.
  // RETURNING makes the winner atomic across Worker instances. Lock outlasts the
  // bounded provider call and its readback retries, including ambiguous outcomes.
  const claimed = await env.DB.prepare(`INSERT INTO request_rate_limits (rate_key,window_start,request_count) VALUES (?, ?, 1)
    ON CONFLICT(rate_key) DO UPDATE SET window_start=excluded.window_start,request_count=1
    WHERE request_rate_limits.window_start <= excluded.window_start - 60 RETURNING rate_key`).bind(key,now).first<{rate_key:string}>();
  return claimed?.rate_key === key;
}
async function upstream(env: PasswordEnv, path: string, token: string, method = "GET", body?: object, service = false, prefer?: string): Promise<Response> {
  const headers: Record<string,string> = { apikey: service ? token : env.SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` };
  if(body) headers["content-type"]="application/json";
  if(prefer)headers.Prefer=prefer;
  return fetch(`${env.SUPABASE_URL.replace(/\/$/,"")}${path}`, { method, headers, ...(body?{body:JSON.stringify(body)}:{}), redirect:"error", cache:"no-store", signal:AbortSignal.timeout(7000) });
}
async function safeJson(result: Response): Promise<unknown> { try { return await result.json(); } catch { return null; } }
function validContext(value: unknown, userId: string): boolean {
  if(!value||typeof value!=="object")return false;
  const context=value as {user_id?:unknown;profile_status?:unknown;employment_status?:unknown;audience?:unknown;roles?:unknown};
  if(context.user_id!==userId||context.profile_status!=="active"||!Array.isArray(context.roles)||context.roles.some(role=>!role||typeof role!=="object"))return false;
  const roles=context.roles as Array<{scope?:unknown;role_code?:unknown}>;
  if(roles.some(role=>role.scope==="system"||role.role_code==="super_admin"))return context.audience===undefined||context.audience==="employee"||context.audience==="system";
  if(context.audience==="employee"||context.audience===undefined&&roles.some(role=>role.scope==="employee"))return context.employment_status==="active"&&roles.some(role=>role.scope==="employee");
  return (context.audience==="client"||context.audience===undefined)&&roles.some(role=>role.scope==="client"||role.role_code==="client_user");
}
async function profile(env: PasswordEnv, token: string, userId: string, service=false): Promise<PasswordProfile|null> {
  const result=await upstream(env,`/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,status,must_change_password,updated_at`,token,"GET",undefined,service);
  if(!result.ok)return null;
  const data=await safeJson(result);
  if(!Array.isArray(data)||data.length!==1)return null;
  const row=data[0] as Partial<PasswordProfile>;
  return row.id===userId&&row.status==="active"&&typeof row.must_change_password==="boolean"&&typeof row.updated_at==="string"&&row.updated_at ? row as PasswordProfile:null;
}
async function completeFlag(env: PasswordEnv, before: PasswordProfile): Promise<boolean> {
  const service=env.SUPABASE_SERVICE_ROLE_KEY!;
  const read=async()=>{try{return await profile(env,service,before.id,true)}catch{return null}};
  // If the flag was false already, never clear a newly introduced requirement.
  if(!before.must_change_password){
    const checked=await read();
    if(checked)return checked.must_change_password===false;
    return (await read())?.must_change_password===false;
  }
  const path=`/rest/v1/profiles?id=eq.${encodeURIComponent(before.id)}&status=eq.active&must_change_password=eq.true&updated_at=eq.${encodeURIComponent(before.updated_at)}&select=id,must_change_password`;
  for(let n=0;n<2;n++){
    try{await upstream(env,path,service,"PATCH",{must_change_password:false,updated_at:new Date().toISOString()},true,"return=representation");}catch{/* response may be lost after commit; read back exact row */}
    const checked=await read();
    if(checked?.must_change_password===false)return true;
    // Do not clear a concurrent admin's new password-rotation requirement.
    if(checked && checked.updated_at!==before.updated_at)return false;
  }
  return false;
}

export async function changeAuthenticatedPassword(request: Request, env: PasswordEnv, actor: PasswordActor, requestId: string, headers: HeadersInit): Promise<Response> {
  const fail=(status:number,code:string,message:string,changed?:boolean|null,retryAfter?:string)=>response({
    ok:false,error:{code,message,user_safe_message:message,request_id:requestId},request_id:requestId,
    ...(changed===undefined?{}:{password_changed:changed,setup_complete:false}),
  },status,headers,retryAfter);
  if(actor.kind!=="user"||!actor.userId||!actor.accessToken||!uuid.test(actor.userId))return fail(403,"PASSWORD_CHANGE_USER_REQUIRED","A signed-in user is required.");
  let input:unknown;
  try{
    if(Number(request.headers.get("content-length")??0)>4096)return fail(413,"PASSWORD_CHANGE_TOO_LARGE","Password change request is too large.");
    const bytes=await request.arrayBuffer();if(bytes.byteLength>4096)return fail(413,"PASSWORD_CHANGE_TOO_LARGE","Password change request is too large.");
    input=JSON.parse(new TextDecoder().decode(bytes));
  }catch{return fail(400,"PASSWORD_CHANGE_INVALID","Invalid password change request.");}
  if(!input||typeof input!=="object"||Array.isArray(input))return fail(400,"PASSWORD_CHANGE_INVALID","Invalid password change request.");
  const body=input as Record<string,unknown>;
  if(Object.keys(body).some(key=>!["password","expected_user_id","expected_session_id","required"].includes(key))||
     typeof body.password!=="string"||body.password.length<8||body.password.length>256||typeof body.required!=="boolean"||
     typeof body.expected_user_id!=="string"||typeof body.expected_session_id!=="string"||!uuid.test(body.expected_session_id))return fail(400,"PASSWORD_CHANGE_INVALID","Password must be 8–256 characters and include current session verification.");
  if(body.expected_user_id!==actor.userId)return fail(409,"PASSWORD_CHANGE_SESSION_CHANGED","Your signed-in account has changed. Sign in again.");
  if(!env.SUPABASE_URL||!env.SUPABASE_PUBLISHABLE_KEY||!env.SUPABASE_SERVICE_ROLE_KEY)return fail(503,"PASSWORD_CHANGE_UNAVAILABLE","Password change is temporarily unavailable.");
  const token=actor.accessToken,userId=actor.userId;
  let before:PasswordProfile|null;
  try{
    // Supabase verifies the SAME bearer independently of cached gateway auth.
    const [userRes,ctxRes]=await Promise.all([upstream(env,"/auth/v1/user",token),upstream(env,"/rest/v1/rpc/get_auth_context",token,"POST",{})]);
    if(userRes.status===401||userRes.status===403)return fail(401,"PASSWORD_CHANGE_SESSION_EXPIRED","Your session has expired. Sign in again.");
    if(!userRes.ok||!ctxRes.ok)return fail(503,"PASSWORD_CHANGE_UNAVAILABLE","Your account could not be verified. Try again.");
    const user=await safeJson(userRes) as {id?:unknown}|null, context=await safeJson(ctxRes);
    // JWT fields are interpreted only AFTER Auth validates that same token,
    // and independently verified PostgREST context confirms its exact actor.
    const claims=tokenClaims(token);
    if(user?.id!==userId||claims?.sub!==userId||claims.session_id!==body.expected_session_id||!validContext(context,userId))return fail(403,"PASSWORD_CHANGE_SESSION_MISMATCH","Your signed-in account or session could not be verified.");
    before=await profile(env,token,userId);
    if(!before)return fail(403,"PASSWORD_CHANGE_PROFILE_DENIED","Your active profile could not be verified.");
    if(body.required===true&&!before.must_change_password)return fail(409,"PASSWORD_CHANGE_NOT_REQUIRED","Password setup is no longer required. Sign in again.");
    if(!await attemptLock(env,userId))return fail(429,"PASSWORD_CHANGE_BUSY","A recent password change was attempted. Wait one minute before trying again.",undefined,"60");
  }catch{return fail(503,"PASSWORD_CHANGE_UNAVAILABLE","Your account could not be verified. No password change was submitted.");}
  let mutation:Response;
  try{
    mutation=await upstream(env,"/auth/v1/user",token,"PUT",{password:body.password});
  }catch{return fail(503,"PASSWORD_CHANGE_OUTCOME_UNKNOWN","Password change could not be confirmed. Try signing in with the new password before attempting another change.",null);}
  if(!mutation.ok){
    if(mutation.status>=500)return fail(503,"PASSWORD_CHANGE_OUTCOME_UNKNOWN","Password change could not be confirmed. Try signing in with the new password before attempting another change.",null);
    if(mutation.status===401)return fail(401,"PASSWORD_CHANGE_SESSION_EXPIRED","Your session has expired. Sign in again.");
    const provider=await safeJson(mutation) as {code?:unknown;error_code?:unknown}|null;
    const code=provider?.code??provider?.error_code;
    if(code==="reauthentication_needed"||code==="reauthentication_not_valid")return fail(403,"PASSWORD_CHANGE_REAUTH_REQUIRED","Supabase requires account reauthentication. Sign in again or use the secure password-reset link.");
    if(code==="same_password")return fail(400,"PASSWORD_CHANGE_SAME","Choose a different password.");
    if(code==="weak_password")return fail(400,"PASSWORD_CHANGE_WEAK","Choose a stronger password.");
    return fail(mutation.status===429?429:400,"PASSWORD_CHANGE_REJECTED","The authentication service rejected the password change. Check password requirements and retry deliberately.");
  }
  const changed=await safeJson(mutation) as {id?:unknown}|null;
  if(changed?.id!==userId)return fail(503,"PASSWORD_CHANGE_OUTCOME_UNKNOWN","Password change could not be confirmed for your account. Sign in again before retrying.",null);
  if(!await completeFlag(env,before))return fail(409,"PASSWORD_CHANGE_SETUP_UNCONFIRMED","Password changed, but account setup could not be confirmed. Sign in with the new password and follow the setup instructions.",true);
  return response({ok:true,password_changed:true,setup_complete:true,user_id:userId,request_id:requestId},200,headers);
}
