"use client";

import { useEffect, useRef, useState } from "react";
import { IconCheck } from "@/components/icons";
import { SourceMark } from "@/components/source-mark";
import { Button } from "@/components/ui";
import type { Source } from "@/lib/types";

/**
 * GB-57: BankID landlords (Bostadsförmedlingen). Our server never holds a BankID session, so there is no live
 * browser here. The person logs in on the landlord's own site; the Blixtbo app carries that login to Blixtbo.
 * A browser tab cannot hand its login to another site, so the page says so instead of pretending to check it.
 */
export function BankIdConnect({
  source,
  connected,
  refresh,
  advanced,
  onClose,
}: {
  source: Source;
  connected: boolean;
  refresh: () => Promise<void>;
  /** The old cookie-paste form. Shown only behind "Avancerat", and only on a computer. */
  advanced: React.ReactNode;
  onClose: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [desktop] = useState(() => typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 1024px)").matches);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The check on return: when the person comes back to this tab, and every few seconds meanwhile, read what Blixtbo knows.
  useEffect(() => {
    if (connected) return;
    const check = async () => {
      setChecking(true);
      await refresh().catch(() => undefined);
      if (alive.current) setChecking(false);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = window.setInterval(() => void check(), 4000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, [connected, refresh]);

  if (connected) {
    return (
      <div className="mt-5 space-y-4 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-pine-soft text-pine">
          <IconCheck className="h-6 w-6" />
        </div>
        <h2 className="font-serif text-[1.6rem] leading-tight tracking-[-0.03em]">Kopplat ✓</h2>
        <p className="text-sm leading-relaxed text-soft">Du är inloggad hos {source.name}. Blixtbo sparar bara inloggningen, krypterad. Inget BankID.</p>
        <Button size="lg" className="w-full" onClick={onClose}>
          Klart
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-5 space-y-4">
      <div className="flex items-center gap-3">
        <SourceMark id={source.id} name={source.name} />
        <div>
          <p className="text-xs text-soft">{source.kind}</p>
          <p className="text-lg font-semibold tracking-tight">{source.name}</p>
        </div>
      </div>
      <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">Logga in med BankID hos {source.name}</h2>
      <p className="text-sm leading-relaxed text-soft">
        Du loggar in hos {source.name}, inte hos Blixtbo. Blixtbo ser eller startar aldrig ditt BankID. Godkänn bara en förfrågan som du själv har startat.
      </p>
      <a
        href={source.loginUrl || "#"}
        target="_blank"
        rel="noreferrer"
        onClick={() => setOpened(true)}
        className="inline-flex h-12 w-full items-center justify-center rounded-full bg-ink px-5 text-center text-base font-medium text-paper"
      >
        Logga in med BankID hos {source.name}
      </a>
      {opened ? (
        <p className="text-sm leading-relaxed text-soft" role="status">
          {checking ? "Kollar om kopplingen är klar…" : "Kopplingen är inte klar än. Den blir klar när Blixtbo-appen har loggat in åt dig."}
        </p>
      ) : null}
      <div className="space-y-3 rounded-2xl bg-paper-deep px-4 py-4 text-sm leading-relaxed">
        <p className="font-medium">Så söker Blixtbo åt dig hos {source.name}</p>
        <p className="text-soft">
          Ett webbläsarfönster kan inte lämna över din inloggning till Blixtbo. Det kan bara Blixtbo-appen, som loggar in hos {source.name} på din egen enhet. Så fort det är gjort visas Kopplat ✓ här.
        </p>
        <a
          href={`blixtbo://koppling/${source.id}`}
          className="inline-flex h-11 w-full items-center justify-center rounded-full border border-line bg-card px-4 text-sm font-medium"
        >
          Koppla i Blixtbo-appen
        </a>
        <p className="text-xs text-soft">Appen är inte släppt än. Tills dess söker du direkt hos {source.name}.</p>
      </div>
      {desktop ? (
        <div>
          <button type="button" className="text-xs text-soft underline" onClick={() => setShowAdvanced(!showAdvanced)}>
            Avancerat
          </button>
          {showAdvanced ? <div className="mt-3 space-y-3">{advanced}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
