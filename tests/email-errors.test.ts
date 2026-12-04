import assert from "node:assert/strict";
import test from "node:test";
import { emailErrorField, emailErrorMessage } from "../lib/firebase/email-errors.ts";

const err = (code: string) => ({ code });

test("the four cases Julia named get clear Swedish messages", () => {
  assert.match(emailErrorMessage(err("auth/invalid-credential"), "login"), /^Fel e-post eller lösenord/);
  assert.match(emailErrorMessage(err("auth/wrong-password"), "login"), /^Fel e-post eller lösenord/);
  assert.match(emailErrorMessage(err("auth/email-already-in-use"), "signup"), /finns redan ett konto/);
  assert.match(emailErrorMessage(err("auth/weak-password"), "signup"), /för svagt/);
  assert.match(emailErrorMessage(err("auth/too-many-requests"), "login"), /För många försök/);
});

test("errors land on the right field", () => {
  assert.equal(emailErrorField(err("auth/email-already-in-use")), "email");
  assert.equal(emailErrorField(err("auth/weak-password")), "password");
  assert.equal(emailErrorField(err("auth/invalid-credential")), "form");
  assert.equal(emailErrorField(new Error("x")), "form");
});

test("unknown errors never show English or raw codes", () => {
  for (const action of ["signup", "login", "reset", "verify"] as const) {
    const message = emailErrorMessage(new Error("Firebase: Error (auth/internal-error)."), action);
    assert.doesNotMatch(message, /auth\/|Firebase|Error/);
  }
});
