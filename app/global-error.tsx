"use client";

import { ErrorScreen } from "@/components/errors/error-screen";
import { useEffect } from "react";
import { safeEmployeeErrorReference } from "@/lib/employee-error-reference";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(()=>{console.error("PSS employee global error",{digest:safeEmployeeErrorReference(error.digest)});},[error]);
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        <ErrorScreen statusCode={500} retry={reset} homeUrl="/" requestId={safeEmployeeErrorReference(error.digest)} />
      </body>
    </html>
  );
}
