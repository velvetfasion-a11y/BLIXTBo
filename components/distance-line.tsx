import { centreLine, meLine } from "@/lib/listing-filters";
import type { Listing } from "@/lib/types";

/** "3,2 km till centrum" under the address. Renders nothing when the position is unknown. */
export function DistanceLine({ listing, className = "" }: { listing: Pick<Listing, "distanceKm" | "distanceMeKm" | "centreName">; className?: string }) {
  const centre = centreLine(listing);
  if (!centre) return null;
  const me = meLine(listing);
  return (
    <p className={`mt-0.5 text-xs text-soft ${className}`} data-testid="centre-distance" title={listing.centreName === "T-Centralen" ? "Fågelvägen till T-Centralen" : listing.centreName ? `Avstånd till centrum i ${listing.centreName}` : undefined}>
      {centre}
      {me ? ` · ${me}` : ""}
    </p>
  );
}
