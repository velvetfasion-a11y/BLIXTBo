import { apiBase } from "@/lib/landlord-api";
import { filtersToQuery } from "@/lib/listing-filters";
import type { Filters } from "@/lib/types";

export type FacetRow = { id: string; label: string; count: number };
export type Facets = {
  total: number;
  lan: { code: string; name: string; count: number }[];
  kommuner: { code: string; name: string; lanCode: string; count: number }[];
  areas: { name: string; count: number }[];
  sources: { id: string; name: string; count: number }[];
  queueTypes: FacetRow[];
  special: FacetRow[];
  amenities: FacetRow[];
  contract: FacetRow[];
  ranges: {
    rent: { min: number; max: number; count: number } | null;
    sqm: { min: number; max: number; count: number } | null;
    rooms: { min: number; max: number; count: number } | null;
    floor: { min: number; max: number; known: number; unknown: number } | null;
    moveIn: { min: string; max: string; count: number } | null;
    distanceKm: { min: number; max: number; count: number } | null;
    deadline: number;
  };
  hasDistance: boolean;
  noData: { amenities: string[]; queueTypes: string[] };
};

export type Geo = {
  lan: { code: string; name: string }[];
  kommuner: { code: string; name: string; lanCode: string; lat: number; lon: number; centre: string }[];
};

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${apiBase()}${path}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** What the filters can offer, from the data that exists right now (whole country, no filter applied). */
export async function fetchFacets(): Promise<Facets> {
  const body = await getJson<{ facets: Facets }>("/listings?limit=0");
  return body.facets;
}

export async function fetchCount(filters: Filters, near: { lat: number; lon: number } | null, signal?: AbortSignal): Promise<number> {
  const body = await getJson<{ total: number }>(`/listings/count?${filtersToQuery(filters, { near })}`, signal);
  return body.total;
}

let geoTask: Promise<Geo> | null = null;
/** All 290 kommuner and 21 län (SCB), fetched once. */
export function fetchGeo(): Promise<Geo> {
  geoTask ??= getJson<Geo>("/geo/kommuner").catch((error) => {
    geoTask = null;
    throw error;
  });
  return geoTask;
}
