"use client";

import { useEffect, useState } from "react";

/**
 * "checking": Firebase has not said yet. "signed-in": a real Firebase account is signed in (or Firebase is
 * off, as in local development). "signed-out": nobody is signed in with Google or Apple. An e-mail
 * "login" on this device is local only, so it counts as signed-out too.
 */
export type SessionState = "checking" | "signed-in" | "signed-out";

export function useFirebaseSession(): SessionState {
  const [state, setState] = useState<SessionState>("checking");

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    void (async () => {
      const { firebaseAuth, firebaseConfigured, usingEmulators } = await import("@/lib/firebase/client");
      if (cancelled) return;
      if (!firebaseConfigured() || usingEmulators()) {
        setState("signed-in");
        return;
      }
      const { onAuthStateChanged } = await import("firebase/auth");
      if (cancelled) return;
      stop = onAuthStateChanged(firebaseAuth(), (user) => setState(user ? "signed-in" : "signed-out"));
    })().catch((caught) => console.error(caught));
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  return state;
}
