// Search shortcuts for condos for sale (bostadsrätter).
// We only build links to the sites' own search pages. No listings, texts or
// images are fetched, stored or shown by Blixtbo.

export type SiteId = "hemnet" | "booli" | "boneo" | "bovision";

export type Search = {
  area: string;
  priceMin?: number;
  priceMax?: number;
  roomsMin?: number;
};

// Per site: how the area is written in that site's own search URL, and what
// area the site really searches (shown to the user when it is wider).
type Spot<T> = { value: T; scope?: string };
type Boneo = { name: string; field: "field_property_lan" | "field_property_province"; id: string };

export type Area = {
  id: string;
  label: string;
  hemnet?: Spot<string>;
  booli?: Spot<string>;
  boneo?: Spot<Boneo>;
  bovision?: Spot<string>;
};

export const SITES: { id: SiteId; name: string; note: string }[] = [
  { id: "hemnet", name: "Hemnet", note: "Bostadsrätter" },
  { id: "booli", name: "Booli", note: "Lägenheter" },
  { id: "boneo", name: "Boneo", note: "Bostadsrätter, även kommande" },
  { id: "bovision", name: "Bovision", note: "Lägenheter" },
];

export const AREAS: Area[] = [
  { id: "sverige", label: "Hela Sverige" },
  {
    id: "stockholm",
    label: "Stockholm (hela kommunen)",
    hemnet: { value: "18031" },
    booli: { value: "1" },
    boneo: { value: { name: "Stockholm", field: "field_property_lan", id: "5eef99946e5b936fb3cb2728" }, scope: "hela Stockholms län" },
    bovision: { value: "6a2e61a8bb16fdd32b4c252d" },
  },
  {
    id: "sodermalm",
    label: "Södermalm",
    booli: { value: "115341" },
    bovision: { value: "6a2e61abbb16fdd32b4c448a" },
  },
  {
    id: "kungsholmen",
    label: "Kungsholmen",
    booli: { value: "115353" },
    bovision: { value: "6a2e61abbb16fdd32b4c4495" },
  },
  {
    id: "vasastan",
    label: "Vasastan",
    booli: { value: "115349" },
    bovision: { value: "6a2e61abbb16fdd32b4c4491" },
  },
  {
    id: "ostermalm",
    label: "Östermalm",
    booli: { value: "115348" },
    bovision: { value: "6a2e61abbb16fdd32b4c4490" },
  },
  {
    id: "norrmalm",
    label: "Norrmalm",
    bovision: { value: "6a2e61abbb16fdd32b4c4492" },
  },
  {
    id: "gardet",
    label: "Gärdet",
    bovision: { value: "6a2e61abbb16fdd32b4c448f" },
  },
  {
    id: "hjorthagen",
    label: "Hjorthagen",
    bovision: { value: "6a2e61abbb16fdd32b4c4493" },
  },
  {
    id: "hammarby",
    label: "Hammarby sjöstad",
    booli: { value: "2476" },
    bovision: { value: "6a2e61b3bb16fdd32b4c99c8" },
  },
  {
    id: "liljeholmen",
    label: "Liljeholmen",
    booli: { value: "874654" },
    bovision: { value: "6a2e61b1bb16fdd32b4c847f" },
  },
  {
    id: "solna",
    label: "Solna",
    booli: { value: "35" },
    bovision: { value: "6a2e61b5bb16fdd32b4cb2ad" },
  },
  {
    id: "sundbyberg",
    label: "Sundbyberg",
    booli: { value: "95" },
    bovision: { value: "6a2e61c0bb16fdd32b4d2f89" },
  },
  {
    id: "goteborg",
    label: "Göteborg",
    booli: { value: "22" },
    boneo: { value: { name: "Göteborg", field: "field_property_province", id: "5eef99ac6e5b936fb3cb2781" } },
    bovision: { value: "6a2e61b3bb16fdd32b4c95b7" },
  },
  {
    id: "malmo",
    label: "Malmö",
    booli: { value: "78" },
    boneo: { value: { name: "Malmö", field: "field_property_province", id: "5eef99ac6e5b936fb3cb277e" } },
    bovision: { value: "6a2e61bebb16fdd32b4d10ac" },
  },
  {
    id: "uppsala",
    label: "Uppsala",
    boneo: { value: { name: "Uppsala", field: "field_property_lan", id: "5eef999b6e5b936fb3cb2733" }, scope: "hela Uppsala län" },
    bovision: { value: "6a2e61b9bb16fdd32b4cd880" },
  },
];

export const PRICES = [500_000, 1_000_000, 1_500_000, 2_000_000, 2_500_000, 3_000_000, 4_000_000, 5_000_000, 6_000_000, 8_000_000];
export const ROOMS = [1, 2, 3, 4, 5];

export function areaById(id: string): Area {
  return AREAS.find((area) => area.id === id) ?? AREAS[0];
}

function cleanNumber(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function query(parts: Array<[string, string | number | undefined]>) {
  return parts
    .filter((part): part is [string, string | number] => part[1] !== undefined && part[1] !== "")
    .map(([key, value]) => `${encodeURIComponent(key).replace(/%5B/g, "[").replace(/%5D/g, "]")}=${encodeURIComponent(String(value))}`)
    .join("&");
}

export function hemnetUrl(search: Search) {
  const area = areaById(search.area).hemnet;
  return `https://www.hemnet.se/bostader?${query([
    ["item_types[]", "bostadsratt"],
    ["location_ids[]", area?.value],
    ["price_min", cleanNumber(search.priceMin)],
    ["price_max", cleanNumber(search.priceMax)],
    ["rooms_min", cleanNumber(search.roomsMin)],
  ])}`;
}

export function booliUrl(search: Search) {
  const area = areaById(search.area).booli;
  return `https://www.booli.se/sok/till-salu?${query([
    ["areaIds", area?.value],
    ["objectType", "Lägenhet"],
    ["minListPrice", cleanNumber(search.priceMin)],
    ["maxListPrice", cleanNumber(search.priceMax)],
    ["minRooms", cleanNumber(search.roomsMin)],
  ])}`;
}

export function boneoUrl(search: Search) {
  const area = areaById(search.area).boneo?.value;
  const min = cleanNumber(search.priceMin);
  const max = cleanNumber(search.priceMax);
  const rooms = cleanNumber(search.roomsMin);
  const locs = area
    ? JSON.stringify([{ locs_field_name: area.name, locs_field_combination: area.field, id: area.id }])
    : undefined;
  const filters = [
    "f[]=" + encodeURIComponent("field_property_type:Bostadsrätt"),
    ...(min || max ? ["f[]=" + encodeURIComponent(`field_property_price:[${min ?? "*"} TO ${max ?? "*"}]`)] : []),
    ...(rooms ? ["f[]=" + encodeURIComponent(`field_property_rum_filter:[${rooms} TO *]`)] : []),
  ];
  return `https://www.boneo.se/bostad?${query([
    ["sort", "field_property_publish_date"],
    ["order", "desc"],
    ["locs_field_name", locs],
  ])}&${filters.join("&")}`.replace(/&&+/g, "&");
}

export function bovisionUrl(search: Search) {
  const area = areaById(search.area).bovision;
  return `https://bovision.se/sok/till-salu?${query([
    ["estate", "lagenhet"],
    ["priceMin", cleanNumber(search.priceMin)],
    ["priceMax", cleanNumber(search.priceMax)],
    ["roomsMin", cleanNumber(search.roomsMin)],
    ["areaId", area?.value],
  ])}`;
}

export type SiteLink = {
  id: SiteId;
  name: string;
  note: string;
  href: string;
  // What the site searches when it differs from the chosen area.
  scope?: string;
  // True when the site is opened without an area, so the user picks it there.
  pickArea: boolean;
};

export function siteLinks(search: Search): SiteLink[] {
  const area = areaById(search.area);
  const builders: Record<SiteId, (value: Search) => string> = {
    hemnet: hemnetUrl,
    booli: booliUrl,
    boneo: boneoUrl,
    bovision: bovisionUrl,
  };
  const wholeCountry = area.id === "sverige";
  return SITES.map((site) => {
    const spot = area[site.id];
    return {
      ...site,
      href: builders[site.id](search),
      scope: spot?.scope,
      pickArea: !wholeCountry && !spot,
    };
  });
}

export function priceLabel(value: number) {
  return value >= 1_000_000 ? `${String(value / 1_000_000).replace(".", ",")} mkr` : `${value / 1000} tkr`;
}

export const DISCLAIMER = "Blixtbo är inte mäklare och säljer inga bostäder.";
