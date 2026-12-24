"use client";
import { FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AuthShell from "@/components/auth/auth-shell";

async function exactJson(response: Response): Promise<Record<string, unknown> | null> {
  if (response.redirected || !response.headers.get("content-type")?.includes("application/json")) return null;
  try { const result = await response.json(); return result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null; } catch { return null; }
}
function PasswordForm() {
  const router = useRouter(), searchParams = useSearchParams(), required = searchParams.get("required") === "1";
  const [contextToken,setContextToken]=useState<string|null>(null), [checking,setChecking]=useState(true), [password,setPassword]=useState(""), [confirm,setConfirm]=useState(""), [error,setError]=useState(""), [done,setDone]=useState(false), [pending,setPending]=useState(false), [checkVersion,setCheckVersion]=useState(0);
  const inFlight = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    const controller=new AbortController(), current=++generation.current;
    setContextToken(null); setChecking(true); setError(""); setPassword(""); setConfirm("");
    void (async()=>{
      try{
        const response=await fetch(`/api/auth/recovery-status${required?"?required=1":""}`,{cache:"no-store",redirect:"error",signal:controller.signal});
        const result=await exactJson(response);
        if(controller.signal.aborted||current!==generation.current)return;
        if(!response.ok||result?.allowed!==true||typeof result.contextToken!=="string"||!result.contextToken){setError(typeof result?.error==="string"?result.error:"Reset session could not be verified. Open the reset link again or sign in.");return;}
        setContextToken(result.contextToken);
      }catch{if(!controller.signal.aborted&&current===generation.current)setError("Password setup is temporarily unavailable. Try again.");}
      finally{if(!controller.signal.aborted&&current===generation.current)setChecking(false);}
    })();
    return()=>{controller.abort();generation.current++;};
  },[required,checkVersion]);
  async function submit(event:FormEvent){
    event.preventDefault();
    if(inFlight.current||done||!contextToken)return;
    setError("");
    if(password.length<8||password.length>256||password!==confirm){setError("Use 8–256 characters and matching passwords.");return;}
    inFlight.current=true; setPending(true); const current=generation.current;
    try{
      const response=await fetch("/api/auth/reset-password",{method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},body:JSON.stringify({password,required,contextToken})});
      const result=await exactJson(response);
      if(current!==generation.current)return;
      if(!response.ok||result?.ok!==true){
        setError(typeof result?.error==="string"?result.error:"Password change was not confirmed. Sign in again before retrying.");
        if(result?.password_changed===true||result?.password_changed===null){setContextToken(null);setPassword("");setConfirm("");}
        return;
      }
      setDone(true);setContextToken(null);setPassword("");setConfirm("");router.replace("/sign-in");
    }catch{if(current===generation.current){setContextToken(null);setPassword("");setConfirm("");setError("Password change was not confirmed. Try signing in with the new password before attempting another change.");}}
    finally{inFlight.current=false;setPending(false);}
  }
  const signIn=<a href="/sign-in" className="block text-center text-xs font-semibold text-[#2563eb] hover:underline">Return to sign in</a>;
  if(!contextToken)return <AuthShell eyebrow="Account security" title={checking?"Verify your reset link":done?"Password updated":"Password setup"} description={checking?"Checking your secure password-reset session…":done?"Sign in with your new password.":"Use the reset link or sign in with your assigned temporary password."}>{error&&<p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}{!checking&&!done&&<button type="button" onClick={()=>setCheckVersion(value=>value+1)} className="mb-3 h-10 w-full rounded-lg border text-sm font-semibold">Retry verification</button>}{signIn}</AuthShell>;
  return <AuthShell eyebrow="Account security" title="Set a new password" description={required?"Your Super Admin provided a temporary password. Choose a new password before continuing.":"Your email link verified this password-reset request. Choose a strong password for the operations workspace."}><form onSubmit={submit} className="space-y-5"><label className="block text-xs font-semibold text-[#344259]">New password<input required minLength={8} maxLength={256} type="password" disabled={pending} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={e=>setPassword(e.target.value)} className="mt-2 h-12 w-full rounded-xl border border-[#dbe5f2] bg-[#f8fafc] px-3 text-sm outline-none focus:border-[#2563eb] focus:bg-white focus:ring-4 focus:ring-[#2563eb]/10"/></label><label className="block text-xs font-semibold text-[#344259]">Confirm password<input required minLength={8} maxLength={256} type="password" disabled={pending} autoComplete="new-password" placeholder="Repeat your password" value={confirm} onChange={e=>setConfirm(e.target.value)} className="mt-2 h-12 w-full rounded-xl border border-[#dbe5f2] bg-[#f8fafc] px-3 text-sm outline-none focus:border-[#2563eb] focus:bg-white focus:ring-4 focus:ring-[#2563eb]/10"/></label>{error&&<p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}<button disabled={pending||done} aria-busy={pending} className="h-12 w-full rounded-xl bg-[#2563eb] text-sm font-semibold text-white shadow-lg shadow-[#2563eb]/20 disabled:opacity-60">{pending?"Updating…":"Update password"}</button>{signIn}</form></AuthShell>;
}
export default function ResetPasswordPage() { return <Suspense><PasswordForm /></Suspense> }
