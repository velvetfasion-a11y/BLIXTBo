import assert from "node:assert/strict";
import test from "node:test";
import { waitingConnections, waitingReason } from "../lib/connection-wait.ts";

test("a waiting connection gets a plain reason from its code", () => {
  assert.match(waitingReason("password_changed", "needs_user"), /Lösenordet/);
  assert.match(waitingReason(undefined, "needs_bankid"), /BankID/);
  assert.match(waitingReason("something_new", "needs_user"), /loggar in hos hyresvärden/);
});

test("only connections that need the person are listed", () => {
  const sources = [
    { id: "homeq", name: "HomeQ" },
    { id: "sssb", name: "SSSB" },
    { id: "bostadsformedlingen", name: "Bostadsförmedlingen" },
  ];
  const found = waitingConnections(
    {
      homeq: { sourceId: "homeq", status: "needs_user", detail: "account_exists" },
      sssb: { sourceId: "sssb", status: "connected" },
      bostadsformedlingen: { sourceId: "bostadsformedlingen", status: "needs_bankid" },
    },
    sources,
  );
  assert.deepEqual(found.map((item) => item.sourceId), ["homeq", "bostadsformedlingen"]);
  assert.equal(found[1].bankid, true);
});
