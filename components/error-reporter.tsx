"use client";

import { useEffect } from "react";

/** Sends uncaught browser errors to our own API (no third party, no user data). At most 5 per page load. */
export function ErrorReporter() {
  useEffect(() => {
    let sent = 0;
    const seen = new Set<string>();
    const report = (message: string, source = "") => {
      if (!message || sent >= 5 || seen.has(message)) return;
      if (/ResizeObserver loop|Script error\.?$|Load failed|NetworkError|Failed to fetch/i.test(message)) return;
      seen.add(message);
      sent += 1;
      const body = JSON.stringify({ message: message.slice(0, 300), source: source.slice(0, 160), path: window.location.pathname });
      try {
        if (navigator.sendBeacon) navigator.sendBeacon("/api/telemetry/client-error", new Blob([body], { type: "application/json" }));
        else void fetch("/api/telemetry/client-error", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true });
      } catch {
        // Reporting must never break the page.
      }
    };
    const onError = (event: ErrorEvent) => report(event.message || String(event.error || ""), event.filename || "");
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      report(reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason ?? ""));
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
