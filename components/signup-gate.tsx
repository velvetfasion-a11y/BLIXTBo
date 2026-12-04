"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { ProviderButton } from "@/components/auth-card";
import { IconLock } from "@/components/icons";
import { Button, Sheet } from "@/components/ui";
import { appleErrorMessage, googleErrorMessage, signInWithApple, signInWithGoogle, signOutGoogle } from "@/lib/firebase/auth";
import { getAuthFlow, getServerAuthFlow, setAuthFlow, subscribeAuthFlow } from "@/lib/firebase/auth-flow";
import { firebaseConfigured } from "@/lib/firebase/client";
import { completeSignIn } from "@/lib/firebase/complete-sign-in";
import { landlordLabel } from "@/lib/landlord-logos";
import { useStore } from "@/lib/store";
import type { Listing } from "@/lib/types";

type Provider = "google" | "apple";

/**
 * Shown when someone who is not signed in swipes. One tap on Google or Apple creates the account (or
 * signs in to the existing one) with the same functions the sign-in card uses. "Jag har redan konto"
 * goes to the ordinary login page.
 */
export function SignupGate({
  listing,
  onClose,
  onLeave,
  onSkip,
  onHideLandlord,
}: {
  listing: Listing;
  onClose: () => void;
  onLeave: () => void;
  /** Same dismiss path as the Nej button. */
  onSkip: (listingId: string) => void;
  onHideLandlord: (sourceId: string) => void;
}) {
  const store = useStore();
  const router = useRouter();
  const flow = useSyncExternalStore(subscribeAuthFlow, getAuthFlow, getServerAuthFlow);
  const opening = flow.opening;

  useEffect(() => () => setAuthFlow({ opening: null, error: "" }), []);

  async function continueProvider(provider: Provider) {
    setAuthFlow({ error: "", opening: provider });
    if (!firebaseConfigured()) {
      setAuthFlow({
        error:
          provider === "apple"
            ? "Apple-inloggningen är inte tillgänglig just nu. Försök igen om en stund."
            : "Google-inloggningen är inte tillgänglig just nu. Försök igen om en stund.",
        opening: null,
      });
      return;
    }
    try {
      // Straight from the tap, so Safari allows the popup.
      const result = provider === "apple" ? await signInWithApple() : await signInWithGoogle();
      if (!result) return;
      const outcome = await completeSignIn(store, { credential: result, method: provider });
      if (!outcome.ok) {
        setAuthFlow({ error: outcome.message, opening: null });
        return;
      }
      onLeave();
      router.push("/guide");
    } catch (caught) {
      console.error(caught);
      setAuthFlow({ error: provider === "apple" ? appleErrorMessage(caught) : googleErrorMessage(caught), opening: null });
      await signOutGoogle().catch(() => undefined);
    }
  }

  function haveAccount() {
    // An e-mail "login" on this device is only local. Clear it so the login page opens instead of bouncing back.
    store.logout();
    onLeave();
    router.push("/");
  }

  const busy = opening !== null;
  const landlord = listing.sourceName || store.sources.find((item) => item.id === listing.sourceId)?.name || landlordLabel(listing.sourceId);

  function skipThis() {
    onSkip(listing.id);
    onClose();
  }

  function skipLandlord() {
    onHideLandlord(listing.sourceId);
    onClose();
  }

  return (
    <Sheet open title="Logga in för att fortsätta" onClose={onClose}>
      <div className="space-y-4" data-testid="signup-gate">
        <span className="grid h-10 w-10 place-items-center rounded-full bg-pine-soft text-pine-deep" aria-hidden>
          <IconLock className="h-5 w-5" />
        </span>
        <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">Logga in för att fortsätta</h2>
        <p className="text-sm leading-relaxed text-soft">Vi skapar ett konto med din e-post. Inloggningen är krypterad och säker.</p>
        <div className="flex flex-col gap-3">
          <ProviderButton
            provider="google"
            label="Fortsätt med Google"
            pendingLabel="Öppnar Google…"
            pending={opening === "google"}
            disabled={busy}
            onClick={() => void continueProvider("google")}
          />
          <ProviderButton
            provider="apple"
            label="Fortsätt med Apple"
            pendingLabel="Öppnar Apple…"
            pending={opening === "apple"}
            disabled={busy}
            onClick={() => void continueProvider("apple")}
          />
        </div>
        {flow.error ? (
          <p className="text-center text-sm leading-5 text-danger" role="alert">
            {flow.error}
          </p>
        ) : null}
        <Button size="lg" variant="outline" className="w-full" disabled={busy} onClick={haveAccount}>
          Jag har redan konto
        </Button>
        <div className="space-y-2 border-t border-line pt-4">
          <p className="text-sm font-medium">Hoppa över</p>
          <Button size="md" variant="soft" className="w-full" disabled={busy} onClick={skipThis}>
            Hoppa över bara den här
          </Button>
          <Button size="md" variant="soft" className="h-auto min-h-11 w-full py-2" disabled={busy} onClick={skipLandlord}>
            <span className="min-w-0 break-words">Hoppa över alla från {landlord}</span>
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
