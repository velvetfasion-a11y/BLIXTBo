// GB-56: sort and filter rules shared by the filter sheet, the feed and the tests.
// The server (server/blixtbo/listing_index.py) does the real filtering and sorting for the whole country;
// the same rules live here for demo data and as a safety net, so both sides must stay in step.
import type { Amenity, ContractType, Filters, Listing, QueueType, SortId, SpecialKind } from "@/lib/types";

export const RENT_CAP = 20000;

export const SORT_OPTIONS: { id: SortId; label: string; hint: string }[] = [
  { id: "relevans", label: "Relevans", hint: "Nytt, nära centrum och komplett annons först" },
  { id: "nyast", label: "Nyast", hint: "Senast publicerade först" },
  { id: "hyra_asc", label: "Lägst hyra", hint: "Billigast först" },
  { id: "hyra_desc", label: "Högst hyra", hint: "Dyrast först" },
  { id: "hyra_kvm", label: "Lägst hyra per m²", hint: "Mest yta för pengarna" },
  { id: "yta_desc", label: "Störst yta", hint: "Flest kvadratmeter först" },
  { id: "centrum", label: "Närmast centrum", hint: "Avstånd till centrum i bostadens kommun" },
  { id: "narmast_mig", label: "Närmast mig", hint: "Kräver att du delar din plats" },
  { id: "deadline", label: "Sista ansökningsdag", hint: "Går ut snart först" },
  { id: "inflyttning", label: "Tidigast inflyttning", hint: "Först lediga först" },
];

export const SPECIAL_LABEL: Record<SpecialKind, string> = {
  student: "Studentbostad",
  youth: "Ungdomsbostad",
  senior: "Seniorbostad",
  short: "Korttidskontrakt",
};
export const AMENITY_LABEL: Record<Amenity, string> = {
  balcony: "Balkong",
  elevator: "Hiss",
  newbuild: "Nyproduktion",
  accessible: "Rullstolsanpassad",
  dishwasher: "Diskmaskin",
  washer: "Tvättmaskin",
  pets: "Husdjur tillåtet",
  furnished: "Möblerat",
  parking: "Parkering",
};
export const QUEUE_LABEL: Record<QueueType, string> = {
  kopoang: "Köpoäng",
  kotid: "Kötid (bostadskö)",
  forst_till_kvarn: "Först till kvarn",
  lotteri: "Lotteri",
  snabben: "Bostadssnabben",
};
export const CONTRACT_LABEL: Record<ContractType, string> = { tillsvidare: "Tillsvidare", korttid: "Korttid" };

/** Same swipe feed as before: the default sort stays "relevans". */
export function sortOf(filters: Filters, hasLocation = false): SortId {
  const sort = filters.sort ?? "relevans";
  if (sort === "narmast_mig" && !hasLocation) return "relevans";
  return sort;
}

/** Rooms range, also from filters saved with the old single "rooms" choice. */
export function roomRange(filters: Filters): { min: number; max: number } {
  if (filters.roomsMin || filters.roomsMax) return { min: filters.roomsMin ?? 0, max: filters.roomsMax ?? 0 };
  if (filters.rooms === "any") return { min: 0, max: 0 };
  if (filters.rooms === "5+") return { min: 5, max: 0 };
  const n = Number(filters.rooms);
  return { min: n, max: n };
}

export function floorLimit(filters: Filters): number {
  return Math.max(filters.minFloor || 0, filters.excludeGround ? 1 : 0);
}

/** One entry per active filter (sort not included). Drives the count on the Filter button and the chips. */
export function activeFilterCount(filters: Filters): number {
  let n = 0;
  if (filters.areas.length || filters.lan?.length || filters.kommun?.length) n++;
  if (filters.text?.trim()) n++;
  if (filters.maxRent > 0 && filters.maxRent < RENT_CAP) n++;
  const rooms = roomRange(filters);
  if (rooms.min || rooms.max) n++;
  if (filters.minSqm > 0 || (filters.sqmMax ?? 0) > 0) n++;
  if (floorLimit(filters) > 0) n++;
  if (filters.moveIn) n++;
  if (filters.contract?.length) n++;
  if (filters.queue?.length) n++;
  if (Object.values(filters.special ?? {}).some(Boolean)) n++;
  if (filters.amenities?.length) n++;
  if ((filters.maxDistanceKm ?? 0) > 0) n++;
  if (filters.hiddenSources?.length) n++;
  return n;
}

/** Filters back to "nothing chosen". Hidden landlords have their own list, so "Rensa" keeps them, and the sort stays. */
export function clearedFilters(filters: Filters): Filters {
  return { areas: [], maxRent: RENT_CAP, rooms: "any", minSqm: 0, minFloor: 0, moveIn: "", hiddenSources: filters.hiddenSources ?? [], sort: filters.sort };
}

const norm = (value: string | undefined | null) => (value ?? "").trim().toLowerCase();

export function matchesFilters(listing: Listing, filters: Filters): boolean {
  const places = (filters.lan?.length ?? 0) + (filters.kommun?.length ?? 0) + filters.areas.length;
  if (places > 0) {
    const names = new Set([norm(listing.area), norm(listing.city), norm(listing.kommun)]);
    const inPlace =
      (listing.lanCode !== undefined && (filters.lan ?? []).includes(listing.lanCode)) ||
      (listing.kommunCode !== undefined && (filters.kommun ?? []).includes(listing.kommunCode)) ||
      filters.areas.some((area) => names.has(norm(area)));
    if (!inPlace) return false;
  }
  const text = norm(filters.text);
  if (text) {
    const blob = [listing.address, listing.area, listing.city, listing.kommun, listing.lan, listing.sourceName].map(norm).join(" ");
    if (!text.split(/\s+/).every((token) => blob.includes(token))) return false;
  }
  if (filters.maxRent > 0 && filters.maxRent < RENT_CAP && listing.rent > filters.maxRent) return false;
  const rooms = roomRange(filters);
  if (rooms.min && listing.rooms < rooms.min) return false;
  if (rooms.max && listing.rooms > rooms.max) return false;
  if (filters.minSqm > 0 && listing.sqm < filters.minSqm) return false;
  if ((filters.sqmMax ?? 0) > 0 && listing.sqm > (filters.sqmMax ?? 0)) return false;
  const floor = floorLimit(filters);
  if (floor > 0) {
    // floorKnown is false when the source does not state the floor (then floor 0 means nothing).
    if (listing.floorKnown === false) {
      if (!filters.floorUnknown) return false;
    } else if (listing.floor < floor) return false;
  }
  if (filters.moveIn && listing.moveIn && listing.moveIn.slice(0, 10) > filters.moveIn) return false;
  if (filters.contract?.length && !(listing.contract && filters.contract.includes(listing.contract))) return false;
  if (filters.queue?.length && !(listing.queueType && filters.queue.includes(listing.queueType))) return false;
  const kinds = listing.special ?? [];
  const only: SpecialKind[] = [];
  for (const [kind, mode] of Object.entries(filters.special ?? {}) as [SpecialKind, "hide" | "only" | undefined][]) {
    if (mode === "hide" && kinds.includes(kind)) return false;
    if (mode === "only") only.push(kind);
  }
  if (only.length && !only.some((kind) => kinds.includes(kind))) return false;
  if (filters.amenities?.length && !filters.amenities.every((item) => (listing.amenities ?? []).includes(item))) return false;
  if ((filters.maxDistanceKm ?? 0) > 0 && !(typeof listing.distanceKm === "number" && listing.distanceKm <= (filters.maxDistanceKm ?? 0))) return false;
  return true;
}

/** Query string for GET /listings and /listings/count. Only what is set is sent. */
export function filtersToQuery(filters: Filters, options: { near?: { lat: number; lon: number } | null; limit?: number; offset?: number; homeLan?: string } = {}): string {
  const params = new URLSearchParams();
  const list = (name: string, values: string[] | undefined) => {
    for (const value of values ?? []) if (value) params.append(name, value);
  };
  list("lan", filters.lan);
  list("kommun", filters.kommun);
  list("areas", filters.areas);
  if (filters.text?.trim()) params.set("q", filters.text.trim());
  if (filters.maxRent > 0 && filters.maxRent < RENT_CAP) params.set("max_rent", String(filters.maxRent));
  const rooms = roomRange(filters);
  if (rooms.min) params.set("rooms_min", String(rooms.min));
  if (rooms.max) params.set("rooms_max", String(rooms.max));
  if (filters.minSqm > 0) params.set("sqm_min", String(filters.minSqm));
  if ((filters.sqmMax ?? 0) > 0) params.set("sqm_max", String(filters.sqmMax));
  if (filters.minFloor > 0) params.set("min_floor", String(filters.minFloor));
  if (filters.excludeGround) params.set("exclude_ground", "1");
  if (filters.floorUnknown) params.set("floor_unknown", "1");
  if (filters.moveIn) params.set("move_in_by", filters.moveIn);
  list("contract", filters.contract);
  list("queue", filters.queue);
  list("hidden_sources", filters.hiddenSources);
  list("amenities", filters.amenities);
  for (const [kind, mode] of Object.entries(filters.special ?? {})) {
    if (mode === "hide") params.append("special_hide", kind);
    if (mode === "only") params.append("special_only", kind);
  }
  if ((filters.maxDistanceKm ?? 0) > 0) params.set("max_distance_km", String(filters.maxDistanceKm));
  const sort = sortOf(filters, Boolean(options.near));
  params.set("sort", sort);
  if (options.near && sort === "narmast_mig") {
    params.set("near_lat", options.near.lat.toFixed(4));
    params.set("near_lon", options.near.lon.toFixed(4));
  }
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset) params.set("offset", String(options.offset));
  if (options.homeLan) params.set("home_lan", options.homeLan);
  return params.toString();
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function distanceFromMe(listing: Listing, near: { lat: number; lon: number } | null) {
  if (!near || typeof listing.lat !== "number" || typeof listing.lon !== "number") return null;
  return Math.round(haversineKm(near.lat, near.lon, listing.lat, listing.lon) * 10) / 10;
}

/** Client side sort for demo data. Unknown values always go last. */
export function sortListings(listings: Listing[], sort: SortId, near: { lat: number; lon: number } | null = null, now = Date.now()): Listing[] {
  const unknownLast = (value: number | null | undefined, direction: 1 | -1) => (value === null || value === undefined || Number.isNaN(value) ? Number.POSITIVE_INFINITY : value * direction);
  const time = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).getTime() : NaN);
  const key = (item: Listing): number => {
    switch (sort) {
      case "nyast":
        return unknownLast(time(item.publishedAt), -1);
      case "hyra_asc":
        return unknownLast(item.rent || null, 1);
      case "hyra_desc":
        return unknownLast(item.rent || null, -1);
      case "hyra_kvm":
        return unknownLast(item.rent && item.sqm ? item.rent / item.sqm : null, 1);
      case "yta_desc":
        return unknownLast(item.sqm || null, -1);
      case "centrum":
        return unknownLast(item.distanceKm, 1);
      case "narmast_mig":
        return unknownLast(distanceFromMe(item, near), 1);
      case "deadline": {
        const at = time(item.deadlineAt);
        return Number.isNaN(at) || at < now - 86400000 ? Number.POSITIVE_INFINITY : at;
      }
      case "inflyttning":
        return unknownLast(time(item.moveIn), 1);
      default: {
        const published = time(item.publishedAt);
        const freshness = Number.isNaN(published) ? 0.35 : Math.max(0, 1 - Math.max(0, now - published) / (7 * 86400000));
        const closeness = typeof item.distanceKm === "number" ? 1 / (1 + item.distanceKm / 10) : 0.3;
        const complete = [item.rent, item.sqm, item.floorKnown, item.photos?.length].filter(Boolean).length / 4;
        return -(0.5 * freshness + 0.3 * closeness + 0.2 * complete);
      }
    }
  };
  return listings
    .map((item, index) => ({ item, index, k: key(item) }))
    .sort((a, b) => (a.k === b.k ? a.index - b.index : a.k < b.k ? -1 : 1))
    .map((row) => row.item);
}

/** "3,2 km till T-Centralen" (Stockholm) or "3,2 km till centrum", or null when the position is unknown (never a guess). */
export function centreLine(listing: Pick<Listing, "distanceKm"> & { centreName?: string }): string | null {
  const km = listing.distanceKm;
  if (typeof km !== "number" || !Number.isFinite(km) || km < 0) return null;
  const target = listing.centreName === "T-Centralen" ? "T-Centralen" : "centrum";
  return `${km.toFixed(1).replace(".", ",")} km till ${target}`;
}

export function meLine(listing: Pick<Listing, "distanceMeKm">): string | null {
  const km = listing.distanceMeKm;
  if (typeof km !== "number" || !Number.isFinite(km) || km < 0) return null;
  return `${km.toFixed(1).replace(".", ",")} km från dig`;
}

export type Chip = { id: string; label: string; clear: (filters: Filters) => Partial<Filters> };
export type ChipNames = { lan?: Record<string, string>; kommun?: Record<string, string>; sources?: Record<string, string> };

const kr = (value: number) => `${new Intl.NumberFormat("sv-SE").format(Math.round(value))} kr`;

/** One chip per active filter value; tapping a chip removes just that value. Never includes the sort. */
export function filterChips(filters: Filters, names: ChipNames = {}): Chip[] {
  const chips: Chip[] = [];
  for (const code of filters.lan ?? []) {
    chips.push({ id: `lan-${code}`, label: names.lan?.[code] ?? `Län ${code}`, clear: (f) => ({ lan: (f.lan ?? []).filter((x) => x !== code) }) });
  }
  for (const code of filters.kommun ?? []) {
    chips.push({ id: `kommun-${code}`, label: names.kommun?.[code] ?? `Kommun ${code}`, clear: (f) => ({ kommun: (f.kommun ?? []).filter((x) => x !== code) }) });
  }
  for (const area of filters.areas) {
    chips.push({ id: `area-${area}`, label: area, clear: (f) => ({ areas: f.areas.filter((x) => x !== area) }) });
  }
  if (filters.text?.trim()) chips.push({ id: "text", label: `”${filters.text.trim()}”`, clear: () => ({ text: "" }) });
  if (filters.maxRent > 0 && filters.maxRent < RENT_CAP) chips.push({ id: "rent", label: `Max ${kr(filters.maxRent)}`, clear: () => ({ maxRent: RENT_CAP }) });
  const rooms = roomRange(filters);
  if (rooms.min || rooms.max) {
    const label = rooms.min && rooms.max ? (rooms.min === rooms.max ? `${rooms.min} rok` : `${rooms.min}–${rooms.max} rok`) : rooms.min ? `${rooms.min}+ rok` : `Högst ${rooms.max} rok`;
    chips.push({ id: "rooms", label, clear: () => ({ rooms: "any", roomsMin: 0, roomsMax: 0 }) });
  }
  if (filters.minSqm > 0 || (filters.sqmMax ?? 0) > 0) {
    const label = filters.minSqm > 0 && (filters.sqmMax ?? 0) > 0 ? `${filters.minSqm}–${filters.sqmMax} m²` : filters.minSqm > 0 ? `Minst ${filters.minSqm} m²` : `Högst ${filters.sqmMax} m²`;
    chips.push({ id: "sqm", label, clear: () => ({ minSqm: 0, sqmMax: 0 }) });
  }
  if (floorLimit(filters) > 0) {
    const label = filters.minFloor > 1 ? `Våning ${filters.minFloor}+` : "Ej bottenvåning";
    chips.push({ id: "floor", label, clear: () => ({ minFloor: 0, excludeGround: false, floorUnknown: false }) });
  }
  if ((filters.maxDistanceKm ?? 0) > 0) chips.push({ id: "distance", label: `Max ${filters.maxDistanceKm} km till centrum`, clear: () => ({ maxDistanceKm: 0 }) });
  if (filters.moveIn) chips.push({ id: "move", label: `Inflytt senast ${filters.moveIn}`, clear: () => ({ moveIn: "" }) });
  for (const item of filters.contract ?? []) chips.push({ id: `contract-${item}`, label: CONTRACT_LABEL[item] ?? item, clear: (f) => ({ contract: (f.contract ?? []).filter((x) => x !== item) }) });
  for (const item of filters.queue ?? []) chips.push({ id: `queue-${item}`, label: QUEUE_LABEL[item] ?? item, clear: (f) => ({ queue: (f.queue ?? []).filter((x) => x !== item) }) });
  for (const [kind, mode] of Object.entries(filters.special ?? {}) as [SpecialKind, "hide" | "only" | undefined][]) {
    if (!mode) continue;
    chips.push({
      id: `special-${kind}`,
      label: mode === "hide" ? `Utan ${SPECIAL_LABEL[kind].toLowerCase()}` : `Bara ${SPECIAL_LABEL[kind].toLowerCase()}`,
      clear: (f) => ({ special: { ...f.special, [kind]: undefined } }),
    });
  }
  for (const item of filters.amenities ?? []) chips.push({ id: `amenity-${item}`, label: AMENITY_LABEL[item] ?? item, clear: (f) => ({ amenities: (f.amenities ?? []).filter((x) => x !== item) }) });
  for (const id of filters.hiddenSources ?? []) chips.push({ id: `hidden-${id}`, label: `Dold: ${names.sources?.[id] ?? id}`, clear: (f) => ({ hiddenSources: (f.hiddenSources ?? []).filter((x) => x !== id) }) });
  return chips;
}

/** GB-64: the län code of the person's own city (kommun name match, case-insensitive). "" when unknown. */
export function homeLanOf(city: string | undefined, kommuner: { name: string; lanCode: string }[]): string {
  const wanted = (city ?? "").trim().toLowerCase();
  if (!wanted) return "";
  return kommuner.find((item) => item.name.toLowerCase() === wanted)?.lanCode ?? "";
}
