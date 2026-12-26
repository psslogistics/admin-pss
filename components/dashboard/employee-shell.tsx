"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, ChevronRight, LogOut, Menu, Moon, PanelLeftIcon, Search, Sun, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PssIcon } from "@/components/ui/icon";
import { BrandLogo } from "@/components/ui/brand-logo";
import { navigationGroups } from "@/components/navigation/navigation-config";
import { getEmployeeSearchIndex, searchEmployeeIndex } from "@/lib/employee-search";
import { useEmployee } from "@/components/dashboard/employee-provider";
import { createClient } from "@/lib/supabase/client";
import { clearPssSession } from "@/lib/pss-api";
import { useEmployeeTheme } from "@/hooks/use-employee-theme";
import { useModalKeyboard } from "@/hooks/use-modal-keyboard";

function Brand({ compact = false }: { compact?: boolean }) { return <div className={cn("flex items-center gap-2.5", compact && "justify-center")}><BrandLogo compact={compact} className={compact ? "" : "h-9 w-[132px]"} />{!compact && <span className="sr-only">PSS Logistics</span>}</div>; }
function Avatar({ initials, small = false }: { initials: string; small?: boolean }) { return <div className={cn("grid shrink-0 place-items-center rounded-full bg-primary/10 font-semibold text-primary", small ? "size-8 text-xs" : "size-11 text-sm")}>{initials}</div>; }

export default function EmployeeShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, can, notifications, clients, tasks, activity, shipments, bootstrapError, ticketMessagesError, hydrated, settings } = useEmployee();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [settledSearch, setSettledSearch] = useState("");
  const { theme, preference: themePreference, ready: themeReady, setPreference: setThemePreference, toggle: toggleTheme } = useEmployeeTheme();

  const profileRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const visibleGroups = useMemo(() => navigationGroups.map((group) => ({ ...group, items: group.items.filter((item) => can(item.permission)) })).filter((group) => group.items.length), [can]);
  const visibleItems = useMemo(() => visibleGroups.flatMap((group) => group.items), [visibleGroups]);
  const currentRoute = visibleItems.find((item) => item.href === pathname || (item.href === "/dashboard/myClients" && pathname.startsWith(item.href)))?.title ?? "Workspace";
  const searchIndex = useMemo(() => searchOpen ? getEmployeeSearchIndex(profile, clients, tasks, activity, notifications, shipments) : [], [searchOpen, profile, clients, tasks, activity, notifications, shipments]);
  useEffect(() => { if (!searchOpen) return; const timer = window.setTimeout(() => setSettledSearch(searchQuery.trim()), 150); return () => window.clearTimeout(timer); }, [searchQuery, searchOpen]);
  const searchPending = searchQuery.trim() !== settledSearch;
  const searchResults = useMemo(() => searchPending ? [] : searchEmployeeIndex(settledSearch, searchIndex), [searchPending, settledSearch, searchIndex]);
  const unreadCount = notifications.filter((item) => !item.read).length;

  useEffect(() => {
    const labelTicketReply = () => {
      document.querySelectorAll<HTMLTextAreaElement>('textarea[placeholder="Write a reply..."]').forEach((field) => {
        if (!field.getAttribute("aria-label")) field.setAttribute("aria-label", "Ticket reply");
      });
    };
    labelTicketReply();
    const main = document.querySelector("main");
    if (!main) return;
    const observer = new MutationObserver(labelTicketReply);
    observer.observe(main, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);

  const signOut = async () => {
    setProfileOpen(false);
    clearPssSession();
    const supabase = createClient();
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const apiBase = process.env.NEXT_PUBLIC_PSS_API_URL;
      if (session?.access_token && apiBase) {
        // Do not let a slow/unavailable revocation endpoint strand the employee
        // in the authenticated shell. The local Supabase session must be
        // cleared immediately; the best-effort server revocation is still sent
        // with keepalive so replay protection remains effective when available.
        void fetch(`${apiBase.replace(/\/$/, "")}/v1/employee/session/revoke`, { method: "POST", headers: { Authorization: `Bearer ${session.access_token}` }, keepalive: true }).catch(() => undefined);
      }
    } catch { /* local sign-out must still complete if the revoke request is unavailable */ }
    await supabase.auth.signOut({ scope: "local" });
    router.replace("/sign-in");
    router.refresh();
  };

  useEffect(() => {
    const handleAuthExpired = () => {
      router.replace("/sign-in?reason=session-expired");
      router.refresh();
    };
    window.addEventListener("pss-auth-expired", handleAuthExpired);
    return () => window.removeEventListener("pss-auth-expired", handleAuthExpired);
  }, [router]);

  useEffect(() => { if (!profileOpen) return; const closeOutside = (event: MouseEvent) => { if (profileRef.current && !profileRef.current.contains(event.target as Node)) setProfileOpen(false); }; const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setProfileOpen(false); }; document.addEventListener("mousedown", closeOutside); window.addEventListener("keydown", closeOnEscape); return () => { document.removeEventListener("mousedown", closeOutside); window.removeEventListener("keydown", closeOnEscape); }; }, [profileOpen]);
  const searchDialog = useModalKeyboard<HTMLDivElement>(searchOpen, () => setSearchOpen(false));
  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);
  useEffect(() => { const shortcut = (event: KeyboardEvent) => { if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) { if (document.querySelector('[role="dialog"][aria-modal="true"]:not(#employee-search-dialog)')) return; event.preventDefault(); setSearchOpen((value) => !value); } }; window.addEventListener("keydown", shortcut); return () => window.removeEventListener("keydown", shortcut); }, []);

  return <div className="min-h-svh bg-background text-foreground">
    {sidebarOpen && <button aria-label="Close navigation" className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[2px] md:hidden" onClick={() => setSidebarOpen(false)} />}
    <aside className={cn("fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-sidebar-border/70 bg-sidebar text-sidebar-foreground transition-[width,transform] duration-200 ease-linear motion-reduce:transition-none md:translate-x-0", collapsed && "md:w-12", sidebarOpen ? "visible translate-x-0" : "invisible -translate-x-full md:visible")}>
      <div className={cn("flex h-14 items-center border-b border-sidebar-border/50 px-4", collapsed && "md:justify-center md:px-2")}><Brand compact={collapsed} /><button aria-label="Close navigation" className="ml-auto grid size-11 place-items-center rounded-lg hover:bg-sidebar-accent md:hidden" onClick={() => setSidebarOpen(false)}><X className="size-4" /></button></div>
      <nav className="flex-1 overflow-y-auto px-2 py-4">{visibleGroups.map((group) => <div key={group.label} className="mb-5"><p className={cn("mb-2 px-3 text-xs font-semibold uppercase tracking-[0.16em] text-sidebar-foreground", collapsed && "md:hidden")}>{group.label}</p><div className="space-y-1">{group.items.map((item) => { const active = pathname === item.href || (item.href === "/dashboard/myClients" && pathname.startsWith(item.href)); return <Link key={item.href} prefetch={false} href={item.href} onMouseEnter={() => router.prefetch(item.href)} onClick={() => setSidebarOpen(false)} title={collapsed ? item.title : undefined} className={cn("flex h-9 items-center gap-3 rounded-lg px-3 text-sm transition-colors", active ? "bg-sidebar-primary/10 font-medium text-sidebar-primary" : "text-sidebar-foreground/65 hover:bg-sidebar-accent hover:text-sidebar-foreground", collapsed && "md:justify-center md:px-0")}><PssIcon name={item.icon} size="md" className="shrink-0" /><span className={cn(collapsed && "md:hidden")}>{item.title}</span>{active && !collapsed && <ChevronRight className="ml-auto size-3.5 opacity-50" />}</Link>; })}</div></div>)}</nav>
      <div className={cn("border-t border-sidebar-border/50 p-3", collapsed && "md:px-2")}><div className={cn("flex items-center gap-2.5 rounded-lg bg-sidebar-accent/60 p-2", collapsed && "md:justify-center md:bg-transparent md:p-0")}><Avatar initials={profile.initials} small /><div className={cn("min-w-0", collapsed && "md:hidden")}><p className="truncate text-xs font-medium">{profile.name}</p><p className="truncate text-xs text-sidebar-foreground/45">Authenticated employee</p></div></div></div>
    </aside>
    <div className={cn("min-h-svh transition-[padding] duration-200 motion-reduce:transition-none md:pl-64", collapsed && "md:pl-12")}>
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border/70 bg-background/90 px-4 backdrop-blur-xl"><button aria-label="Open navigation" className="grid size-11 place-items-center rounded-lg hover:bg-muted md:hidden" onClick={() => setSidebarOpen(true)}><Menu className="size-5" /></button><button aria-label="Toggle sidebar" className="hidden size-11 place-items-center rounded-lg text-muted-foreground hover:bg-muted md:grid" onClick={() => setCollapsed((value) => !value)}><PanelLeftIcon className="size-4" /></button><span className="min-w-0 max-w-[30vw] truncate text-sm font-semibold">{currentRoute}</span><button onClick={() => setSearchOpen(true)} aria-label="Search tasks, clients, shipments" className="ml-auto flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border/60 bg-muted/40 px-3 text-sm text-muted-foreground hover:bg-muted/60 sm:ml-8"><Search className="size-4 shrink-0 opacity-60" /><span className="truncate text-left">Search tasks, clients, shipments...</span><kbd className="ml-auto hidden shrink-0 text-xs sm:inline">⌘ K</kbd></button>{can("admin.notifications.view") && <Link prefetch={false} href="/dashboard/notifications" aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread in recent notifications` : ""}`} title="Unread count from recent notifications" className="relative grid size-11 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"><Bell className="size-[18px]" />{unreadCount > 0 && <span className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full border-2 border-background bg-destructive px-1 text-xs text-destructive-foreground">{unreadCount}</span>}</Link>}<button aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} disabled={!themeReady} aria-pressed={theme==="dark"} onClick={toggleTheme} className="grid size-11 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none">{theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}</button><div className="relative" ref={profileRef}><button onClick={() => setProfileOpen((value) => !value)} aria-label="Open employee menu" aria-expanded={profileOpen} className="grid size-11 place-items-center rounded-lg"><Avatar initials={profile.initials} small /></button>{profileOpen && <div className="absolute right-0 top-11 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-1.5 shadow-lg"><div className="border-b border-border/60 px-3 py-2"><p className="text-sm font-medium">{profile.name}</p><p className="text-xs text-muted-foreground">{profile.role}</p><p className="mt-1 text-xs text-muted-foreground">Authenticated employee</p></div>{can("admin.profile.view") && <Link prefetch={false} href="/dashboard/profile" onClick={() => setProfileOpen(false)} className="mt-1 flex min-h-11 items-center rounded-lg px-3 py-2 text-sm hover:bg-accent">Profile</Link>}{themePreference !== null && <button type="button" onClick={() => { setThemePreference(null); setProfileOpen(false); }} className="mt-1 block min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-accent">Use device theme</button>}<button type="button" onClick={() => void signOut()} className="mt-1 flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-destructive hover:bg-destructive/10"><LogOut className="size-4" />Sign out</button></div>}</div></header>
      <main data-compact-layout={settings.compactLayout ? "true" : "false"} className="mx-auto min-w-0 w-full max-w-[1500px] p-4">{bootstrapError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"><span><strong>Production workspace data is unavailable.</strong> {bootstrapError} Empty counts and lists are not being shown as valid data.</span><button type="button" onClick={() => window.location.reload()} className="font-semibold underline">Retry workspace</button></div>}{ticketMessagesError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"><span><strong>Ticket conversation history is unavailable.</strong> {ticketMessagesError} Ticket list remains available.</span><button type="button" onClick={() => window.location.reload()} className="font-semibold underline">Retry messages</button></div>}{hydrated && !bootstrapError ? children : !hydrated ? <div role="status" aria-label="Loading your workspace" className="space-y-4"><p className="text-sm text-muted-foreground">Loading your workspace…</p><div aria-hidden="true" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <div key={index} className="h-28 animate-pulse rounded-xl border border-border bg-card" />)}</div><div aria-hidden="true" className="h-64 animate-pulse rounded-xl border border-border bg-card" /></div> : null}</main>
    </div>
    {searchOpen && <div className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh]" onClick={() => setSearchOpen(false)}><div className="absolute inset-0 bg-background/60 backdrop-blur-sm" /><div id="employee-search-dialog" ref={searchDialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Search workspace" className="relative mx-4 w-full max-w-lg overflow-hidden rounded-xl border border-border bg-popover shadow-2xl" onClick={(event) => event.stopPropagation()}><div className="flex h-12 items-center gap-3 border-b border-border/60 px-4"><Search className="size-[18px] text-muted-foreground" /><input ref={searchRef} aria-label="Search visible workspace records" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search visible workspace records..." className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" /><button type="button" aria-label="Close workspace search" onClick={() => setSearchOpen(false)} className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent"><X className="size-4" /></button></div><div className="max-h-80 overflow-y-auto p-2">{!searchQuery.trim() ? <p className="p-4 text-center text-xs text-muted-foreground">Search includes loaded, permitted records for {profile.name}. Use the Shipments register for a full shipment search.</p> : searchPending ? <p role="status" className="p-4 text-center text-xs text-muted-foreground">Searching visible records…</p> : searchResults.length ? searchResults.map((result) => <Link prefetch={false} key={result.id} href={result.href} onClick={() => { setSearchOpen(false); setSearchQuery(""); }} className="flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-accent"><Search className="mt-0.5 size-4 shrink-0 text-primary" /><span className="min-w-0"><span className="flex items-center gap-2 text-xs font-semibold"><span className="truncate">{result.title}</span><span className="rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{result.type}</span></span><span className="mt-0.5 block break-words text-sm text-muted-foreground">{result.detail}</span></span></Link>) : <p className="p-4 text-center text-xs text-muted-foreground">No matching permitted records.</p>}</div></div></div>}
  </div>;
}
