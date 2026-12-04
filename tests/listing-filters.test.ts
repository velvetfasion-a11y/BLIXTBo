import assert from "node:assert/strict";
import test from "node:test";
import {
  RENT_CAP,
  activeFilterCount,
  centreLine,
  clearedFilters,
  filterChips,
  filtersToQuery,
  matchesFilters,
  meLine,
  roomRange,
  sortListings,
  sortOf,
} from "../lib/listing-filters.ts";
import type { Filters, Listing } from "../lib/types.ts";

const base: Filters = { areas: [], maxRent: RENT_CAP, rooms: "any", minSqm: 0, minFloor: 0, moveIn: "" };

function listing(id: string, extra: Partial<Listing> = {}): Listing {
  return {
    id,
    address: `Gata ${id}`,
    area: "",
    city: "Stockholm",
    rent: 8000,
    sqm: 40,
    rooms: 2,
    floor: 2,
    floorKnown: true,
    floors: 0,
    moveIn: "",
    ageMinutes: 0,
    deadlineHours: null,
    publishedAt: "2026-11-26",
    deadlineAt: null,
    sourceId: "bostadsformedlingen",
    photos: [],
    title: "",
    description: "",
    near: "",
    features: [],
    requires: [],
    incomeMultiple: 3,
    active: true,
    ...extra,
  } as Listing;
}

test("the centre line shows kilometres with a decimal comma and hides when unknown", () => {
  assert.equal(centreLine({ distanceKm: 3.2 }), "3,2 km till centrum");
  assert.equal(centreLine({ distanceKm: 0 }), "0,0 km till centrum");
  assert.equal(centreLine({ distanceKm: 12 }), "12,0 km till centrum");
  assert.equal(centreLine({ distanceKm: null }), null);
  assert.equal(centreLine({}), null);
  assert.equal(centreLine({ distanceKm: Number.NaN }), null);
  assert.equal(meLine({ distanceMeKm: 4.56 }), "4,6 km från dig");
  assert.equal(meLine({}), null);
});

test("old saved filters still work: single rooms choice becomes a range", () => {
  assert.deepEqual(roomRange({ ...base, rooms: "3" }), { min: 3, max: 3 });
  assert.deepEqual(roomRange({ ...base, rooms: "5+" }), { min: 5, max: 0 });
  assert.deepEqual(roomRange({ ...base, rooms: "any" }), { min: 0, max: 0 });
  assert.deepEqual(roomRange({ ...base, roomsMin: 2, roomsMax: 4 }), { min: 2, max: 4 });
  assert.equal(matchesFilters(listing("a", { rooms: 3 }), { ...base, rooms: "3" }), true);
  assert.equal(matchesFilters(listing("a", { rooms: 2 }), { ...base, rooms: "3" }), false);
});

test("location filter is a union of län, kommun and area names, nationwide", () => {
  const sthlm = listing("1", { kommunCode: "0180", lanCode: "01", kommun: "Stockholm" });
  const gbg = listing("2", { kommunCode: "1480", lanCode: "14", kommun: "Göteborg", city: "Göteborg" });
  const kista = listing("3", { kommunCode: "0180", lanCode: "01", area: "Kista" });
  assert.equal(matchesFilters(gbg, { ...base, kommun: ["1480"] }), true);
  assert.equal(matchesFilters(sthlm, { ...base, kommun: ["1480"] }), false);
  assert.equal(matchesFilters(gbg, { ...base, lan: ["14"] }), true);
  assert.equal(matchesFilters(kista, { ...base, areas: ["kista"] }), true);
  assert.equal(matchesFilters(sthlm, { ...base, kommun: ["1480"], areas: ["Kista"] }), false);
  assert.equal(matchesFilters(gbg, { ...base, text: "gö" }), true);
  assert.equal(matchesFilters(gbg, { ...base, text: "kiruna" }), false);
});

test("rent cap, area range, floor rules and move-in", () => {
  assert.equal(matchesFilters(listing("a", { rent: 30000 }), base), true, "top of the slider = no limit");
  assert.equal(matchesFilters(listing("a", { rent: 9000 }), { ...base, maxRent: 8000 }), false);
  assert.equal(matchesFilters(listing("a", { sqm: 45 }), { ...base, minSqm: 40, sqmMax: 50 }), true);
  assert.equal(matchesFilters(listing("a", { sqm: 60 }), { ...base, minSqm: 40, sqmMax: 50 }), false);
  assert.equal(matchesFilters(listing("g", { floor: 0 }), { ...base, excludeGround: true }), false);
  assert.equal(matchesFilters(listing("g", { floor: 1 }), { ...base, excludeGround: true }), true);
  const unknown = listing("u", { floor: 0, floorKnown: false });
  assert.equal(matchesFilters(unknown, { ...base, minFloor: 2 }), false);
  assert.equal(matchesFilters(unknown, { ...base, minFloor: 2, floorUnknown: true }), true);
  assert.equal(matchesFilters(listing("m", { moveIn: "2027-06-01" }), { ...base, moveIn: "2027-03-01" }), false);
  assert.equal(matchesFilters(listing("m", { moveIn: "" }), { ...base, moveIn: "2027-03-01" }), true);
});

test("special housing, amenities, queue, contract and distance", () => {
  const student = listing("s", { special: ["student"], amenities: ["balcony"], queueType: "kopoang", contract: "korttid", distanceKm: 4 });
  assert.equal(matchesFilters(student, { ...base, special: { student: "hide" } }), false);
  assert.equal(matchesFilters(student, { ...base, special: { student: "only" } }), true);
  assert.equal(matchesFilters(listing("n", { special: [] }), { ...base, special: { student: "only" } }), false);
  assert.equal(matchesFilters(student, { ...base, amenities: ["balcony", "elevator"] }), false);
  assert.equal(matchesFilters(student, { ...base, amenities: ["balcony"] }), true);
  assert.equal(matchesFilters(student, { ...base, queue: ["kotid"] }), false);
  assert.equal(matchesFilters(student, { ...base, queue: ["kopoang"], contract: ["korttid"] }), true);
  assert.equal(matchesFilters(student, { ...base, maxDistanceKm: 5 }), true);
  assert.equal(matchesFilters(student, { ...base, maxDistanceKm: 3 }), false);
  assert.equal(matchesFilters(listing("x"), { ...base, maxDistanceKm: 50 }), false, "unknown position never passes a distance limit");
});

test("sorting puts unknown values last and honours each option", () => {
  const rows = [
    listing("a", { rent: 9000, sqm: 30, distanceKm: 8, publishedAt: "2026-11-20", moveIn: "2027-03-01", deadlineAt: "2099-01-02" }),
    listing("b", { rent: 7000, sqm: 70, distanceKm: 1, publishedAt: "2026-11-26", moveIn: "2027-01-01", deadlineAt: "2099-01-01" }),
    listing("c", { rent: 12000, sqm: 100, distanceKm: null, publishedAt: "2026-11-22", moveIn: "", deadlineAt: null }),
    listing("d", { rent: 0, sqm: 0, distanceKm: 3, publishedAt: "" }),
  ];
  const ids = (sort: Parameters<typeof sortListings>[1], near = null as { lat: number; lon: number } | null) => sortListings(rows, sort, near).map((r) => r.id).join("");
  assert.equal(ids("hyra_asc"), "bacd");
  assert.equal(ids("hyra_desc"), "cabd");
  assert.equal(ids("hyra_kvm").slice(0, 3), "bca");
  assert.equal(ids("hyra_kvm").at(-1), "d");
  assert.equal(ids("yta_desc"), "cbad");
  assert.equal(ids("centrum"), "bdac");
  assert.equal(ids("nyast").slice(0, 3), "bca");
  assert.equal(ids("deadline").slice(0, 2), "ba");
  assert.equal(ids("inflyttning").slice(0, 2), "ba");
  const withPos = [
    listing("p", { lat: 59.33, lon: 18.06 }),
    listing("q", { lat: 57.71, lon: 11.97 }),
    listing("r"),
  ];
  assert.equal(sortListings(withPos, "narmast_mig", { lat: 57.7, lon: 11.9 }).map((r) => r.id).join(""), "qpr");
});

test("sort falls back to relevans without a position", () => {
  assert.equal(sortOf({ ...base, sort: "narmast_mig" }, false), "relevans");
  assert.equal(sortOf({ ...base, sort: "narmast_mig" }, true), "narmast_mig");
  assert.equal(sortOf(base, false), "relevans");
  assert.equal(sortOf({ ...base, sort: "hyra_asc" }, false), "hyra_asc");
});

test("query string only carries what is set and never the position without near-me", () => {
  assert.equal(filtersToQuery(base), "sort=relevans");
  const q = new URLSearchParams(
    filtersToQuery(
      { ...base, kommun: ["1480", "0180"], lan: ["25"], maxRent: 9000, roomsMin: 2, minSqm: 40, excludeGround: true, special: { student: "hide", senior: "only" }, amenities: ["balcony"], hiddenSources: ["homeq"], sort: "centrum" },
      { limit: 0 },
    ),
  );
  assert.deepEqual(q.getAll("kommun"), ["1480", "0180"]);
  assert.equal(q.get("max_rent"), "9000");
  assert.equal(q.get("rooms_min"), "2");
  assert.equal(q.get("sqm_min"), "40");
  assert.equal(q.get("exclude_ground"), "1");
  assert.deepEqual(q.getAll("special_hide"), ["student"]);
  assert.deepEqual(q.getAll("special_only"), ["senior"]);
  assert.deepEqual(q.getAll("hidden_sources"), ["homeq"]);
  assert.equal(q.get("sort"), "centrum");
  assert.equal(q.get("limit"), "0");
  assert.equal(q.get("near_lat"), null);
  const near = new URLSearchParams(filtersToQuery({ ...base, sort: "narmast_mig" }, { near: { lat: 59.3326, lon: 18.0649 } }));
  assert.equal(near.get("sort"), "narmast_mig");
  assert.equal(near.get("near_lat"), "59.3326");
  const noPos = new URLSearchParams(filtersToQuery({ ...base, sort: "narmast_mig" }));
  assert.equal(noPos.get("sort"), "relevans");
  assert.equal(noPos.get("near_lat"), null);
});

test("chips and the active count: one per value, 'Rensa' keeps sort and hidden landlords", () => {
  const filters: Filters = {
    ...base,
    kommun: ["1480"],
    maxRent: 9000,
    roomsMin: 2,
    roomsMax: 3,
    excludeGround: true,
    special: { student: "hide" },
    amenities: ["balcony", "elevator"],
    hiddenSources: ["homeq"],
    sort: "hyra_asc",
  };
  const chips = filterChips(filters, { kommun: { "1480": "Göteborg" }, sources: { homeq: "HomeQ" } });
  const labels = chips.map((chip) => chip.label.replace(/\s/g, " "));
  assert.ok(labels.includes("Göteborg") && labels.includes("2–3 rok") && labels.includes("Max 9 000 kr") && labels.includes("Ej bottenvåning"));
  assert.ok(labels.includes("Utan studentbostad") && labels.includes("Balkong") && labels.includes("Hiss") && labels.includes("Dold: HomeQ"));
  assert.equal(chips.find((c) => c.id === "amenity-balcony")?.clear(filters).amenities?.join(), "elevator");
  assert.equal(activeFilterCount(filters), 7);
  assert.equal(activeFilterCount(base), 0);
  const cleared = clearedFilters(filters);
  assert.equal(cleared.sort, "hyra_asc");
  assert.deepEqual(cleared.hiddenSources, ["homeq"]);
  assert.equal(activeFilterCount({ ...cleared, hiddenSources: [] }), 0);
  assert.equal(cleared.maxRent, RENT_CAP);
});
