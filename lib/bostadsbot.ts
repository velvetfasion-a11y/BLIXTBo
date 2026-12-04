// GB-59bot Bostadsboten: catalog of official queues, draft text, and small helpers. Pure: no @/ runtime imports.
import type { Application, Filters, Listing, Profile, Source } from "@/lib/types";

export type BotNext = { kind: "renew" | "login" | "fee"; label: string; date: string; daysLeft: number };

export type BotQueue = {
  id: string;
  sourceId: string;
  name: string;
  url: string;
  points: number | null;
  queueDays: number | null;
  queueDaysEntered: boolean;
  since: string | null;
  renewBy: string | null;
  loginBy: string | null;
  feeDue: string | null;
  note: string;
  reminders: boolean;
  origin: string;
  connected: boolean;
  next: BotNext | null;
  state: "ok" | "soon" | "urgent" | "overdue" | "no_date";
};

export type BotDraft = {
  id: string;
  listingId: string;
  sourceId: string;
  address: string;
  url: string;
  message: string;
  status: "draft" | "sent_by_user" | "dismissed";
  createdAt: string | null;
  updatedAt: string | null;
};

export type BotOverview = {
  queues: BotQueue[];
  reminders: BotQueue[];
  drafts: BotDraft[];
  connected: string[];
  mailEnabled: boolean;
  autoApplySites: string[];
};

export type BotAccount = {
  id: string;
  name: string;
  connect: "live_window" | "oauth" | "none";
  autoApply: boolean;
  reason: string;
  granted: boolean;
  grantKind: string | null;
  grantedAt: string | null;
  loginStatus: string | null;
};

export type BotIntent = "queues" | "reminders" | "missing" | "matches" | "drafts" | "search" | "accounts" | "support" | "password" | "bankid" | "qasa" | "ai" | "unknown";

export type BotReply = {
  intent: BotIntent;
  reply: string;
  buttons: string[];
  patch: Partial<Pick<Filters, "maxRent" | "minFloor" | "roomsMin">> | null;
};

export const BOT_BUTTONS: Record<string, string> = {
  queues: "Mina köer",
  reminders: "Påminnelser",
  missing: "Köer jag saknar",
  matches: "Nya matchningar",
  drafts: "Ansökningsutkast",
  search: "Ändra sökning",
  accounts: "Kopplade konton",
  support: "Prata med support",
};

export const BOT_GREETING =
  "Hej! Jag är Bostadsboten. Jag håller koll på dina köer och påminner dig innan något går ut, visar köer du saknar, nya bostäder som matchar och skriver ansökningsutkast som du skickar själv. Jag ser aldrig dina lösenord.";

export type CatalogQueue = {
  id: string;
  name: string;
  region: string;
  kind: string;
  /** The queue's own official registration page. */
  signupUrl: string;
  /** Where the person logs in to renew or check points. */
  loginUrl: string;
  bankId: boolean;
  /** Qasa has no queue: a profile only. */
  hasQueue: boolean;
  note: string;
};

/** Official pages only. Same URLs as the landlord list in lib/data.ts. */
export const QUEUE_CATALOG: CatalogQueue[] = [
  {
    id: "bostadsformedlingen",
    name: "Bostadsförmedlingen",
    region: "Stockholm",
    kind: "Kommunal kö",
    signupUrl: "https://bostad.stockholm.se/minasidor/login/registrera/valj/",
    loginUrl: "https://bostad.stockholm.se/minasidor/login/",
    bankId: true,
    hasQueue: true,
    note: "Stockholms stora kö. Kötiden räknas från dagen du går med, och kön har en årsavgift.",
  },
  {
    id: "sssb",
    name: "SSSB",
    region: "Stockholm",
    kind: "Studentkö",
    signupUrl: "https://minasidor.sssb.se/login/registrering/registrering-kontakt/",
    loginUrl: "https://minasidor.sssb.se/login/",
    bankId: false,
    hasQueue: true,
    note: "Studentbostäder i Stockholm. Köpoäng samlas per dag.",
  },
  {
    id: "wahlin",
    name: "Wåhlin Fastigheter",
    region: "Stockholm",
    kind: "Hyresvärd",
    signupUrl: "https://minasidor.wahlinfastigheter.se/mina-sidor/registrering-sokande",
    loginUrl: "https://minasidor.wahlinfastigheter.se/mina-sidor/logga-in",
    bankId: false,
    hasQueue: true,
    note: "Egen kö hos hyresvärden.",
  },
  {
    id: "homeq",
    name: "HomeQ",
    region: "Hela Sverige",
    kind: "Hyresplattform",
    signupUrl: "https://www.homeq.se/login",
    loginUrl: "https://www.homeq.se/login",
    bankId: false,
    hasQueue: true,
    note: "Ett konto för många hyresvärdar. Kontot skapas på HomeQ:s inloggningssida.",
  },
  {
    id: "heimstaden",
    name: "Heimstaden",
    region: "Hela Sverige",
    kind: "Hyresvärd",
    signupUrl: "https://mitt.heimstaden.com/mina-sidor/registrering-sokande",
    loginUrl: "https://mitt.heimstaden.com/Account/Login",
    bankId: false,
    hasQueue: true,
    note: "Egen kö hos hyresvärden.",
  },
  {
    id: "victoriahem",
    name: "Victoriahem",
    region: "Hela Sverige",
    kind: "Hyresvärd",
    signupUrl: "https://minasidor.victoriahem.se/mina-sidor/registrera-dig",
    loginUrl: "https://minasidor.victoriahem.se/Account/Login",
    bankId: false,
    hasQueue: true,
    note: "Egen kö hos hyresvärden.",
  },
  {
    id: "rikshem",
    name: "Rikshem",
    region: "Hela Sverige",
    kind: "Hyresvärd",
    signupUrl: "https://minasidor.rikshem.se/mina-sidor/registrera-dig",
    loginUrl: "https://minasidor.rikshem.se/mina-sidor/logga-in/",
    bankId: false,
    hasQueue: true,
    note: "Egen kö hos hyresvärden.",
  },
  {
    id: "stena",
    name: "Stena Fastigheter",
    region: "Hela Sverige",
    kind: "Hyresvärd",
    signupUrl: "https://minasidor.stenafastigheter.se/login/",
    loginUrl: "https://minasidor.stenafastigheter.se/login/",
    bankId: false,
    hasQueue: true,
    note: "Konto skapas på inloggningssidan.",
  },
  {
    id: "wallenstam",
    name: "Wallenstam",
    region: "Göteborg och Stockholm",
    kind: "Hyresvärd",
    signupUrl: "https://www.wallenstam.se/sv/mina-sidor/registrering/",
    loginUrl: "https://www.wallenstam.se/sv/mina-sidor/registrering/",
    bankId: false,
    hasQueue: true,
    note: "Egen kö hos hyresvärden.",
  },
  {
    id: "uppsala",
    name: "Bostadsförmedlingen i Uppsala",
    region: "Uppsala",
    kind: "Kommunal kö",
    signupUrl: "https://www.bostad.uppsala.se/mypages/app/registrationselection",
    loginUrl: "https://www.bostad.uppsala.se/mypages/app/login",
    bankId: false,
    hasQueue: true,
    note: "Uppsalas kommunala kö.",
  },
  {
    id: "boplats",
    name: "Boplats Göteborg",
    region: "Göteborg",
    kind: "Kommunal kö",
    signupUrl: "https://boplats.se/registrera/valj",
    loginUrl: "https://boplats.se/",
    bankId: true,
    hasQueue: true,
    note: "Göteborgs bostadskö.",
  },
  {
    id: "boplatssyd",
    name: "Boplats Syd",
    region: "Malmö",
    kind: "Kommunal kö",
    signupUrl: "https://www.boplatssyd.se/mypages/app/registrationselection",
    loginUrl: "https://www.boplatssyd.se/",
    bankId: true,
    hasQueue: true,
    note: "Malmö och sydvästra Skåne.",
  },
  {
    id: "qasa",
    name: "Qasa",
    region: "Hela Sverige",
    kind: "Hyresplattform",
    signupUrl: "https://qasa.com/se/sv/login",
    loginUrl: "https://qasa.com/se/sv/login",
    bankId: false,
    hasQueue: false,
    note: "Ingen kö, bara en profil. Du skriver själv till hyresvärden.",
  },
];

export function catalogEntry(id: string) {
  return QUEUE_CATALOG.find((item) => item.id === id) ?? null;
}

/** Queues the person does not stand in yet, their own region first. */
export function missingQueues(have: string[], region = "Stockholm"): CatalogQueue[] {
  const owned = new Set(have);
  const wanted = region.trim().toLowerCase();
  const score = (item: CatalogQueue) => (wanted && item.region.toLowerCase().includes(wanted) ? 0 : item.region === "Hela Sverige" ? 1 : 2);
  return QUEUE_CATALOG.filter((item) => !owned.has(item.id)).sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name, "sv"));
}

/** New listings that pass the person's own search, not yet applied for or skipped. Newest first. */
export function botMatches(input: {
  listings: Listing[];
  applications: Pick<Application, "listingId">[];
  dismissed: string[];
  passes: (listing: Listing) => boolean;
  limit?: number;
}): Listing[] {
  const applied = new Set(input.applications.map((item) => item.listingId));
  const skipped = new Set(input.dismissed);
  return input.listings
    .filter((listing) => listing.active && !applied.has(listing.id) && !skipped.has(listing.id) && input.passes(listing))
    .sort((a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || ""))
    .slice(0, input.limit ?? 5);
}

export function listingUrl(listing: Pick<Listing, "listingUrl" | "applyUrl">): string {
  const url = listing.applyUrl || listing.listingUrl || "";
  return url.startsWith("https://") ? url : "";
}

/** A first draft the person edits and sends themselves. Never sent by Blixtbo. */
export function composeDraft(listing: Pick<Listing, "address" | "area" | "rooms" | "sqm" | "rent" | "moveIn">, person: { name: string; email: string }, profile: Pick<Profile, "letter" | "occupation" | "employer" | "adults" | "children" | "phone">): string {
  const size = [listing.rooms ? `${listing.rooms} rok` : "", listing.sqm ? `${listing.sqm} m²` : "", listing.rent ? `${new Intl.NumberFormat("sv-SE").format(listing.rent)} kr/mån` : ""].filter(Boolean).join(", ");
  const place = [listing.address, listing.area].filter(Boolean).join(", ");
  const household = profile.adults > 1 || profile.children > 0
    ? `Vi är ${profile.adults} vuxna${profile.children ? ` och ${profile.children} barn` : ""}.`
    : "Jag bor ensam.";
  const work = profile.occupation ? `Jag arbetar som ${profile.occupation.toLowerCase()}${profile.employer ? ` på ${profile.employer}` : ""}.` : "";
  const letter = profile.letter.trim();
  const lines = [
    "Hej!",
    "",
    `Jag är intresserad av lägenheten på ${place}${size ? ` (${size})` : ""}${listing.moveIn ? ` med inflyttning ${listing.moveIn}` : ""}.`,
    "",
    letter || [work, household, "Jag är skötsam, betalar alltid i tid och tar väl hand om hemmet."].filter(Boolean).join(" "),
    "",
    "Jag kommer gärna på visning och skickar de underlag ni behöver.",
    "",
    "Vänliga hälsningar,",
    person.name || "",
    [profile.phone, person.email].filter(Boolean).join(" · "),
  ];
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function daysText(days: number) {
  if (days < 0) return `${Math.abs(days)} ${Math.abs(days) === 1 ? "dag" : "dagar"} sedan`;
  if (days === 0) return "idag";
  if (days === 1) return "imorgon";
  return `om ${days} dagar`;
}

export function sourceName(sources: Pick<Source, "id" | "name">[], id: string) {
  return sources.find((item) => item.id === id)?.name ?? catalogEntry(id)?.name ?? id;
}
