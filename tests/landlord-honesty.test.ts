import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// lib/data.ts uses @/ imports, so read the landlord list as text.
const text = readFileSync(new URL("../lib/data.ts", import.meta.url), "utf8");
const seed = text.slice(text.indexOf("export const SOURCE_SEED"), text.indexOf("export const DIRECTORY"));
const blocks = seed.split(/\n  \{/).slice(1).map((block) => ({ id: /id: "([^"]+)"/.exec(block)?.[1] ?? "?", block }));

test("only HomeQ promises an automatic account", () => {
  assert.deepEqual(blocks.filter((item) => /canCreate: true/.test(item.block)).map((item) => item.id), ["homeq"]);
});

test("every connectable landlord without automatic accounts links to its own registration", () => {
  const guided = blocks.filter((item) => /automated: true/.test(item.block) && !/canCreate: true/.test(item.block));
  assert.ok(guided.length >= 9);
  for (const item of guided) assert.match(item.block, /(signupUrl|loginUrl): "https:\/\//, item.id);
});

test("landlords Blixtbo cannot connect point to their own site, never a fake connect", () => {
  const manual = blocks.filter((item) => !/automated: true/.test(item.block));
  assert.deepEqual(manual.map((item) => item.id).sort(), ["akelius", "boplats", "boplatssyd", "wallenstam"]);
  for (const item of manual) assert.match(item.block, /siteUrl: "https:\/\//, item.id);
});
