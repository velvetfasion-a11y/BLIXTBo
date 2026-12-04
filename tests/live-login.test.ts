import assert from "node:assert/strict";
import test from "node:test";
import {
  APP_ONLY_SOURCES,
  SENTINEL,
  closedText,
  inputModeFor,
  isAppOnlySource,
  isLiveSource,
  isTap,
  liveSocketUrl,
  parseLiveEvent,
  readKeyboardInput,
  specialKey,
  viewportFor,
} from "../lib/live-login.ts";

test("BankID landlords and Qasa never open a live browser", () => {
  for (const id of APP_ONLY_SOURCES) {
    assert.equal(isLiveSource(id), false);
    assert.equal(isAppOnlySource(id), true);
  }
  assert.equal(isLiveSource("qasa"), false);
  for (const id of ["homeq", "wahlin", "heimstaden", "victoriahem", "stena", "rikshem", "sssb", "uppsala"]) assert.equal(isLiveSource(id), true);
  assert.equal(isLiveSource(undefined), false);
});

test("the websocket follows the page scheme", () => {
  assert.equal(liveSocketUrl("/api/live/ws", { protocol: "https:", host: "blixtbo.se" }), "wss://blixtbo.se/api/live/ws");
  assert.equal(liveSocketUrl("/api/live/ws", { protocol: "http:", host: "localhost:43123" }), "ws://localhost:43123/api/live/ws");
});

test("the remote window fits an iPad and a phone and stays inside the server limits", () => {
  assert.deepEqual(viewportFor(1600, 1200), { w: 1024, h: 720 });
  assert.deepEqual(viewportFor(100, 300), { w: 320, h: 380 });
  assert.equal(viewportFor(390, 800).w, 390);
});

test("an empty keyboard field with its invisible character removed means Backspace", () => {
  assert.deepEqual(readKeyboardInput(""), { text: "", backspace: true });
  assert.deepEqual(readKeyboardInput(`${SENTINEL}a`), { text: "a", backspace: false });
  assert.deepEqual(readKeyboardInput(`${SENTINEL}`), { text: "", backspace: false });
  assert.deepEqual(readKeyboardInput(`x${SENTINEL}`), { text: "x", backspace: false });
});

test("only navigation keys are sent as keys", () => {
  assert.equal(specialKey({ key: "Enter" }), "Enter");
  assert.equal(specialKey({ key: "Tab", shiftKey: true }), "Shift+Tab");
  assert.equal(specialKey({ key: "a" }), null);
  assert.equal(specialKey({ key: "Backspace" }), null);
  assert.equal(specialKey({ key: "v", metaKey: true }), null);
});

test("small movement is a tap, large movement is a scroll", () => {
  assert.equal(isTap(2, 3), true);
  assert.equal(isTap(0, 30), false);
});

test("events and closing reasons are read safely", () => {
  assert.equal(parseLiveEvent("nope"), null);
  assert.equal(parseLiveEvent('{"x":1}'), null);
  assert.equal(parseLiveEvent('{"t":"saving"}')?.t, "saving");
  assert.match(closedText("idle", "HomeQ"), /10 minuter/);
  assert.equal(inputModeFor("email"), "email");
  assert.equal(inputModeFor("password"), "text");
});
