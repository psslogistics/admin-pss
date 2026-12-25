"use client";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
export type WorkspaceFeedback = { kind: "success" | "error" | "info"; message: string };

/** One dismissible notice; no timers or persisted content. Only explicit
 * confirmed success outcomes use the success presentation. */
export function WorkspaceToast({ feedback, dismiss, undo }: {
  feedback: WorkspaceFeedback | null;
  dismiss: () => void;
  undo?: () => void;
}) {
  if (!feedback) return null;
  const Icon = feedback.kind === "error" ? AlertCircle : feedback.kind === "success" ? CheckCircle2 : Info;
  const style = feedback.kind === "error" ? "border-destructive/40 text-destructive" : feedback.kind === "success" ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300" : "border-border text-foreground";
  return <aside aria-label="Workspace notification" className={`fixed bottom-4 right-4 left-4 z-40 flex max-w-full items-start gap-3 rounded-xl border bg-popover p-4 text-sm shadow-lg sm:left-auto sm:w-96 ${style}`}>
    <span aria-hidden="true"><Icon className="mt-0.5 size-4 shrink-0" /></span>
    <p role={feedback.kind === "error" ? "alert" : "status"} aria-atomic="true" className="min-w-0 flex-1 break-words">{feedback.message}</p>
    {undo && feedback.kind === "info" && <button type="button" onClick={undo} className="min-h-9 shrink-0 rounded border border-current px-2 text-xs font-semibold">Undo</button>}
    <button type="button" onClick={dismiss} aria-label="Dismiss workspace notification" className="grid size-9 shrink-0 place-items-center rounded hover:bg-accent"><X className="size-4" /></button>
  </aside>;
}
