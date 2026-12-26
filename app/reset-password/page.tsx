"use client";
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AuthShell from "@/components/auth/auth-shell";

async function exactJson(response: Response): Promise<Record<string, unknown> | null> {
  if (response.redirected || !response.headers.get("content-type")?.includes("application/json")) return null;
  try { const result = await response.json(); return result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null; } catch { return null; }
}
const signIn=<a href="/sign-in" className="block text-center text-xs font-semibold text-[#2563eb] hover:underline">Return to sign in</a>;
function PasswordEntry({required,pending,error,submit}:{required:boolean;pending:boolean;error:string;submit:(password:string,confirm:string)=>Promise<void>}) {
  const [password,setPassword]=useState(""),[confirm,setConfirm]=useState("");
  return <AuthShell eyebrow="Account security" title="Set a new password" description={required?"Your Super Admin provided a temporary password. Choose a new password before continuing.":"Your email link verified this password-reset request. Choose a strong password for the operations workspace."}><form onSubmit={event=>{event.preventDefault();void submit(password,confirm);}} className="space-y-5"><label className="block text-xs font-semibold text-[#344259]">New password<input required minLength={8} maxLength={256} type="password" disabled={pending} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={e=>setPassword(e.target.value)} className="mt-2 h-12 w-full rounded-xl border border-[#dbe5f2] bg-[#f8fafc] px-3 text-sm outline-none focus:border-[#2563eb] focus:bg-white focus:ring-4 focus:ring-[#2563eb]/10"/></label><label className="block text-xs font-semibold text-[#344259]">Confirm password<input required minLength={8} maxLength={256} type="password" disabled={pending} autoComplete="new-password" placeholder="Repeat your password" value={confirm} onChange={e=>setConfirm(e.target.value)} className="mt-2 h-12 w-full rounded-xl border border-[#dbe5f2] bg-[#f8fafc] px-3 text-sm outline-none focus:border-[#2563eb] focus:bg-white focus:ring-4 focus:ring-[#2563eb]/10"/></label>{error&&<p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}<button disabled={pending} aria-busy={pending} className="h-12 w-full rounded-xl bg-[#2563eb] text-sm font-semibold text-white shadow-lg shadow-[#2563eb]/20 disabled:opacity-60">{pending?"Updating…":"Update password"}</button>{signIn}</form></AuthShell>;
}
function PasswordForm() {
  const router = useRouter(), searchParams = useSearchParams(), required = searchParams.get("required") === "1";
  const [checkVersion,setCheckVersion]=useState(0),[pending,setPending]=useState(false);
  const request=useMemo(()=>({required,checkVersion}),[required,checkVersion]);
  type Verification={request:typeof request;token:string|null;error:string;done:boolean};
  const [verification,setVerification]=useState<Verification|null>(null);
  const currentVerification=verification?.request===request?verification:null;
  const checking=!currentVerification,contextToken=currentVerification?.token??null,error=currentVerification?.error??"",done=currentVerification?.done??false;
  const inFlight=useRef(false);
  const activeRequest=useRef<typeof request|null>(null);
  useLayoutEffect(()=>{
    activeRequest.current=request;
    return()=>{if(activeRequest.current===request)activeRequest.current=null;};
  },[request]);
  useEffect(() => {
    const controller=new AbortController();
    const active=()=>!controller.signal.aborted&&activeRequest.current===request;
    void (async()=>{
      try{
        const response=await fetch(`/api/auth/recovery-status${required?"?required=1":""}`,{cache:"no-store",redirect:"error",signal:controller.signal});
        const result=await exactJson(response);
        if(!active())return;
        if(!response.ok||result?.allowed!==true||typeof result.contextToken!=="string"||!result.contextToken){
          setVerification({request,token:null,done:false,error:typeof result?.error==="string"?result.error:"Reset session could not be verified. Open the reset link again or sign in."});return;
        }
        setVerification({request,token:result.contextToken,error:"",done:false});
      }catch{if(active())setVerification({request,token:null,done:false,error:"Password setup is temporarily unavailable. Try again."});}
    })();
    return()=>controller.abort();
  },[required,request]);
  async function submit(password:string,confirm:string){
    if(inFlight.current||done||!contextToken||activeRequest.current!==request)return;
    const update=(token:string|null,message:string,complete=false)=>setVerification({request,token,error:message,done:complete});
    update(contextToken,"");
    if(password.length<8||password.length>256||password!==confirm){update(contextToken,"Use 8–256 characters and matching passwords.");return;}
    inFlight.current=true;setPending(true);
    try{
      const response=await fetch("/api/auth/reset-password",{method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},body:JSON.stringify({password,required,contextToken})});
      const result=await exactJson(response);
      if(activeRequest.current!==request)return;
      if(!response.ok||result?.ok!==true){
        update(result?.password_changed===true||result?.password_changed===null?null:contextToken,typeof result?.error==="string"?result.error:"Password change was not confirmed. Sign in again before retrying.");
        return;
      }
      update(null,"",true);router.replace("/sign-in");
    }catch{
      if(activeRequest.current===request)update(null,"Password change was not confirmed. Try signing in with the new password before attempting another change.");
    }finally{
      inFlight.current=false;setPending(false);
      // A late result from a different verification mode may have changed the
      // server-side account state; require a fresh status before allowing
      // another user-initiated submission. Never replay the password.
      if(activeRequest.current&&activeRequest.current!==request)setCheckVersion(value=>value+1);
    }
  }
  if(!contextToken)return <AuthShell eyebrow="Account security" title={checking?"Verify your reset link":done?"Password updated":"Password setup"} description={checking?"Checking your secure password-reset session…":done?"Sign in with your new password.":"Use the reset link or sign in with your assigned temporary password."}>{error&&<p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}{!checking&&!done&&<button type="button" disabled={pending} onClick={()=>setCheckVersion(value=>value+1)} className="mb-3 min-h-11 w-full rounded-lg border text-sm font-semibold disabled:opacity-50">Retry verification</button>}{signIn}</AuthShell>;
  // The password fields are owned by the verified form. When its request is
  // superseded, it unmounts before paint and discards entered passwords.
  return <PasswordEntry required={required} pending={pending} error={error} submit={submit}/>;
}
export default function ResetPasswordPage() { return <Suspense><PasswordForm /></Suspense> }
