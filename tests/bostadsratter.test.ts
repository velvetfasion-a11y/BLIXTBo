import assert from "node:assert/strict";
import test from "node:test";
import { AREAS, DISCLAIMER, boneoUrl, booliUrl, bovisionUrl, hemnetUrl, siteLinks } from "../lib/bostadsratter.ts";

const base = { area: "sverige", priceMin: 1_000_000, priceMax: 3_000_000, roomsMin: 2 };

test("Hemnet url has type, price and rooms", () => {
  const url = new URL(hemnetUrl(base));
  assert.equal(url.origin + url.pathname, "https://www.hemnet.se/bostader");
  assert.equal(url.searchParams.get("item_types[]"), "bostadsratt");
  assert.equal(url.searchParams.get("price_min"), "1000000");
  assert.equal(url.searchParams.get("price_max"), "3000000");
  assert.equal(url.searchParams.get("rooms_min"), "2");
  assert.equal(url.searchParams.get("location_ids[]"), null);
});

test("Booli url has type, price and rooms", () => {
  const url = new URL(booliUrl(base));
  assert.equal(url.searchParams.get("objectType"), "Lägenhet");
  assert.equal(url.searchParams.get("minListPrice"), "1000000");
  assert.equal(url.searchParams.get("maxListPrice"), "3000000");
  assert.equal(url.searchParams.get("minRooms"), "2");
});

test("Boneo url filters on bostadsrätt, price and rooms", () => {
  const url = new URL(boneoUrl(base));
  const filters = url.searchParams.getAll("f[]");
  assert.ok(filters.includes("field_property_type:Bostadsrätt"));
  assert.ok(filters.includes("field_property_price:[1000000 TO 3000000]"));
  assert.ok(filters.includes("field_property_rum_filter:[2 TO *]"));
});

test("Boneo url with only a max price and no rooms", () => {
  const url = new URL(boneoUrl({ area: "sverige", priceMax: 2_000_000 }));
  assert.deepEqual(url.searchParams.getAll("f[]"), ["field_property_type:Bostadsrätt", "field_property_price:[* TO 2000000]"]);
});

test("Bovision url has estate, price and rooms", () => {
  const url = new URL(bovisionUrl(base));
  assert.equal(url.searchParams.get("estate"), "lagenhet");
  assert.equal(url.searchParams.get("priceMin"), "1000000");
  assert.equal(url.searchParams.get("priceMax"), "3000000");
  assert.equal(url.searchParams.get("roomsMin"), "2");
});

test("empty filters add no price or rooms parameters", () => {
  for (const build of [hemnetUrl, booliUrl, bovisionUrl]) {
    const url = new URL(build({ area: "sverige" }));
    for (const key of ["price_min", "price_max", "minListPrice", "maxListPrice", "priceMin", "priceMax", "rooms_min", "minRooms", "roomsMin"]) {
      assert.equal(url.searchParams.get(key), null);
    }
  }
});

test("every area links to every site with the site's own area parameter", () => {
  for (const area of AREAS) {
    const links = siteLinks({ ...base, area: area.id });
    assert.equal(links.length, 4);
    for (const link of links) {
      const url = new URL(link.href);
      assert.ok(url.protocol === "https:");
      const spot = area[link.id];
      assert.equal(link.pickArea, area.id !== "sverige" && !spot);
    }
    const hemnet = new URL(links[0].href).searchParams.get("location_ids[]");
    assert.equal(hemnet, area.hemnet?.value ?? null);
    const booli = new URL(links[1].href).searchParams.get("areaIds");
    assert.equal(booli, area.booli?.value ?? null);
    const bovision = new URL(links[3].href).searchParams.get("areaId");
    assert.equal(bovision, area.bovision?.value ?? null);
  }
});

test("disclaimer text and forbidden words", () => {
  assert.equal(DISCLAIMER, "Blixtbo är inte mäklare och säljer inga bostäder.");
  const all = JSON.stringify(AREAS) + DISCLAIMER;
  assert.ok(!/inkl\.? moms|gratis svep/i.test(all));
});

test("Stockholm kommun uses verified ids, Boneo discloses the wider county", () => {
  const links = Object.fromEntries(siteLinks({ area: "stockholm" }).map((link) => [link.id, link]));
  assert.equal(new URL(links.hemnet.href).searchParams.get("location_ids[]"), "18031");
  assert.equal(new URL(links.booli.href).searchParams.get("areaIds"), "1");
  assert.equal(new URL(links.bovision.href).searchParams.get("areaId"), "6a2e61a8bb16fdd32b4c252d");
  assert.equal(links.boneo.scope, "hela Stockholms län");
  assert.equal(links.boneo.pickArea, false);
  assert.match(links.boneo.href, /locs_field_name=/);
});

test("Södermalm: verified Booli and Bovision, Hemnet and Boneo ask the user to pick the area", () => {
  const links = Object.fromEntries(siteLinks({ area: "sodermalm" }).map((link) => [link.id, link]));
  assert.equal(links.hemnet.pickArea, true);
  assert.equal(new URL(links.hemnet.href).searchParams.get("location_ids[]"), null);
  assert.equal(new URL(links.booli.href).searchParams.get("areaIds"), "115341");
  assert.equal(links.boneo.pickArea, true);
  assert.equal(new URL(links.boneo.href).searchParams.get("locs_field_name"), null);
  assert.equal(new URL(links.bovision.href).searchParams.get("areaId"), "6a2e61abbb16fdd32b4c448a");
});
