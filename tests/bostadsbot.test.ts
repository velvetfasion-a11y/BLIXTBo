import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BOT_GREETING, QUEUE_CATALOG, botMatches, composeDraft, daysText, listingUrl, missingQueues } from "../lib/bostadsbot.ts";

test("every catalog link is an official https page", () => {
  for (const item of QUEUE_CATALOG) {
    assert.match(item.signupUrl, /^https:\/\//, item.id);
    assert.match(item.loginUrl, /^https:\/\//, item.id);
  }
  const data = readFileSync(new URL("../lib/data.ts", import.meta.url), "utf8");
  for (const item of QUEUE_CATALOG) assert.ok(data.includes(item.signupUrl), `${item.id} signup link must match the landlord list`);
});

test("missing queues skip what the person has and put their region first", () => {
  const list = missingQueues(["bostadsformedlingen", "homeq"], "Stockholm");
  assert.ok(!list.some((item) => item.id === "bostadsformedlingen" || item.id === "homeq"));
  assert.equal(list[0].region, "Stockholm");
  assert.ok(list.some((item) => item.id === "qasa" && !item.hasQueue));
});

test("matches leave out applied, skipped and inactive listings, newest first", () => {
  const base = { active: true } as never;
  const listings = [
    { ...(base as object), id: "a", publishedAt: "2026-12-01T10:00:00Z" },
    { ...(base as object), id: "b", publishedAt: "2026-12-02T10:00:00Z" },
    { ...(base as object), id: "c", publishedAt: "2026-12-02T11:00:00Z" },
    { ...(base as object), id: "d", publishedAt: "2026-12-02T12:00:00Z", active: false },
  ] as never[];
  const out = botMatches({ listings, applications: [{ listingId: "c" }], dismissed: ["a"], passes: () => true });
  assert.deepEqual(out.map((item: { id: string }) => item.id), ["b"]);
});

test("draft is plain Swedish text the person sends", () => {
  const text = composeDraft(
    { address: "Testgatan 1", area: "Söder", rooms: 2, sqm: 50, rent: 8900, moveIn: "1 feb" },
    { name: "Test Person", email: "t@example.com" },
    { letter: "", occupation: "Sjuksköterska", employer: "", adults: 1, children: 0, phone: "" },
  );
  assert.match(text, /^Hej!/);
  assert.match(text, /Testgatan 1, Söder/);
  assert.match(text, /8\s900 kr\/mån/);
  assert.ok(!/inkl\. moms|gratis svep/i.test(text));
});

test("only https links leave the app", () => {
  assert.equal(listingUrl({ listingUrl: "javascript:alert(1)" }), "");
  assert.equal(listingUrl({ applyUrl: "https://x.se/a" }), "https://x.se/a");
  assert.equal(daysText(0), "idag");
  assert.equal(daysText(1), "imorgon");
});

test("copy never claims Blixtbo rents out apartments and never promises to send", () => {
  const ui = readFileSync(new URL("../components/bostadsbot.tsx", import.meta.url), "utf8") + BOT_GREETING;
  for (const banned of [/inkl\. moms/i, /gratis svep/i, /vi hyr ut/i, /våra lägenheter/i, /BankID åt dig/i]) assert.ok(!banned.test(ui), String(banned));
  assert.ok(ui.includes("aldrig dina lösenord"));
});
