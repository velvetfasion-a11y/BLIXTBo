import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteDoc, doc, getDoc, setDoc } from "firebase/firestore";

const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8088").split(":");
const testEnv = await initializeTestEnvironment({
  projectId: "blixtbo-rules",
  firestore: {
    rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"),
    host,
    port: Number(port),
  },
});

const alice = testEnv.authenticatedContext("alice");
const bob = testEnv.authenticatedContext("bob");

await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "config/landlords/sources/homeq"), {
    applicationLimit: 5,
    plusLimit: 10,
    plusPriceKr: 349,
    plusUrl: "https://www.homeq.se/plus",
  });
  await setDoc(doc(context.firestore(), "credentials/alice/landlords/homeq"), {
    secret_ciphertext: "already-encrypted",
  });
});

await assertSucceeds(setDoc(doc(alice.firestore(), "users/alice/swipes/blekinge"), { direction: "yes", listingId: "blekinge" }));
await assertSucceeds(setDoc(doc(alice.firestore(), "users/alice/applications/app-1"), { status: "skickad", listingId: "blekinge" }));
await assertSucceeds(setDoc(doc(alice.firestore(), "users/alice/customLandlords/exempel"), { name: "Exempelbyggen", kind: "byggbolag" }));
await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "users/alice/billing/entitlement"), { plan: "premium", status: "active" });
});
await assertSucceeds(getDoc(doc(alice.firestore(), "users/alice/billing/entitlement")));
await assertFails(setDoc(doc(alice.firestore(), "users/alice/billing/entitlement"), { plan: "premium" }));
await testEnv.withSecurityRulesDisabled(async (context) => {
  await setDoc(doc(context.firestore(), "users/alice/reviews/app-1"), { rating: 5, text: "Bra" });
});
await assertSucceeds(getDoc(doc(alice.firestore(), "users/alice/reviews/app-1")));
await assertFails(setDoc(doc(alice.firestore(), "users/alice/reviews/app-1"), { rating: 1 }));
await assertFails(getDoc(doc(bob.firestore(), "users/alice/reviews/app-1")));
await assertFails(setDoc(doc(bob.firestore(), "users/alice/customLandlords/exempel"), { name: "Inte din" }));
await assertFails(getDoc(doc(bob.firestore(), "users/alice/customLandlords/exempel")));
await assertFails(setDoc(doc(bob.firestore(), "users/alice/swipes/blekinge"), { direction: "no" }));
await assertFails(getDoc(doc(alice.firestore(), "credentials/alice/landlords/homeq")));
await assertFails(setDoc(doc(alice.firestore(), "credentials/alice/landlords/homeq"), { secret_ciphertext: "nope" }));
await assertFails(setDoc(doc(alice.firestore(), "config/landlords/sources/homeq"), { applicationLimit: 99 }));
await assertSucceeds(getDoc(doc(alice.firestore(), "config/landlords/sources/homeq")));
await assertFails(
  setDoc(doc(alice.firestore(), "users/alice/swipes/bankid"), { direction: "yes", autoStartToken: "secret" }),
);

// --- GB-55 hardening -------------------------------------------------------------------------
const google = { email: "a@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } };
const anna = testEnv.authenticatedContext("anna", google);
// The real app's profile write (pushState) and swipes succeed.
await assertSucceeds(
  setDoc(doc(anna.firestore(), "users/anna"), {
    email: "a@example.com", name: "Anna", method: "google",
    profile: { occupation: "Designer", monthlyIncome: 40000, documents: { contract: null } },
    filters: { areas: ["Södermalm"], maxRent: 15000 }, prefs: { status: true }, waiting: [], updatedAt: "2026-11-27T12:00:00Z",
  }, { merge: true }),
);
await assertSucceeds(getDoc(doc(anna.firestore(), "users/anna")));
await assertSucceeds(setDoc(doc(anna.firestore(), "users/anna/swipes/l-1"), { direction: "no", listingId: "l-1", at: "x" }, { merge: true }));
await assertSucceeds(setDoc(doc(anna.firestore(), "users/anna/queues/q-1"), { sourceId: "homeq", days: 3 }));
await assertSucceeds(deleteDoc(doc(anna.firestore(), "users/anna/swipes/l-1")));
// Swipes keep their shape.
await assertFails(setDoc(doc(anna.firestore(), "users/anna/swipes/l-2"), { direction: "maybe", listingId: "l-2" }));
await assertFails(setDoc(doc(anna.firestore(), "users/anna/swipes/l-3"), { direction: "yes", listingId: "x".repeat(301) }));
// Server-owned fields cannot be set or changed by the user.
await assertFails(setDoc(doc(anna.firestore(), "users/anna"), { plan: "premium" }, { merge: true }));
await assertFails(setDoc(doc(anna.firestore(), "users/anna"), { accountDeleted: false }, { merge: true }));
await assertFails(setDoc(doc(testEnv.authenticatedContext("ny", google).firestore(), "users/ny"), { role: "owner", name: "x" }));
// Bounded documents.
const many = Object.fromEntries(Array.from({ length: 61 }, (_, index) => [`f${index}`, index]));
await assertFails(setDoc(doc(anna.firestore(), "users/anna/applications/big"), many));
// Nobody else, and nobody signed out, can read or write Anna's data.
await assertFails(getDoc(doc(bob.firestore(), "users/anna")));
await assertFails(setDoc(doc(bob.firestore(), "users/anna"), { name: "Bob" }, { merge: true }));
const nobody = testEnv.unauthenticatedContext();
await assertFails(getDoc(doc(nobody.firestore(), "users/anna")));
await assertFails(getDoc(doc(nobody.firestore(), "config/landlords/sources/homeq")));
await assertFails(setDoc(doc(nobody.firestore(), "users/anna/swipes/l-9"), { direction: "yes", listingId: "l-9" }));
// Unconfirmed e-post accounts and anonymous sessions get nothing; confirmed e-post accounts work like Google.
const unconfirmed = testEnv.authenticatedContext("mail", { email: "m@example.com", email_verified: false, firebase: { sign_in_provider: "password" } });
await assertFails(setDoc(doc(unconfirmed.firestore(), "users/mail"), { name: "M" }));
await assertFails(getDoc(doc(unconfirmed.firestore(), "config/landlords/sources/homeq")));
const confirmed = testEnv.authenticatedContext("mail", { email: "m@example.com", email_verified: true, firebase: { sign_in_provider: "password" } });
await assertSucceeds(setDoc(doc(confirmed.firestore(), "users/mail"), { name: "M", method: "email" }));
await assertSucceeds(setDoc(doc(confirmed.firestore(), "users/mail/swipes/l-1"), { direction: "yes", listingId: "l-1" }));
const anon = testEnv.authenticatedContext("anon", { firebase: { sign_in_provider: "anonymous" } });
await assertFails(setDoc(doc(anon.firestore(), "users/anon"), { name: "A" }));
// Collections the app does not use are closed, including the old shop collections.
for (const path of ["products/p1", "content/c1", "orders/o1", "admins/anna", "users/anna/secret/x", "anything/else"]) {
  await assertFails(getDoc(doc(anna.firestore(), path)));
  await assertFails(setDoc(doc(anna.firestore(), path), { a: 1 }));
  await assertFails(getDoc(doc(nobody.firestore(), path)));
}

await testEnv.cleanup();
console.log("firestore rules ok");
