"use client";

import { useEffect, useMemo, useState } from "react";
import { IconChevron } from "@/components/icons";
import { cx } from "@/components/ui";
import { AREAS, DISCLAIMER, PRICES, ROOMS, priceLabel, siteLinks } from "@/lib/bostadsratter";

const SELECT =
  "mt-2 h-12 w-full rounded-2xl border border-line bg-card px-3 text-base outline-none transition focus:border-ink";

export function Bostadsratter() {
  const [area, setArea] = useState(AREAS[0].id);
  const [priceMin, setPriceMin] = useState("");
  const [priceMax, setPriceMax] = useState("");
  const [rooms, setRooms] = useState("");

  useEffect(() => {
    document.title = "Bostadsrätter · Blixtbo";
  }, []);

  const links = useMemo(() => {
    let min = priceMin ? Number(priceMin) : undefined;
    let max = priceMax ? Number(priceMax) : undefined;
    if (min && max && min > max) [min, max] = [max, min];
    return siteLinks({ area, priceMin: min, priceMax: max, roomsMin: rooms ? Number(rooms) : undefined });
  }, [area, priceMin, priceMax, rooms]);

  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-5 md:px-8 md:py-8" data-testid="bostadsratter">
      <h1 className="font-serif text-4xl tracking-[-0.03em]">Bostadsrätter</h1>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-soft">
        Välj område och pris, så öppnar vi sökningen hos Hemnet, Booli, Boneo och Bovision i en ny flik. Annonserna ligger kvar hos dem.
      </p>

      <form className="mt-8 space-y-5" onSubmit={(event) => event.preventDefault()}>
        <label className="block">
          <span className="text-sm font-medium">Område</span>
          <select className={SELECT} value={area} onChange={(event) => setArea(event.target.value)} data-testid="br-area">
            {AREAS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-4">
          <label className="block">
            <span className="text-sm font-medium">Pris från</span>
            <select className={SELECT} value={priceMin} onChange={(event) => setPriceMin(event.target.value)} data-testid="br-min">
              <option value="">Inget</option>
              {PRICES.map((value) => (
                <option key={value} value={value}>
                  {priceLabel(value)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-sm font-medium">Pris till</span>
            <select className={SELECT} value={priceMax} onChange={(event) => setPriceMax(event.target.value)} data-testid="br-max">
              <option value="">Inget</option>
              {PRICES.map((value) => (
                <option key={value} value={value}>
                  {priceLabel(value)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="text-sm font-medium">Antal rum, minst</span>
          <select className={SELECT} value={rooms} onChange={(event) => setRooms(event.target.value)} data-testid="br-rooms">
            <option value="">Alla</option>
            {ROOMS.map((value) => (
              <option key={value} value={value}>
                {value === 5 ? "5 eller fler" : `${value} rum`}
              </option>
            ))}
          </select>
        </label>
      </form>

      <section className="mt-8">
        <h2 className="text-sm font-medium">Sök hos</h2>
        <ul className="mt-3 space-y-3">
          {links.map((link) => (
            <li key={link.id}>
              <a
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                data-testid={`br-link-${link.id}`}
                className={cx(
                  "flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3.5 transition hover:border-ink",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-medium">{link.name}</span>
                  <span className="mt-0.5 block text-sm text-soft">
                    {link.note}
                    {link.scope ? ` · söker i ${link.scope}` : ""}
                    {link.pickArea ? " · välj område på sajten" : ""}
                  </span>
                </span>
                <span className="text-sm font-medium">Öppna</span>
                <IconChevron className="h-4 w-4 rotate-180 text-soft" />
              </a>
            </li>
          ))}
        </ul>
      </section>

      <p className="mt-8 text-sm leading-relaxed text-soft" data-testid="br-disclaimer">
        {DISCLAIMER}
      </p>
      <p className="mt-2 text-sm leading-relaxed text-soft">
        Blixtbo visar inga annonser eller bilder härifrån. Priser, villkor och köp hanteras av mäklaren och sajten du öppnar.
      </p>
    </div>
  );
}
