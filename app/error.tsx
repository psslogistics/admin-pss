"use client";

import { useEffect } from "react";
import { ErrorScreen } from "@/components/errors/error-screen";
import { safeEmployeeErrorReference } from "@/lib/employee-error-reference";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("PSS employee route error", { digest: safeEmployeeErrorReference(error.digest) });
  }, [error]);

  return <ErrorScreen statusCode={500} retry={reset} homeUrl="/" requestId={safeEmployeeErrorReference(error.digest)} />;
}

