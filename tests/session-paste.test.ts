import assert from "node:assert/strict";
import test from "node:test";
import { checkPastedSession } from "../lib/session-paste.ts";

test("accepts a cookie line and strips the header name", () => {
  assert.deepEqual(checkPastedSession("  Cookie: a=b; c=d\n"), { ok: true, value: "a=b; c=d" });
  assert.deepEqual(checkPastedSession("a=b"), { ok: true, value: "a=b" });
});

test("refuses empty, personnummer, BankID material, JSON and text without name=value", () => {
  for (const bad of ["", "   ", "19900101-1234", "199001011234", "autostarttoken=abc", "orderRef=1", '{"a":1}', "[1]", "hej", "a=b\nc=d", "å=ä"]) {
    assert.equal(checkPastedSession(bad).ok, false, bad);
  }
});
