import assert from "node:assert/strict";
import test from "node:test";
import { actionErrorMessage, newPasswordProblem, parseAction, safeContinueUrl } from "../lib/firebase/action-handler.ts";

test("continueUrl only goes to blixtbo.se or a local path", () => {
  assert.equal(safeContinueUrl("https://blixtbo.se/?bekraftad=1"), "/?bekraftad=1");
  assert.equal(safeContinueUrl("https://www.blixtbo.se/guide"), "/guide");
  assert.equal(safeContinueUrl("/guide"), "/guide");
  assert.equal(safeContinueUrl("https://evil.example/"), null);
  assert.equal(safeContinueUrl("https://blixtbo.se.evil.example/"), null);
  assert.equal(safeContinueUrl("https://user:pw@blixtbo.se/"), null);
  assert.equal(safeContinueUrl("http://blixtbo.se/"), null);
  assert.equal(safeContinueUrl("//evil.example"), null);
  assert.equal(safeContinueUrl("javascript:alert(1)"), null);
  assert.equal(safeContinueUrl(""), null);
});

test("parseAction reads mode, code and continueUrl", () => {
  const parsed = parseAction("?mode=resetPassword&oobCode=abc&apiKey=k&continueUrl=https%3A%2F%2Fblixtbo.se%2F%3Fbekraftad%3D1&lang=sv");
  assert.deepEqual(parsed, { mode: "resetPassword", oobCode: "abc", continueUrl: "/?bekraftad=1" });
  assert.equal(parseAction("?mode=nope&oobCode=x").mode, null);
  assert.equal(parseAction("").oobCode, "");
});

test("messages are Swedish and never leak codes", () => {
  for (const code of ["auth/expired-action-code", "auth/invalid-action-code", "auth/weak-password", "auth/whatever"]) {
    const message = actionErrorMessage({ code }, "resetPassword");
    assert.doesNotMatch(message, /auth\/|Firebase|Error/);
  }
});

test("new password rules", () => {
  assert.equal(newPasswordProblem("short", "short"), "Minst 8 tecken.");
  assert.equal(newPasswordProblem("longenough1", "different1"), "Lösenorden är inte likadana.");
  assert.equal(newPasswordProblem("longenough1", "longenough1"), "");
});
