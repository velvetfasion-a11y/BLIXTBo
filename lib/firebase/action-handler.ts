/** GB-59: pure helpers for the custom Firebase email action page (/auth/action). Unit tested. */

export type ActionMode = "resetPassword" | "verifyEmail" | "recoverEmail";

export type ParsedAction = {
  mode: ActionMode | null;
  oobCode: string;
  continueUrl: string | null;
};

const MODES: ActionMode[] = ["resetPassword", "verifyEmail", "recoverEmail"];
const HOSTS = new Set(["blixtbo.se", "www.blixtbo.se"]);

/** Only send people on to blixtbo.se (https) or a path on this site; never to an arbitrary address. */
export function safeContinueUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("\\")) return raw;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && HOSTS.has(url.hostname) && !url.username && !url.password) {
      return `${url.pathname}${url.search}${url.hash}` || "/";
    }
  } catch {
    // not a URL
  }
  return null;
}

export function parseAction(search: string): ParsedAction {
  const params = new URLSearchParams(search);
  const mode = params.get("mode");
  return {
    mode: MODES.includes(mode as ActionMode) ? (mode as ActionMode) : null,
    oobCode: params.get("oobCode") ?? "",
    continueUrl: safeContinueUrl(params.get("continueUrl")),
  };
}

export function actionErrorMessage(error: unknown, mode: ActionMode | null): string {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  switch (code) {
    case "auth/expired-action-code":
      return "Länken har gått ut. Be om en ny så skickar vi en färsk.";
    case "auth/invalid-action-code":
      return mode === "verifyEmail"
        ? "Länken fungerar inte längre. Den kan redan ha använts. Försök logga in, eller be om en ny bekräftelse."
        : "Länken fungerar inte längre. Den kan redan ha använts. Be om en ny så skickar vi en färsk.";
    case "auth/user-disabled":
      return "Kontot är avstängt. Kontakta support@blixtbo.se.";
    case "auth/user-not-found":
      return "Vi hittar inget konto för länken. Be om en ny.";
    case "auth/weak-password":
      return "Lösenordet är för svagt. Använd minst 8 tecken, gärna med siffror och tecken.";
    case "auth/network-request-failed":
      return "Ingen kontakt med servern. Kontrollera uppkopplingen och försök igen.";
    default:
      return "Något gick fel. Försök igen, eller be om en ny länk.";
  }
}

export function newPasswordProblem(value: string, confirm: string): string {
  if (value.length < 8) return "Minst 8 tecken.";
  if (value !== confirm) return "Lösenorden är inte likadana.";
  return "";
}
