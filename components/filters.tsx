"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconChevron } from "@/components/icons";
import { Button, Segmented, Switch, cx } from "@/components/ui";
import { kr } from "@/lib/format";
import { landlordLabel } from "@/lib/landlord-logos";
import { fetchCount, fetchFacets, fetchGeo, type Facets, type Geo } from "@/lib/listing-api";
import { CONTRACT_LABEL, QUEUE_LABEL, RENT_CAP, activeFilterCount, clearedFilters, filterChips, floorLimit, matchesFilters, roomRange } from "@/lib/listing-filters";
import { getNearMe } from "@/lib/near-me";
import { CITIES } from "@/lib/profile";
import { useStore } from "@/lib/store";
import type { Amenity, ContractType, Filters as FilterState, QueueType, SpecialKind } from "@/lib/types";

const ROOM_STEPS = [1, 2, 3, 4, 5];
const DISTANCES = [0, 2, 5, 10, 20, 50];

function Pill({ on, children, onClick, dim }: { on: boolean; children: ReactNode; onClick: () => void; dim?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx("rounded-full px-3 py-2 text-sm transition", on ? "bg-ink text-paper" : "bg-card text-ink ring-1 ring-line hover:bg-paper-deep", dim && !on && "opacity-50")}
    >
      {children}
    </button>
  );
}

function Section({ title, hint, children, wide }: { title: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={cx("rounded-3xl border border-line bg-card/60 p-4 md:p-5", wide && "md:col-span-2")}>
      <h2 className="text-sm font-medium">{title}</h2>
      {hint ? <p className="mt-1 text-sm text-soft">{hint}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function toggle<T>(list: T[] | undefined, value: T): T[] {
  const current = list ?? [];
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

const plural = (n: number) => `${new Intl.NumberFormat("sv-SE").format(n)} ${n === 1 ? "bostad" : "bostäder"}`;

export function Filters() {
  const store = useStore();
  const router = useRouter();
  const [draft, setDraft] = useState<FilterState>(store.filters);
  const dirty = useRef(false);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [serverCount, setServerCount] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");

  useEffect(() => {
    document.title = "Filter · Blixtbo";
    fetchFacets().then(setFacets).catch(() => setFacets(null));
    fetchGeo().then(setGeo).catch(() => setGeo(null));
  }, []);

  // Pick up filters that arrive after sign-in, as long as nothing has been changed here yet.
  const storeKey = JSON.stringify(store.filters);
  useEffect(() => {
    if (!dirty.current) setDraft(store.filters);
  }, [storeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function change(patch: Partial<FilterState>) {
    dirty.current = true;
    setDraft((current) => ({ ...current, ...patch }));
  }

  // Live count from the server (the whole country), with this device's list as fallback.
  const draftKey = JSON.stringify({ ...draft, sort: undefined });
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchCount(draft, getNearMe(), controller.signal)
        .then(setServerCount)
        .catch(() => {
          if (!controller.signal.aborted) setServerCount(null);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [draftKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const localCount = useMemo(() => store.listings.filter((listing) => listing.active && !draft.hiddenSources?.includes(listing.sourceId) && matchesFilters(listing, draft)).length, [draft, store.listings]);
  const count = serverCount ?? localCount;

  const names = useMemo(() => {
    const lan: Record<string, string> = {};
    const kommun: Record<string, string> = {};
    for (const item of geo?.lan ?? []) lan[item.code] = item.name;
    for (const item of geo?.kommuner ?? []) kommun[item.code] = item.name;
    const sources: Record<string, string> = {};
    for (const item of store.sources) sources[item.id] = item.name;
    return { lan, kommun, sources };
  }, [geo, store.sources]);

  const counts = useMemo(() => {
    const lan = new Map((facets?.lan ?? []).map((row) => [row.code, row.count]));
    const kommun = new Map((facets?.kommuner ?? []).map((row) => [row.code, row.count]));
    const area = new Map((facets?.areas ?? []).map((row) => [row.name, row.count]));
    return { lan, kommun, area };
  }, [facets]);

  const suggestions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle.length < 1) return [];
    const rows: { id: string; kind: "kommun" | "lan" | "area"; value: string; label: string; sub: string; count: number }[] = [];
    for (const item of geo?.kommuner ?? []) {
      if (item.name.toLowerCase().includes(needle)) rows.push({ id: `k-${item.code}`, kind: "kommun", value: item.code, label: item.name, sub: `Kommun · ${names.lan[item.lanCode] ?? ""}`, count: counts.kommun.get(item.code) ?? 0 });
    }
    for (const item of geo?.lan ?? []) {
      if (item.name.toLowerCase().includes(needle)) rows.push({ id: `l-${item.code}`, kind: "lan", value: item.code, label: item.name, sub: "Län", count: counts.lan.get(item.code) ?? 0 });
    }
    for (const item of facets?.areas ?? []) {
      if (item.name.toLowerCase().includes(needle)) rows.push({ id: `a-${item.name}`, kind: "area", value: item.name, label: item.name, sub: "Område", count: item.count });
    }
    return rows.sort((a, b) => (a.label.toLowerCase().startsWith(needle) === b.label.toLowerCase().startsWith(needle) ? b.count - a.count || a.label.localeCompare(b.label, "sv") : a.label.toLowerCase().startsWith(needle) ? -1 : 1)).slice(0, 8);
  }, [query, geo, facets, counts, names.lan]);

  function pick(row: (typeof suggestions)[number]) {
    if (row.kind === "kommun") change({ kommun: [...new Set([...(draft.kommun ?? []), row.value])] });
    if (row.kind === "lan") change({ lan: [...new Set([...(draft.lan ?? []), row.value])] });
    if (row.kind === "area") change({ areas: [...new Set([...draft.areas, row.value])] });
    setQuery("");
  }

  const chips = filterChips(draft, names);
  const rooms = roomRange(draft);
  const ranges = facets?.ranges;
  const hiddenIds = draft.hiddenSources ?? [];

  function apply() {
    store.applyFilters({ ...draft, sort: store.filters.sort });
    router.push("/hem");
  }

  const sourcesList = (facets?.sources ?? []).map((row) => ({ ...row, name: store.sources.find((item) => item.id === row.id)?.name || row.name || landlordLabel(row.id) }));
  const knownIds = new Set(sourcesList.map((row) => row.id));
  const extraHidden = hiddenIds.filter((id) => !knownIds.has(id)).map((id) => ({ id, name: names.sources[id] || landlordLabel(id), count: 0 }));

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-6rem)] w-full max-w-4xl flex-col px-5 py-5 md:px-8 md:py-8">
      <Link href="/hem" className="inline-flex items-center gap-1 text-sm text-soft">
        <IconChevron className="h-4 w-4" />
        Flödet
      </Link>
      <div className="mt-4 flex items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-4xl tracking-[-0.03em]">Filter</h1>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-soft">Hela Sverige. Bara bostäder som klarar det här visas, och bevakningen använder samma urval.</p>
        </div>
        <button
          type="button"
          className="rounded-full border border-line bg-card px-4 py-2 text-sm font-medium disabled:opacity-40"
          disabled={activeFilterCount(draft) === 0}
          onClick={() => {
            dirty.current = true;
            setDraft(clearedFilters(draft));
          }}
        >
          Rensa
        </button>
      </div>

      {chips.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Valda filter">
          {chips.map((chip) => (
            <button key={chip.id} type="button" onClick={() => change(chip.clear(draft))} className="rounded-full bg-ink px-3 py-1 text-xs text-paper">
              {chip.label} · ta bort
            </button>
          ))}
        </div>
      ) : null}

      {(store.savedFilters ?? []).length > 0 ? (
        <div className="mt-5">
          <h2 className="text-sm font-medium">Sparade filter</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {(store.savedFilters ?? []).map((saved) => (
              <span key={saved.id} className="inline-flex items-center overflow-hidden rounded-full bg-card ring-1 ring-line">
                <button
                  type="button"
                  className="px-3 py-2 text-sm"
                  onClick={() => {
                    dirty.current = true;
                    setDraft({ ...saved.filters, hiddenSources: saved.filters.hiddenSources ?? draft.hiddenSources });
                  }}
                >
                  {saved.name}
                </button>
                <button type="button" aria-label={`Ta bort sparat filter ${saved.name}`} className="px-2.5 py-2 text-soft hover:text-ink" onClick={() => store.deleteFilterSet(saved.id)}>
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <Section title="Plats" hint="Välj flera län, kommuner eller områden. Tomt betyder hela Sverige." wide>
          <div className="relative">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && query.trim().length >= 2 && suggestions.length === 0) change({ text: query.trim() });
                if (event.key === "Enter" && suggestions[0]) pick(suggestions[0]);
              }}
              placeholder="Sök kommun, län, område eller adress"
              aria-label="Sök plats"
              className="h-12 w-full rounded-2xl border border-line bg-card px-4 text-base"
            />
            {suggestions.length > 0 || query.trim().length >= 2 ? (
              <ul className="mt-2 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
                {suggestions.map((row) => (
                  <li key={row.id}>
                    <button type="button" onClick={() => pick(row)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-paper-deep">
                      <span>
                        <span className="font-medium">{row.label}</span>
                        <span className="ml-2 text-xs text-soft">{row.sub}</span>
                      </span>
                      <span className={cx("num text-xs", row.count ? "text-pine" : "text-faint")}>{row.count ? plural(row.count) : "inga just nu"}</span>
                    </button>
                  </li>
                ))}
                {query.trim().length >= 2 ? (
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        change({ text: query.trim() });
                        setQuery("");
                      }}
                      className="w-full px-4 py-3 text-left text-sm text-soft hover:bg-paper-deep"
                    >
                      Sök på texten ”{query.trim()}” i adress och område
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
          <p className="mt-4 text-xs font-medium uppercase tracking-wide text-faint">Län</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(geo?.lan ?? facets?.lan.map((row) => ({ code: row.code, name: row.name })) ?? []).map((item) => {
              const n = counts.lan.get(item.code) ?? 0;
              return (
                <Pill key={item.code} on={(draft.lan ?? []).includes(item.code)} dim={n === 0} onClick={() => change({ lan: toggle(draft.lan, item.code) })}>
                  {item.name.replace(/s? län$/, "")} <span className="num ml-1 text-xs opacity-70">{n}</span>
                </Pill>
              );
            })}
          </div>
          {(facets?.kommuner ?? []).length > 0 ? (
            <>
              <p className="mt-4 text-xs font-medium uppercase tracking-wide text-faint">Kommuner med bostäder just nu</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(facets?.kommuner ?? []).slice(0, 24).map((item) => (
                  <Pill key={item.code} on={(draft.kommun ?? []).includes(item.code)} onClick={() => change({ kommun: toggle(draft.kommun, item.code) })}>
                    {item.name} <span className="num ml-1 text-xs opacity-70">{item.count}</span>
                  </Pill>
                ))}
              </div>
            </>
          ) : null}
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium">Stadsdelar i storstäderna</summary>
            <div className="mt-3 space-y-4">
              {CITIES.map((city) => (
                <div key={city.city}>
                  <p className="mb-2 text-sm text-soft">{city.city}</p>
                  <div className="flex flex-wrap gap-2">
                    {city.areas.map((area) => (
                      <Pill key={area} on={draft.areas.includes(area)} onClick={() => change({ areas: toggle(draft.areas, area) })}>
                        {area}
                      </Pill>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
        </Section>

        <Section title="Högsta hyra">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-soft">Per månad</span>
            <p className="num text-sm font-medium">{draft.maxRent >= RENT_CAP ? "Ingen gräns" : kr(draft.maxRent)}</p>
          </div>
          <input type="range" min={3000} max={RENT_CAP} step={250} value={Math.max(3000, draft.maxRent)} onChange={(event) => change({ maxRent: Number(event.target.value) })} className="mt-3 w-full accent-ink" aria-label="Högsta hyra" />
          <div className="mt-1 flex justify-between text-xs text-faint">
            <span>3 000 kr</span>
            <span>Ingen gräns</span>
          </div>
        </Section>

        <Section title="Antal rum">
          <p className="text-xs text-faint">Minst</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <Pill on={!rooms.min} onClick={() => change({ rooms: "any", roomsMin: 0 })}>Alla</Pill>
            {ROOM_STEPS.map((n) => (
              <Pill key={n} on={rooms.min === n} onClick={() => change({ rooms: "any", roomsMin: n, roomsMax: rooms.max && rooms.max < n ? n : rooms.max })}>
                {n === 5 ? "5+" : n}
              </Pill>
            ))}
          </div>
          <p className="mt-3 text-xs text-faint">Högst</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <Pill on={!rooms.max} onClick={() => change({ rooms: "any", roomsMax: 0 })}>Alla</Pill>
            {ROOM_STEPS.slice(0, 4).map((n) => (
              <Pill key={n} on={rooms.max === n} onClick={() => change({ rooms: "any", roomsMax: n, roomsMin: rooms.min > n ? n : rooms.min })}>
                {n}
              </Pill>
            ))}
          </div>
        </Section>

        <Section title="Boyta" hint={ranges?.sqm ? `Bostäderna just nu är ${ranges.sqm.min}–${ranges.sqm.max} m².` : undefined}>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ["Minst m²", "minSqm", draft.minSqm],
                ["Högst m²", "sqmMax", draft.sqmMax ?? 0],
              ] as const
            ).map(([label, key, value]) => (
              <label key={key} className="block text-xs text-faint">
                {label}
                <input
                  inputMode="numeric"
                  value={value ? String(value) : ""}
                  placeholder="Alla"
                  onChange={(event) => change({ [key]: Math.max(0, Math.min(1000, Number(event.target.value.replace(/\D/g, "")) || 0)) } as Partial<FilterState>)}
                  className="mt-1 h-11 w-full rounded-2xl border border-line bg-card px-3 text-base text-ink"
                />
              </label>
            ))}
          </div>
        </Section>

        {ranges?.floor ? (
          <Section title="Våning">
            <div className="flex items-center justify-between">
              <p className="text-sm text-soft">{draft.minFloor === 0 ? "Ingen gräns uppåt" : `Våning ${draft.minFloor} eller högre`}</p>
              <div className="flex items-center gap-3">
                <button type="button" className="grid h-9 w-9 place-items-center rounded-full bg-paper-deep" onClick={() => change({ minFloor: Math.max(0, draft.minFloor - 1) })} aria-label="Lägre våning">
                  −
                </button>
                <span className="num w-4 text-center">{draft.minFloor}</span>
                <button type="button" className="grid h-9 w-9 place-items-center rounded-full bg-ink text-paper" onClick={() => change({ minFloor: Math.min(12, draft.minFloor + 1) })} aria-label="Högre våning">
                  +
                </button>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-between gap-3">
              <span className="text-sm">Inte bottenvåning</span>
              <Switch on={Boolean(draft.excludeGround)} label="Inte bottenvåning" onClick={() => change({ excludeGround: !draft.excludeGround })} />
            </div>
            {ranges.floor.unknown > 0 && floorLimit(draft) > 0 ? (
              <div className="mt-4 flex items-center justify-between gap-3">
                <span className="text-sm">
                  Visa även utan känd våning
                  <span className="block text-xs text-soft">{ranges.floor.unknown} bostäder anger ingen våning</span>
                </span>
                <Switch on={Boolean(draft.floorUnknown)} label="Visa även utan känd våning" onClick={() => change({ floorUnknown: !draft.floorUnknown })} />
              </div>
            ) : null}
          </Section>
        ) : null}

        {facets?.hasDistance ? (
          <Section title="Avstånd till centrum" hint="Mätt till mitten av bostadens egen kommun.">
            <div className="flex flex-wrap gap-2">
              {DISTANCES.map((km) => (
                <Pill key={km} on={(draft.maxDistanceKm ?? 0) === km} onClick={() => change({ maxDistanceKm: km })}>
                  {km === 0 ? "Alla" : `Inom ${km} km`}
                </Pill>
              ))}
            </div>
          </Section>
        ) : null}

        {ranges?.moveIn ? (
          <Section title="Inflyttning" hint="Döljer bostäder som blir lediga efter datumet.">
            <input type="date" value={draft.moveIn} onChange={(event) => change({ moveIn: event.target.value })} className="h-12 w-full rounded-2xl border border-line bg-card px-4" aria-label="Inflytt senast" />
          </Section>
        ) : null}

        {(facets?.contract ?? []).length > 0 ? (
          <Section title="Avtal">
            <div className="flex flex-wrap gap-2">
              {facets!.contract.map((row) => (
                <Pill key={row.id} on={(draft.contract ?? []).includes(row.id as ContractType)} onClick={() => change({ contract: toggle(draft.contract, row.id as ContractType) })}>
                  {CONTRACT_LABEL[row.id as ContractType] ?? row.label} <span className="num ml-1 text-xs opacity-70">{row.count}</span>
                </Pill>
              ))}
            </div>
          </Section>
        ) : null}

        {(facets?.queueTypes ?? []).length > 0 ? (
          <Section title="Kötyp" hint="Hur hyresvärden väljer vem som får bostaden.">
            <div className="flex flex-wrap gap-2">
              {facets!.queueTypes.map((row) => (
                <Pill key={row.id} on={(draft.queue ?? []).includes(row.id as QueueType)} onClick={() => change({ queue: toggle(draft.queue, row.id as QueueType) })}>
                  {QUEUE_LABEL[row.id as QueueType] ?? row.label} <span className="num ml-1 text-xs opacity-70">{row.count}</span>
                </Pill>
              ))}
            </div>
          </Section>
        ) : null}

        {(facets?.special ?? []).length > 0 ? (
          <Section title="Särskilda boenden" hint="Visa, dölj eller bara visa varje sort." wide>
            <div className="grid gap-3 md:grid-cols-2">
              {facets!.special.map((row) => {
                const mode = draft.special?.[row.id as SpecialKind] ?? "";
                return (
                  <div key={row.id} className="rounded-2xl bg-card p-3 ring-1 ring-line">
                    <p className="mb-2 text-sm font-medium">
                      {row.label} <span className="num text-xs text-soft">{row.count}</span>
                    </p>
                    <Segmented
                      value={mode || "all"}
                      options={[
                        { id: "all", label: "Visa" },
                        { id: "hide", label: "Dölj" },
                        { id: "only", label: "Bara" },
                      ]}
                      onChange={(id) => change({ special: { ...draft.special, [row.id]: id === "all" ? undefined : (id as "hide" | "only") } })}
                    />
                  </div>
                );
              })}
            </div>
          </Section>
        ) : null}

        {(facets?.amenities ?? []).length > 0 ? (
          <Section title="Bekvämligheter" hint="Bara det som hyresvärdarna anger. Alla du väljer måste finnas.">
            <div className="flex flex-wrap gap-2">
              {facets!.amenities.map((row) => (
                <Pill key={row.id} on={(draft.amenities ?? []).includes(row.id as Amenity)} onClick={() => change({ amenities: toggle(draft.amenities, row.id as Amenity) })}>
                  {row.label} <span className="num ml-1 text-xs opacity-70">{row.count}</span>
                </Pill>
              ))}
            </div>
          </Section>
        ) : null}

        {sourcesList.length + extraHidden.length > 0 ? (
          <Section title="Hyresvärd och källa" hint="Slå av en källa så visas inga bostäder från den.">
            <ul className="space-y-2">
              {[...sourcesList, ...extraHidden].map((row) => {
                const shown = !hiddenIds.includes(row.id);
                return (
                  <li key={row.id} className="flex items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3 ring-1 ring-line">
                    <span className="min-w-0 truncate text-sm font-medium">
                      {row.name} <span className="num text-xs font-normal text-soft">{row.count}</span>
                    </span>
                    <Switch on={shown} label={`Visa ${row.name}`} onClick={() => change({ hiddenSources: shown ? [...hiddenIds, row.id] : hiddenIds.filter((id) => id !== row.id) })} />
                  </li>
                );
              })}
            </ul>
          </Section>
        ) : null}
      </div>

      {facets && (facets.noData.amenities.length > 0 || facets.noData.queueTypes.length > 0) ? (
        <p className="mt-5 text-xs leading-relaxed text-faint">
          Fler filter, som {facets.noData.amenities.slice(0, 3).join(", ").toLowerCase()} och {facets.noData.queueTypes.slice(0, 2).join(" och ").toLowerCase()}, visas när hyresvärdarna anger uppgiften i sina annonser.
        </p>
      ) : null}

      <p className="mt-4 text-xs text-faint">Kommunnamn och koder: SCB. Kommuncentrum: GeoNames (CC BY 4.0).</p>

      <div className="sticky bottom-[calc(5.6rem+env(safe-area-inset-bottom))] z-20 -mx-5 mt-8 border-t border-line bg-paper/95 px-5 pt-3 pb-4 backdrop-blur md:bottom-0 md:-mx-8 md:px-8">
        {naming ? (
          <form
            className="mb-3 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              store.saveFilterSet(name, { ...draft, sort: store.filters.sort });
              setNaming(false);
              setName("");
            }}
          >
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={40} placeholder="Namn, till exempel Göteborg etta" aria-label="Namn på filtret" className="h-11 min-w-0 flex-1 rounded-full border border-line bg-card px-4 text-base" />
            <Button type="submit" size="md" disabled={!name.trim()}>
              Spara
            </Button>
          </form>
        ) : null}
        <div className="flex items-center gap-3">
          <Button variant="outline" size="lg" className="shrink-0" onClick={() => setNaming((on) => !on)}>
            Spara filter
          </Button>
          <Button size="lg" className="min-w-0 flex-1" onClick={apply}>
            Visa {plural(count)}
          </Button>
        </div>
      </div>
    </div>
  );
}
