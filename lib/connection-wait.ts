import type { Connection, Source } from "./types";

/** GB-64: what a connection that waits for the person means, in plain Swedish. */
const REASONS: Record<string, string> = {
  password_changed: "Lösenordet stämmer inte längre. Skriv in det en gång till.",
  account_exists: "Det finns redan ett konto med din e-post. Logga in med lösenordet du har där.",
  site_changed: "Hyresvärden har ändrat sin sida. Logga in igen så provar vi på nytt.",
  captcha: "Hyresvärden visar en kontroll som bara du kan göra. Logga in själv och försök igen.",
  needs_bankid: "Godkänn med BankID hos hyresvärden på din egen telefon.",
  session_expired: "Inloggningen hos hyresvärden har gått ut. Logga in en gång till.",
  rate_limited: "Hyresvärden vill att vi väntar. Försök igen om en stund.",
  weak_password: "Lösenordet är för svagt för hyresvärden. Välj ett längre.",
};

export function waitingReason(code: string | undefined | null, status: Connection["status"]): string {
  if (code && REASONS[code]) return REASONS[code];
  if (status === "needs_bankid") return REASONS.needs_bankid;
  return "Blixtbo väntar på att du loggar in hos hyresvärden. Utan det skickas ingen ansökan dit.";
}

export type WaitingConnection = { sourceId: string; name: string; reason: string; bankid: boolean };

/** Connections that need the person, newest rule first: needs_user and needs_bankid only. */
export function waitingConnections(connections: Record<string, Connection | undefined>, sources: Pick<Source, "id" | "name">[]): WaitingConnection[] {
  const found: WaitingConnection[] = [];
  for (const source of sources) {
    const link = connections[source.id];
    if (!link || (link.status !== "needs_user" && link.status !== "needs_bankid")) continue;
    found.push({ sourceId: source.id, name: source.name, reason: waitingReason(link.detail, link.status), bankid: link.status === "needs_bankid" });
  }
  return found;
}
