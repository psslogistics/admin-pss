"use client";
import { useEffect, useRef, useState } from "react";
import { EMPLOYEE_THEME_KEY, parseThemePreference, resolvedEmployeeTheme, type EmployeeTheme, type ThemePreference } from "@/lib/employee-theme";

function systemPreference() {
  try { return typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null; }
  catch { return null; }
}
function readPreference() {
  try { return parseThemePreference(window.localStorage.getItem(EMPLOYEE_THEME_KEY)); }
  catch { return null; }
}

export function useEmployeeTheme() {
  const [theme, setTheme] = useState<EmployeeTheme>("light");
  const [preference, setPreferenceState] = useState<ThemePreference>(null);
  const [ready, setReady] = useState(false);
  const choice = useRef<ThemePreference>(null);
  const apply = (selected: ThemePreference) => {
    choice.current = selected;
    const next = resolvedEmployeeTheme(selected, Boolean(systemPreference()?.matches));
    document.documentElement.classList.toggle("dark", next === "dark");
    setPreferenceState(selected);
    setTheme(next);
  };

  useEffect(() => {
    let disposed = false;
    const media = systemPreference();
    const initial = window.setTimeout(() => {
      if (disposed) return;
      apply(readPreference());
      setReady(true);
    }, 0);
    const onSystem = () => { if (choice.current === null) apply(null); };
    const onStorage = (event: StorageEvent) => {
      if (event.key === EMPLOYEE_THEME_KEY || event.key === null) apply(readPreference());
    };
    if (media?.addEventListener) media.addEventListener("change", onSystem);
    else media?.addListener?.(onSystem);
    window.addEventListener("storage", onStorage);
    return () => {
      disposed = true;
      window.clearTimeout(initial);
      if (media?.removeEventListener) media.removeEventListener("change", onSystem);
      else media?.removeListener?.(onSystem);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setPreference = (selected: ThemePreference) => {
    try {
      if (selected === null) window.localStorage.removeItem(EMPLOYEE_THEME_KEY);
      else window.localStorage.setItem(EMPLOYEE_THEME_KEY, selected);
    } catch { /* in-memory preference still works when storage is unavailable */ }
    apply(selected);
  };
  return { theme, preference, ready, setPreference, toggle: () => setPreference(theme === "dark" ? "light" : "dark") };
}
