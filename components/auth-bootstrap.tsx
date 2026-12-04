"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { getAuthFlow, setAuthFlow } from "@/lib/firebase/auth-flow";
import { useStore } from "@/lib/store";

/**
 * Finishes Google and Apple sign-in on whatever page the browser lands on, including the return
 * from a full-page redirect (iPad and iPhone Safari, home-screen apps):
 *  1. getRedirectResult() is awaited once; its result signs the person in, its error is shown.
 *  2. Firebase's restored session (onAuthStateChanged) signs the person in when the local store
 *     has nobody, so a session that survived but whose redirect result was lost still works.
 * Both end in the guide, the same place a click-through sign-in goes.
 */
export function AuthBootstrap() {
  const store = useStore();
  const router = useRouter();
  const storeRef = useRef(store);
  const routerRef = useRef(router);

  useEffect(() => {
    storeRef.current = store;
    routerRef.current = router;
  });

  useEffect(() => {
    if (!store.ready) return;
    let stop = () => {};
    let cancelled = false;

    async function start() {
      const [{ firebaseAuth, firebaseConfigured, usingEmulators }, authModule, { completeSignIn, methodFromUser }] = await Promise.all([
        import("@/lib/firebase/client"),
        import("@/lib/firebase/auth"),
        import("@/lib/firebase/complete-sign-in"),
      ]);
      if (cancelled || !firebaseConfigured() || usingEmulators()) return;

      const finish = async (input: Parameters<typeof completeSignIn>[1]) => {
        const outcome = await completeSignIn(storeRef.current, input);
        if (!outcome.ok) {
          setAuthFlow({ opening: null, error: outcome.message, verify: outcome.verify ?? "" });
          return;
        }
        setAuthFlow({ opening: null, error: "", verify: "" });
        routerRef.current.push("/guide");
      };

      let pending: "google" | "apple" | null = null;
      try {
        const result = await authModule.takeRedirectResult();
        pending = authModule.consumeRedirectProvider();
        if (result && !cancelled) {
          const method = authModule.providerMethod(result, pending);
          setAuthFlow({ opening: method, error: "" });
          await finish({ credential: result, method });
        }
      } catch (caught) {
        console.error(caught);
        pending = pending ?? authModule.consumeRedirectProvider();
        const message = pending === "apple" ? authModule.appleErrorMessage(caught) : authModule.googleErrorMessage(caught);
        setAuthFlow({ opening: null, error: message });
      }
      if (cancelled) return;

      const { onAuthStateChanged } = await import("firebase/auth");
      stop = onAuthStateChanged(firebaseAuth(), (user) => {
        if (!user || cancelled) return;
        const current = storeRef.current;
        if (current.user) return;
        if (getAuthFlow().opening) return;
        const method = methodFromUser(user);
        if (!method) return;
        if (method === "email" && !user.emailVerified) {
          // GB-54: they may have just clicked the link in Firebase's mail. Re-read before asking again.
          void import("@/lib/firebase/email-auth")
            .then(({ refreshVerified }) => refreshVerified(user))
            .catch(() => null)
            .then(() => finish({ user, method }));
          return;
        }
        void finish({ user, method });
      });
    }

    void start().catch((caught) => console.error(caught));
    return () => {
      cancelled = true;
      stop();
    };
  }, [store.ready]);

  return null;
}
