import assert from "node:assert/strict";
import test from "node:test";
import { deliveryLabel, hasOpenDelivery, mergeDeliveries } from "../lib/delivery.ts";
import { floorLabel, rentText, sqmText } from "../lib/format.ts";
import { centreLine } from "../lib/listing-filters.ts";
import { readFileSync } from "node:fs";
import type { Application } from "../lib/types.ts";

const base: Application = {
  id: "app-1",
  listingId: "bf-1",
  status: "skickad",
  appliedAt: "2026-12-03T10:00:00Z",
  eventAt: "2026-12-03T10:00:00Z",
  position: 0,
  minutesAfterPublish: 5,
  note: "Ansökan är köad.",
  delivery: "queued",
};

test("a real application is Köad until the server says the landlord took it", () => {
  assert.equal(deliveryLabel(base), "Köad");
  assert.equal(hasOpenDelivery([base]), true);
  const waiting = mergeDeliveries([base], [{ listing_id: "bf-1", state: "waiting", title: "Logga in hos Bostadsförmedlingen för att ansöka" }]);
  assert.equal(waiting.changed, true);
  assert.equal(waiting.applications[0].delivery, "waiting");
  assert.equal(deliveryLabel(waiting.applications[0]), "Väntar på dig");
  assert.match(waiting.applications[0].note, /Logga in hos Bostadsförmedlingen för att ansöka\. Inget är skickat än\./);
  const sent = mergeDeliveries(waiting.applications, [{ listing_id: "bf-1", state: "sent", title: "Skickad till Bostadsförmedlingen" }]);
  assert.equal(deliveryLabel(sent.applications[0]), "Skickad");
  assert.equal(sent.applications[0].status, "skickad");
  assert.equal(hasOpenDelivery(sent.applications), false);
});

test("an application that was never sent stops counting and never says Skickad", () => {
  const failed = mergeDeliveries([base], [{ listing_id: "bf-1", state: "not_sent", title: "Skickades inte till HomeQ" }]);
  assert.equal(failed.applications[0].status, "aterkallad");
  assert.equal(deliveryLabel(failed.applications[0]), "Skickades inte");
  assert.match(failed.applications[0].note, /Inget skickades\./);
  const untouched = mergeDeliveries([base], []);
  assert.equal(untouched.changed, false);
  const demo = { ...base, delivery: undefined };
  assert.equal(deliveryLabel(demo), null);
});

test("never 0 kr or 0 m², ranges for new builds, unknown floor said out loud", () => {
  assert.equal(rentText({ rent: 0 }), "Hyra saknas");
  assert.equal(sqmText({ sqm: 0 }), "m² saknas");
  assert.equal(rentText({ rent: 8620, rentMax: 10115 }).replace(/\s/g, " "), "8 620–10 115 kr");
  assert.equal(sqmText({ sqm: 26, sqmMax: 35 }), "26–35 m²");
  assert.equal(sqmText({ sqm: 40, sqmMax: 0 }), "40 m²");
  assert.equal(floorLabel(0, 0, false), "Våning okänd");
  assert.equal(floorLabel(3, 5, true), "Våning 3 av 5");
});

test("distance in Stockholm is to T-Centralen", () => {
  assert.equal(centreLine({ distanceKm: 4.2, centreName: "T-Centralen" }), "4,2 km till T-Centralen");
  assert.equal(centreLine({ distanceKm: 1.5, centreName: "Göteborg" }), "1,5 km till centrum");
});

test("the start page shows only sources that feed listings, and the copy matches what happens", () => {
  const logos = readFileSync(new URL("../lib/landlord-logos.ts", import.meta.url), "utf8");
  assert.match(logos, /FEED_SOURCE_IDS = \["bostadsformedlingen", "homeq", "sssb"\]/);
  const cloud = readFileSync(new URL("../components/landlord-logo-cloud.tsx", import.meta.url), "utf8");
  assert.match(cloud, /feedRoster\(\)/);
  assert.doesNotMatch(cloud, /landlordRoster/);
  const seo = readFileSync(new URL("../lib/seo.ts", import.meta.url), "utf8");
  const pricing = readFileSync(new URL("../components/public-pages.tsx", import.meta.url), "utf8");
  for (const copy of [seo, pricing]) {
    assert.doesNotMatch(copy, /Ett svep, så skickas|skickar åt dig/);
    assert.doesNotMatch(copy, /gratis svep|inkl\. moms/i);
  }
  assert.match(seo, /från ditt eget konto/);
  assert.match(seo, /"\/bot",\n  "\/bostadsratter",/);
});
