import type { User as FirebaseUser, UserCredential } from "firebase/auth";
import { accountFromProvider, providerMethod, rememberProviderName } from "@/lib/firebase/auth";
import type { User } from "@/lib/types";

type Method = "google" | "apple" | "email";

/** The two store actions sign-in needs. */
export type SignInStore = {
  signIn: (input: { name: string; email: string; method: User["method"] }) => void;
  attachGoogle: (uid: string) => Promise<void>;
};

export type SignInOutcome = { ok: true } | { ok: false; message: string; verify?: string };

const SLOW_MS = 8000;
const inflight = new Map<string, Promise<SignInOutcome>>();

/** Method and account for a user that Firebase restored without a credential (no popup or redirect result). */
export function methodFromUser(user: FirebaseUser): Method | null {
  const ids = user.providerData.map((item) => item.providerId);
  if (ids.includes("apple.com") && !ids.includes("google.com")) return "apple";
  if (ids.includes("google.com")) return "google";
  if (ids.includes("password")) return "email";
  return null;
}

function accountFromUser(user: FirebaseUser, method: Method) {
  const providerId = method === "apple" ? "apple.com" : method === "email" ? "password" : "google.com";
  const info = user.providerData.find((item) => item.providerId === providerId);
  const name = (user.displayName || info?.displayName || "").trim();
  const email = (user.email || info?.email || user.providerData.find((item) => item.email)?.email || "").trim();
  return { name, email };
}

function withTimeout<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(undefined), ms);
    task.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        window.clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/**
 * Shared by the popup, the redirect result and the restored Firebase session. Calls for the same
 * uid share one run, so two code paths never sign the same person in twice. Slow cloud sync or the
 * API link never keeps the caller from moving on to the guide.
 */
export function completeSignIn(
  store: SignInStore,
  input: { credential?: UserCredential; user?: FirebaseUser; method?: Method | null },
): Promise<SignInOutcome> {
  const user = input.credential?.user ?? input.user;
  if (!user) return Promise.resolve({ ok: false, message: "Det gick inte att logga in. Försök igen." });
  const running = inflight.get(user.uid);
  if (running) return running;
  const task = run(store, user, input).finally(() => {
    inflight.delete(user.uid);
  });
  inflight.set(user.uid, task);
  return task;
}

async function run(
  store: SignInStore,
  user: FirebaseUser,
  input: { credential?: UserCredential; method?: Method | null },
): Promise<SignInOutcome> {
  const method: Method | null =
    input.method === "email"
      ? "email"
      : input.credential
        ? providerMethod(input.credential, input.method ?? null)
        : (input.method ?? methodFromUser(user));
  if (!method) return { ok: false, message: "Det gick inte att logga in. Försök igen." };
  // GB-54: an e-post account is used only after its address is confirmed (the API refuses it before that).
  if (method === "email" && !user.emailVerified) {
    return { ok: false, message: "", verify: user.email || "" };
  }
  const account = input.credential && method !== "email" ? accountFromProvider(input.credential, method) : accountFromUser(user, method);
  if (!account.email.includes("@")) {
    const { signOutGoogle } = await import("@/lib/firebase/auth");
    await signOutGoogle().catch(() => undefined);
    return { ok: false, message: method === "apple" ? "Apple-kontot har ingen e-postadress." : "Google-kontot har ingen e-postadress." };
  }
  const fallback = account.email.split("@")[0]?.replace(/[._-]/g, " ").trim() || "Ny användare";
  if (method === "apple" && account.name && input.credential) {
    await rememberProviderName(input.credential, account.name).catch((caught) => console.error(caught));
  }
  store.signIn({ name: account.name || fallback, email: account.email, method });
  const link = (async () => {
    await store.attachGoogle(user.uid);
    const token = await user.getIdToken();
    const api = process.env.NEXT_PUBLIC_API_URL;
    if (api) {
      await fetch(`${api.replace(/\/$/, "")}/auth/firebase`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ idToken: token }),
      }).catch(() => undefined);
    }
  })();
  link.catch((caught) => console.error(caught));
  await withTimeout(link, SLOW_MS);
  return { ok: true };
}
