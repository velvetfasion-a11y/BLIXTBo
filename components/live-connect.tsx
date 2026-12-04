"use client";

import { useState } from "react";
import { IconCheck } from "@/components/icons";
import { LiveLogin, type LiveResult } from "@/components/live-login";
import { SourceMark } from "@/components/source-mark";
import { Button, PrivacyNote } from "@/components/ui";
import { useStore } from "@/lib/store";
import type { Listing, Source } from "@/lib/types";

/**
 * GB-57: how a person connects a password landlord. No password is typed into Blixtbo. The landlord's own
 * page opens in a window here and the person logs in or signs up on it themselves.
 */
export function LiveConnect({
  source,
  listing,
  onLiveChange,
  onClose,
}: {
  source: Source;
  listing: Listing | null;
  onLiveChange: (open: boolean) => void;
  onClose: () => void;
}) {
  const store = useStore();
  const user = store.user;
  const link = store.connections[source.id];
  const [mode, setMode] = useState<"login" | "signup" | null>(null);
  const [result, setResult] = useState<LiveResult | null>(null);
  const [appliedTo, setAppliedTo] = useState<string | null>(null);
  const waiting = link?.step && link.step.state === "needs_step" ? link.step : null;

  function begin(next: "login" | "signup") {
    setMode(next);
    onLiveChange(true);
  }

  async function connected(done: LiveResult) {
    setResult(done);
    await store.refreshLandlord();
    if (listing && !done.partial) {
      const sent = store.apply(listing.id, { quiet: true });
      if (sent.status === "applied") setAppliedTo(listing.address);
    }
  }

  function back() {
    setMode(null);
    onLiveChange(false);
  }

  if (result) {
    return (
      <div className="mt-5 space-y-4 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-pine-soft text-pine">
          <IconCheck className="h-6 w-6" />
        </div>
        <h2 className="font-serif text-[1.6rem] leading-tight tracking-[-0.03em]">Kopplat ✓</h2>
        <p className="text-sm leading-relaxed text-soft">
          {result.partial === "needs_identity"
            ? `Du är inloggad hos ${source.name}. ${source.name} vill att du verifierar dig med BankID på din egen enhet. Blixtbo ser inte ditt BankID.`
            : result.partial === "needs_email"
              ? `Du är inloggad hos ${source.name}. Bekräfta e-posten från ${source.name} så är allt klart.`
              : appliedTo
                ? `Ansökan till ${appliedTo} är köad. Du får en notis när den är skickad.`
                : `Nästa ja hos ${source.name} skickas med ditt konto där.`}
        </p>
        <Button size="lg" className="w-full" onClick={onClose}>
          Klart
        </Button>
      </div>
    );
  }

  if (mode) {
    return (
      <div className="mt-3">
        <LiveLogin
          sourceId={source.id}
          name={source.name}
          mode={mode}
          prefill={{ name: user?.name ?? "", email: user?.email ?? "", phone: user?.profile.phone ?? "" }}
          onConnected={(done) => void connected(done)}
          onBack={back}
        />
      </div>
    );
  }

  const known = Boolean(link && link.status !== "none");
  return (
    <div className="mt-5 space-y-4">
      <div className="flex items-center gap-3">
        <SourceMark id={source.id} name={source.name} />
        <div>
          <p className="text-xs text-soft">{source.kind}</p>
          <p className="text-lg font-semibold tracking-tight">{source.name}</p>
        </div>
      </div>
      <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">
        {known ? `Logga in hos ${source.name} igen` : `Logga in hos ${source.name}`}
      </h2>
      <p className="text-sm leading-relaxed text-soft">
        {source.name}s egen sida öppnas här i Blixtbo. Du loggar in eller skapar konto själv, direkt hos {source.name}. Blixtbo ser inte ditt lösenord. Sedan kan du svara ja utan att logga in igen.
      </p>
      {waiting ? (
        <div className="space-y-1 rounded-2xl border border-line bg-paper-deep px-4 py-3 text-sm leading-relaxed">
          <p className="font-medium">{waiting.title}</p>
          {waiting.body ? <p className="text-soft">{waiting.body}</p> : null}
        </div>
      ) : null}
      <Button size="lg" className="w-full" onClick={() => begin("login")}>
        Logga in hos {source.name}
      </Button>
      <Button size="lg" variant="outline" className="w-full" onClick={() => begin("signup")}>
        Jag har inget konto – skapa ett hos {source.name}
      </Button>
      {source.id !== "homeq" && source.signupUrl ? (
        <p className="text-sm leading-relaxed text-soft">
          Kräver registreringen BankID? Starta det aldrig i fönstret här. Registrera dig på{" "}
          <a className="text-pine underline" href={source.signupUrl} target="_blank" rel="noreferrer">
            {source.name}s sida
          </a>{" "}
          på din egen enhet och logga sedan in här.
        </p>
      ) : null}
      <PrivacyNote />
    </div>
  );
}
