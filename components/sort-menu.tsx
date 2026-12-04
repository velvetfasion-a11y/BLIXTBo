"use client";

import { useState } from "react";
import { Sheet, cx } from "@/components/ui";
import { SORT_OPTIONS, sortOf } from "@/lib/listing-filters";
import { askNearMe, getNearMe } from "@/lib/near-me";
import { useStore } from "@/lib/store";
import type { SortId } from "@/lib/types";

const PROBLEM: Record<string, string> = {
  denied: "Du har inte gett Blixtbo tillgång till din plats. Slå på platstjänster för webbläsaren och försök igen.",
  unavailable: "Din plats gick inte att läsa av just nu. Försök igen om en stund.",
  unsupported: "Din enhet kan inte dela plats med webbläsaren.",
};

export function SortMenu() {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const current = sortOf(store.filters, Boolean(getNearMe()));
  const label = SORT_OPTIONS.find((option) => option.id === current)?.label ?? "Relevans";

  async function choose(id: SortId) {
    setProblem("");
    if (id === "narmast_mig" && !getNearMe()) {
      setBusy(true);
      try {
        await askNearMe();
      } catch (error) {
        setProblem(PROBLEM[String(error)] ?? PROBLEM.unavailable);
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    store.setFilters({ sort: id });
    setOpen(false);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-4 py-2 text-sm font-medium"
        title={`Sorterat på: ${label}`}
      >
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M6 3v14m0 0-3-3m3 3 3-3M14 17V3m0 0-3 3m3-3 3 3" />
        </svg>
        Sortera
      </button>
      <Sheet open={open} title="Sortera" onClose={() => setOpen(false)}>
        <h2 className="font-serif text-3xl tracking-[-0.03em]">Sortera</h2>
        <p className="mt-1 text-sm text-soft">Gäller hela flödet. Ditt val sparas.</p>
        <ul className="mt-4 space-y-1.5" role="radiogroup" aria-label="Sortera efter">
          {SORT_OPTIONS.map((option) => {
            const on = option.id === current;
            return (
              <li key={option.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={busy}
                  onClick={() => void choose(option.id)}
                  className={cx(
                    "flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left transition",
                    on ? "bg-ink text-paper" : "bg-card ring-1 ring-line hover:bg-paper-deep",
                  )}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{option.id === "narmast_mig" && busy ? "Hämtar din plats …" : option.label}</span>
                    <span className={cx("block text-xs", on ? "text-paper/70" : "text-soft")}>{option.hint}</span>
                  </span>
                  {on ? (
                    <svg viewBox="0 0 20 20" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m4 10.5 4 4 8-9" />
                    </svg>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
        {problem ? (
          <p role="alert" className="mt-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger">
            {problem}
          </p>
        ) : null}
        <p className="mt-4 text-xs text-faint">Avstånd till centrum mäts till mitten av bostadens egen kommun. Saknas position visas ingen sträcka och bostaden hamnar sist.</p>
      </Sheet>
    </>
  );
}
