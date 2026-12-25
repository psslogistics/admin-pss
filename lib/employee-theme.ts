export const EMPLOYEE_THEME_KEY = "pss-theme";
export type EmployeeTheme = "light" | "dark";
export type ThemePreference = EmployeeTheme | null;

export function parseThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : null;
}

export function resolvedEmployeeTheme(preference: ThemePreference, systemDark: boolean): EmployeeTheme {
  return preference ?? (systemDark ? "dark" : "light");
}

/** Static audited script: no interpolated request/user data. Runs before first paint. */
export const EMPLOYEE_THEME_INITIALIZER = `(function(){var p=null,d=false;try{var v=localStorage.getItem("pss-theme");if(v==="light"||v==="dark")p=v;}catch(_){}try{d=window.matchMedia("(prefers-color-scheme: dark)").matches;}catch(_){}document.documentElement.classList.toggle("dark",p==="dark"||(p===null&&d));})();`;
