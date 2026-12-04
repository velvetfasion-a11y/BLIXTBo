import {
  createUserWithEmailAndPassword,
  reload,
  sendEmailVerification,
  signInWithEmailAndPassword,
  type User as FirebaseUser,
  type UserCredential,
} from "firebase/auth";
import { apiBase, apiFetch } from "@/lib/api";
import { firebaseAuth, firebaseConfigured } from "@/lib/firebase/client";

/**
 * GB-54: real Firebase e-post/lösenord.
 * GB-58: the reset and verification mails are sent by our own server from support@blixtbo.se (Zoho),
 * with links to /auth/action. Firebase's own sender is only a fallback when our server cannot send
 * the verification mail.
 */

const CONTINUE_URL = "https://blixtbo.se/?bekraftad=1";

function auth() {
  if (!firebaseConfigured()) throw Object.assign(new Error("Firebase är inte konfigurerat."), { code: "auth/operation-not-allowed" });
  const instance = firebaseAuth();
  instance.languageCode = "sv";
  return instance;
}

function settings() {
  return typeof window !== "undefined" && window.location.hostname === "blixtbo.se" ? { url: CONTINUE_URL } : undefined;
}

export async function signUpWithEmail(email: string, password: string): Promise<UserCredential> {
  const credential = await createUserWithEmailAndPassword(auth(), email.trim(), password);
  await sendVerificationMail(credential.user).catch((caught) => console.error(caught));
  return credential;
}

export function signInWithEmail(email: string, password: string): Promise<UserCredential> {
  return signInWithEmailAndPassword(auth(), email.trim(), password);
}

/** Always resolves for a well-formed address, whether or not an account exists (the server answers the same). */
export async function sendReset(email: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}/auth/password-reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim() }),
    });
  } catch {
    throw Object.assign(new Error("network"), { code: "auth/network-request-failed" });
  }
  if (response.ok) return;
  if (response.status === 429) throw Object.assign(new Error("rate"), { code: "auth/too-many-requests" });
  if (response.status === 400) throw Object.assign(new Error("email"), { code: "auth/invalid-email" });
  throw Object.assign(new Error("server"), { code: "auth/internal-error" });
}

async function sendVerificationMail(user: FirebaseUser): Promise<void> {
  const { response } = await apiFetch("/auth/verify-email", { method: "POST" }).catch(() => ({ response: null }));
  if (response?.ok) return;
  if (response?.status === 429) throw Object.assign(new Error("rate"), { code: "auth/too-many-requests" });
  // Our mail server could not send it: fall back to Firebase's own mail so the person is not left waiting.
  await sendEmailVerification(user, settings());
}

export function resendVerification(): Promise<void> {
  const user = auth().currentUser;
  if (!user) return Promise.reject(Object.assign(new Error("no user"), { code: "auth/requires-recent-login" }));
  return sendVerificationMail(user);
}

/** Re-read the user after they clicked the link; refresh the ID token so the backend sees email_verified. */
export async function refreshVerified(user?: FirebaseUser | null): Promise<FirebaseUser | null> {
  const current = user ?? auth().currentUser;
  if (!current) return null;
  await reload(current);
  if (!current.emailVerified) return null;
  await current.getIdToken(true);
  return current;
}

export function isPasswordUser(user: FirebaseUser) {
  const ids = user.providerData.map((item) => item.providerId);
  return ids.includes("password") && !ids.includes("google.com") && !ids.includes("apple.com");
}
