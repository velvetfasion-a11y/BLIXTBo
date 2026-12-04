"use client";

import { LandlordMark } from "@/components/landlord-logo";
import { feedRoster, type LandlordBrand } from "@/lib/landlord-logos";

const STYLE = `
@keyframes landlord-rise {
  from { opacity: 0; transform: translate3d(0, 10px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
.landlord-row {
  animation: landlord-rise 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
}
@media (prefers-reduced-motion: reduce) {
  .landlord-row {
    animation: none !important;
    transform: none !important;
  }
}
`;

function Pill({ item }: { item: LandlordBrand }) {
  return (
    <span className="mx-2 inline-flex h-14 w-[8.75rem] shrink-0 items-center justify-center rounded-2xl bg-white px-3.5 shadow-[0_10px_28px_rgba(28,25,22,0.06)] ring-1 ring-[#1c1916]/[0.05] sm:mx-2.5 sm:h-16 sm:w-40 sm:px-4">
      <LandlordMark id={item.id} name={item.name} labelled className="max-h-7 sm:max-h-8" />
    </span>
  );
}

/** GB-62: only the sources whose listings really are in the feed (lib/landlord-logos FEED_SOURCE_IDS). */
export function LandlordLogoCloud() {
  const items = feedRoster();
  return (
    <section aria-label="Annonser från" className="select-none">
      <style>{STYLE}</style>
      <p className="mb-2 text-xs font-medium tracking-wide text-soft uppercase">Annonser från</p>
      <ul className="landlord-row -mx-2 flex flex-wrap justify-start gap-y-3">
        {items.map((item) => (
          <li key={item.id}>
            <Pill item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}
