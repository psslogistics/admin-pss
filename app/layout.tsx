import type { Metadata } from "next";
import "./globals.css";
import { EMPLOYEE_THEME_INITIALIZER } from "@/lib/employee-theme";

export const metadata: Metadata = {
  title: "PSS Logistics | Employee Portal",
  description: "Internal operations workspace for PSS Logistics employees",
  icons: { icon: "/pss-mark.png" },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className="h-full antialiased"
    >
      <head>
        {/* Static pre-paint theme script; no request data is interpolated. */}
        <script dangerouslySetInnerHTML={{ __html: EMPLOYEE_THEME_INITIALIZER }} />
        <link rel="preconnect" href="https://pss-api.psslogisticsadmin.workers.dev" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="//pss-api.psslogisticsadmin.workers.dev" />
        <link rel="preconnect" href="https://qyelfkmafzspctqkrwxf.supabase.co" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="//qyelfkmafzspctqkrwxf.supabase.co" />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
