// GB-57: helpers for the live login sheet. Pure functions so they can be tested without a browser.

/** Landlords where the user logs in (or signs up) on the landlord's own page inside Blixtbo. */
export const LIVE_SOURCES = ["homeq", "wahlin", "heimstaden", "victoriahem", "hembla", "stena", "rikshem", "sssb", "uppsala"] as const;

/** Landlords where our server must never hold the login: BankID only. They use the Blixtbo app on the user's own device. */
export const APP_ONLY_SOURCES = ["bostadsformedlingen", "boplats", "boplatssyd"] as const;

export function isLiveSource(id: string | undefined | null): boolean {
  return Boolean(id && (LIVE_SOURCES as readonly string[]).includes(id));
}

export function isAppOnlySource(id: string | undefined | null): boolean {
  return Boolean(id && (APP_ONLY_SOURCES as readonly string[]).includes(id));
}

/** The websocket address for the stream. `base` is the API base ("/api"), `loc` the page location. */
export function liveSocketUrl(wsPath: string, loc: { protocol: string; host: string }): string {
  const scheme = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${loc.host}${wsPath.startsWith("/") ? wsPath : `/${wsPath}`}`;
}

/** Size of the remote window: as wide as the sheet allows, never wider than the server accepts. */
export function viewportFor(containerWidth: number, windowHeight: number): { w: number; h: number } {
  const w = Math.round(Math.min(1024, Math.max(320, containerWidth)));
  const h = Math.round(Math.min(820, Math.max(380, windowHeight * 0.6)));
  return { w, h };
}

export const SENTINEL = "\u200b";

/** The hidden keyboard field always holds one invisible character, so Backspace on an empty field still raises an input event. */
export function readKeyboardInput(value: string): { text: string; backspace: boolean } {
  if (!value.includes(SENTINEL)) return { text: value.replaceAll(SENTINEL, ""), backspace: value.length === 0 };
  return { text: value.replaceAll(SENTINEL, ""), backspace: false };
}

const SPECIAL_KEYS = new Set(["Enter", "Tab", "Escape", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/** Keys that are sent as keys. Letters, digits and Backspace arrive through the input event instead. */
export function specialKey(event: { key: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }): string | null {
  if (event.metaKey || event.ctrlKey) return null;
  if (event.key === "Tab" && event.shiftKey) return "Shift+Tab";
  return SPECIAL_KEYS.has(event.key) ? event.key : null;
}

/** A tap or a drag. Under 8 px of movement is a tap. */
export function isTap(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < 8;
}

export type LiveEvent =
  | { t: "ready"; w: number; h: number; site: string }
  | { t: "url"; url: string; host: string }
  | { t: "focus"; editable: boolean; type: string }
  | { t: "notice"; code: string; text: string }
  | { t: "prefilled"; count: number }
  | { t: "saving" }
  | { t: "captured"; job_id: string }
  | { t: "closed"; reason: string }
  | { t: "error"; code: string; text: string };

export function parseLiveEvent(raw: string): LiveEvent | null {
  try {
    const data = JSON.parse(raw) as { t?: unknown };
    return data && typeof data.t === "string" ? (data as LiveEvent) : null;
  } catch {
    return null;
  }
}

export function closedText(reason: string, name: string): string {
  if (reason === "idle") return `Fönstret stängdes efter 10 minuter utan aktivitet. Inget är kopplat. Öppna ${name} igen.`;
  if (reason === "max") return `Fönstret stängdes efter 30 minuter. Inget är kopplat. Öppna ${name} igen.`;
  if (reason === "replaced") return "Du öppnade fönstret på en annan enhet. Det här har stängts.";
  return `Fönstret mot ${name} är stängt. Inget är kopplat.`;
}

export function inputModeFor(type: string): "text" | "email" | "tel" | "numeric" | "url" {
  if (type === "email") return "email";
  if (type === "tel") return "tel";
  if (type === "number") return "numeric";
  if (type === "url") return "url";
  return "text";
}
