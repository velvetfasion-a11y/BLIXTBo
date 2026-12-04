"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, useState } from "react";
import { canAutoApply } from "@/lib/billing";
import { SOURCE_SEED, createDemo, createFreshUser, createLoggedOut, isSeedListing, queueForSource, segmentMatches, welcomeNotice } from "@/lib/data";
import { sendConfirmation } from "@/lib/landlord-api";

type LandlordCloud = typeof import("@/lib/landlord-cloud");

let landlordCloud: LandlordCloud | null = null;
let landlordCloudTask: Promise<LandlordCloud> | null = null;

function loadLandlordCloud() {
  landlordCloudTask ??= import("@/lib/landlord-cloud").then((mod) => {
    landlordCloud = mod;
    return mod;
  });
  return landlordCloudTask;
}
import type { CloudState } from "@/lib/firebase/repository";
import { cloudUid, setCloudSession } from "@/lib/firebase/session";
import { applicationLimit, atApplicationLimit, isActiveApplication } from "@/lib/limits";
import { clearedFilters, filtersToQuery, homeLanOf } from "@/lib/listing-filters";
import { fetchGeo } from "@/lib/listing-api";
import { getNearMe } from "@/lib/near-me";
import { completeness, queueAlert } from "@/lib/profile";
import type { AccountStep, AppStatus, Billing, Connection, CustomLandlord, Filters, Listing, Notice, Persisted, Prefs, Profile, Push, QasaNote, SavedFilter, Source, User } from "@/lib/types";
import { hasOpenDelivery, mergeDeliveries, type DeliveryRow } from "@/lib/delivery";

function remotePhotos(row: Record<string, unknown>): string[] {
  const raw = row.photos;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map(String).filter((src) => src.startsWith("https://"));
}

function publishedAgeMinutes(publishedAt: string, now = Date.now()) {
  if (!publishedAt) return Number.MAX_SAFE_INTEGER;
  const stamp = publishedAt.length === 10 ? `${publishedAt}T12:00:00` : publishedAt;
  const at = new Date(stamp).getTime();
  if (Number.isNaN(at)) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.round((now - at) / 60000));
}

function remoteListing(row: Record<string, unknown>): Listing {
  const rent = Number(row.rent) || 0;
  // GB-62: the API always sends `floor` (0 when unknown), so its floorKnown flag decides.
  const floorKnown = typeof row.floorKnown === "boolean" ? row.floorKnown : row.floor !== undefined && row.floor !== null && row.floor !== "";
  const floor = floorKnown ? Number(row.floor) || 0 : 0;
  const publishedAt = typeof row.publishedAt === "string" ? row.publishedAt.trim() : "";
  const deadlineAt = typeof row.deadlineAt === "string" && row.deadlineAt.trim() ? row.deadlineAt.trim() : null;
  return {
    id: String(row.id),
    address: String(row.address || "Bostad"),
    area: String(row.area || ""),
    city: String(row.city || ""),
    rent,
    sqm: Number(row.sqm) || 0,
    rooms: Number(row.rooms) || 0,
    floor,
    floors: Number(row.floors) || 0,
    floorKnown,
    moveIn: String(row.moveIn || ""),
    ageMinutes: publishedAgeMinutes(publishedAt),
    deadlineHours: null,
    publishedAt,
    deadlineAt,
    queueName: String(row.queueName || ""),
    firstCome: Boolean(row.firstCome),
    sourceId: String(row.sourceId || ""),
    photos: remotePhotos(row),
    title: String(row.title || row.address || "Bostad"),
    description: String(row.description || ""),
    near: String(row.near || ""),
    features: Array.isArray(row.features) ? row.features.map(String).filter(Boolean) : [],
    requires: ["contract", "payslips", "letter"],
    incomeMultiple: 3,
    active: true,
    sourceName: String(row.sourceName || ""),
    externalId: String(row.externalId || ""),
    listingUrl: String(row.url || ""),
    bindingApply: Boolean(row.bindingApply),
    messageApply: Boolean(row.messageApply),
    objectAdId: String(row.objectAdId || ""),
    lagenhetId: String(row.lagenhetId || ""),
    annonsId: String(row.annonsId || ""),
    refid: String(row.refid || ""),
    qasaId: String(row.qasaId || ""),
    lat: typeof row.lat === "number" ? row.lat : null,
    lon: typeof row.lon === "number" ? row.lon : null,
    distanceKm: typeof row.distanceKm === "number" ? row.distanceKm : null,
    rentMax: Number(row.rentMax) || 0,
    sqmMax: Number(row.sqmMax) || 0,
    publishedEstimated: Boolean(row.publishedEstimated),
    manualApply: Boolean(row.manualApply),
    applyUrl: row.manualApply ? String(row.url || "") : undefined,
    centreName: String(row.centreName || ""),
    distanceMeKm: typeof row.distanceMeKm === "number" ? row.distanceMeKm : null,
    kommun: String(row.kommun || ""),
    kommunCode: String(row.kommunCode || ""),
    lan: String(row.lan || ""),
    lanCode: String(row.lanCode || ""),
    special: Array.isArray(row.special) ? (row.special.map(String) as Listing["special"]) : [],
    amenities: Array.isArray(row.amenities) ? (row.amenities.map(String) as Listing["amenities"]) : [],
    contract: (String(row.contract || "") as Listing["contract"]),
    queueType: (String(row.queueType || "") as Listing["queueType"]),
    queueLabel: String(row.queueLabel || ""),
    alsoAt: Array.isArray(row.alsoAt)
      ? (row.alsoAt as Record<string, unknown>[]).map((item) => ({ sourceId: String(item.sourceId || ""), sourceName: String(item.sourceName || ""), url: String(item.url || "") })).filter((item) => item.sourceName)
      : undefined,
  };
}

function keepCustomListings(current: Persisted, remote: Listing[]) {
  const custom = new Set(current.customLandlords.filter((item) => item.confirmed).map((item) => item.id));
  const remoteIds = new Set(remote.map((item) => item.id));
  // A stricter filter must not make a listing vanish from Koll: keep the ones an application or a waiting spot points at.
  const referenced = new Set([...current.applications.map((item) => item.listingId), ...current.waiting.map((item) => item.listingId)]);
  return [
    ...remote,
    ...current.listings.filter((item) => !isSeedListing(item) && !remoteIds.has(item.id) && (custom.has(item.sourceId) || referenced.has(item.id))),
  ];
}

const KEY = "blixtbo-v1";
// GB-64: the feed is paged (page by page, in parallel after the first); nothing is cut off any more.
const LISTING_PAGE = 1000;
const LISTING_MAX_PAGES = 10;
const applyInFlight = new Map<string, Promise<unknown>>();
const SERVER_STATE = createLoggedOut(0);
const EMPTY_STATE = createLoggedOut(0);

let cache: { raw: string; value: Persisted } | null = null;

function subscribe(callback: () => void) {
  window.addEventListener("blixtbo-change", callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("blixtbo-change", callback);
    window.removeEventListener("storage", callback);
  };
}

// GB-53b: what a landlord supports (create, links, flags) always comes from the current code, not an old saved copy.
// Limits an admin changed stay as saved.
function freshSources(saved: Source[] | undefined): Source[] {
  if (!Array.isArray(saved)) return saved as unknown as Source[];
  return saved.map((source) => {
    const seed = SOURCE_SEED.find((item) => item.id === source.id);
    if (!seed) return source;
    const { applicationLimit: _a, plusLimit: _b, plusPriceKr: _c, plusUrl: _d, ...facts } = seed;
    void _a; void _b; void _c; void _d;
    return { ...source, ...facts };
  });
}

function getSnapshot(): Persisted {
  const raw = localStorage.getItem(KEY) ?? "";
  if (cache && cache.raw === raw) return cache.value;
  if (!raw) {
    cache = { raw: "", value: EMPTY_STATE };
    return EMPTY_STATE;
  }
  try {
    const parsed = JSON.parse(raw) as Persisted;
    if (parsed.version !== 1 || !Array.isArray(parsed.listings)) throw new Error("bad");
    const value = {
      ...parsed,
      waiting: parsed.waiting ?? [],
      qasaNotes: parsed.qasaNotes ?? {},
      customLandlords: parsed.customLandlords ?? [],
      billing: parsed.billing ?? { plan: "free", status: "free", usedAutoApplies: 0 },
      sources: freshSources(parsed.sources),
      listings: parsed.user?.demo ? parsed.listings : parsed.listings.filter((item) => !isSeedListing(item)),
    };
    cache = { raw, value };
    return value;
  } catch {
    cache = { raw: "", value: EMPTY_STATE };
    return EMPTY_STATE;
  }
}

function getServerSnapshot() {
  return SERVER_STATE;
}

function latest() {
  return cache?.value && cache.value !== SERVER_STATE ? cache.value : getSnapshot();
}

function slotNotice(current: Persisted, sourceId: string): Notice | null {
  const source = current.sources.find((item) => item.id === sourceId);
  if (!source || applicationLimit(source) == null) return null;
  if (atApplicationLimit(current.sources, current.applications, current.listings, sourceId)) return null;
  const waiting = current.waiting.find((item) => item.sourceId === sourceId);
  if (!waiting) return null;
  const listing = current.listings.find((item) => item.id === waiting.listingId);
  if (!listing) return null;
  return {
    id: `n-slot-${sourceId}-${Date.now()}`,
    kind: "system",
    title: `En plats har öppnats hos ${source.name}`,
    body: `${listing.address} ligger i Väntar på plats. Du kan söka den nu.`,
    at: new Date().toISOString(),
    read: false,
    href: `/bostad?id=${listing.id}`,
  };
}

/** GB-62: with every listing in the feed the saved copy can outgrow localStorage. Keep everything an
 * application or a waiting spot points at, plus the first listings in feed order; the full list stays in memory. */
const SAVED_LISTINGS = 600;

function trimmedForStorage(next: Persisted): Persisted {
  const keep = new Set([...next.applications.map((item) => item.listingId), ...next.waiting.map((item) => item.listingId)]);
  const listings = next.listings.filter((item, index) => index < SAVED_LISTINGS || keep.has(item.id));
  return { ...next, listings };
}

function commit(next: Persisted) {
  const raw = JSON.stringify(next);
  try {
    localStorage.setItem(KEY, raw);
    cache = { raw, value: next };
  } catch {
    try {
      const smaller = JSON.stringify(trimmedForStorage(next));
      localStorage.setItem(KEY, smaller);
      cache = { raw: smaller, value: next };
    } catch {
      cache = { raw: localStorage.getItem(KEY) ?? "", value: next };
    }
  }
  window.dispatchEvent(new Event("blixtbo-change"));
  void import("@/lib/firebase/sync").then(({ scheduleCloudSync }) => scheduleCloudSync(next));
}

function signOutFirebase() {
  void import("@/lib/firebase/auth").then(({ signOutGoogle }) => signOutGoogle());
}

type Undo =
  | { kind: "skip"; listingId: string; applicationId: string }
  | { kind: "apply"; listingId: string; applicationId: string }
  | null;

type Store = Persisted & {
  ready: boolean;
  toast: string | null;
  canUndo: boolean;
  dismissToast: () => void;
  undo: () => void;
  signInDemo: () => void;
  signIn: (input: { name: string; email: string; method: User["method"] }) => void;
  attachGoogle: (uid: string) => Promise<void>;
  logout: () => void;
  reset: () => void;
  updateProfile: (patch: Partial<Profile>) => void;
  setDocument: (key: keyof Profile["documents"], file: Profile["documents"]["contract"]) => void;
  setFilters: (patch: Partial<Filters>) => void;
  toggleArea: (area: string) => void;
  setCityAreas: (areas: string[], on: boolean) => void;
  clearFilters: () => void;
  /** Replace all filters at once (the filter sheet's "Visa"). */
  applyFilters: (filters: Filters) => void;
  saveFilterSet: (name: string, filters: Filters) => void;
  deleteFilterSet: (id: string) => void;
  hideSource: (sourceId: string) => void;
  showSource: (sourceId: string) => void;
  skip: (listingId: string) => void;
  /** GB-55: take a skipped listing back into the feed. False when it was not skipped. */
  unskip: (listingId: string) => boolean;
  /** GB-55: take back the application for a listing. Never unsends one that was already sent. */
  undoApply: (listingId: string) => Promise<"undone" | "sent" | "missing" | "error">;
  apply: (listingId: string, options?: { quiet?: boolean; confirmation?: string }) => { status: "applied"; position: number; queued?: boolean } | { status: "connected-needed" | "exists" | "missing" | "limit" | "paywall" | "confirm" };
  refreshLandlord: () => Promise<void>;
  setBilling: (billing: Billing) => void;
  deferListing: (listingId: string) => void;
  swapApplication: (applicationId: string, listingId: string) => void;
  setSourceLimit: (id: string, patch: Partial<Pick<Source, "applicationLimit" | "plusLimit" | "plusPriceKr" | "plusUrl">>) => void;
  updateAccount: (patch: { name?: string; email?: string; phone?: string; monthlyIncome?: number | null }) => void;
  connect: (sourceId: string, email: string, options?: { quiet?: boolean; bankIdSession?: boolean }) => void;
  disconnect: (sourceId: string) => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  setPrefs: (patch: Partial<Prefs>) => void;
  toggleListing: (id: string) => void;
  addListing: (listing: Listing) => void;
  toggleSource: (id: string) => void;
  saveCustomLandlord: (input: Omit<CustomLandlord, "id" | "createdAt" | "confirmed" | "applyMode"> & { id?: string }) => string;
  removeCustomLandlord: (id: string) => void;
  confirmCustomLandlord: (id: string, websiteUrl: string, applyMode: CustomLandlord["applyMode"], listings: Listing[]) => void;
  sendPush: (input: { title: string; body: string; segment: string }) => number;
  answerOffer: (applicationId: string, accept: boolean) => void;
  signContract: (applicationId: string) => void;
  saveQasaNote: (listingId: string, patch: Partial<QasaNote>) => void;
};

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [toast, setToast] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo>(null);

  useEffect(() => {
    void loadLandlordCloud();
    let stop = () => {};
    let cancelled = false;
    void Promise.all([import("@/lib/firebase/sync"), import("@/lib/firebase/repository")]).then(([{ watchAuth }, { pushState }]) => {
      if (cancelled) return;
      stop = watchAuth((uid) => {
        const state = latest();
        if (!state?.user || state.user.demo) return;
        void pushState(uid, state);
        // GB-59bot: the first refresh can run before Firebase has restored the session and then skips
        // /notices. Refresh again once the session is known so reminders and keep-alive notices show.
        window.dispatchEvent(new Event("blixtbo-landlord-refresh"));
      });
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast(null);
      setUndo(null);
    }, 4800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const signInDemo = useCallback(() => {
    setCloudSession(null);
    signOutFirebase();
    commit(createDemo());
    setToast("Exempelkonto öppnat");
    setUndo(null);
  }, []);

  const signIn = useCallback(
    (input: { name: string; email: string; method: User["method"] }) => {
      if (input.method === "email") setCloudSession(null);
      const current = latest() ?? createLoggedOut();
      const user = createFreshUser(input);
      commit({
        ...current,
        user,
        filters: { ...current.filters, areas: [] },
        connections: Object.fromEntries(
          current.sources.map((source) => [source.id, { sourceId: source.id, status: "none" as const }]),
        ),
        applications: [],
        queues: [],
        notifications: [welcomeNotice()],
        dismissed: [],
        prefs: { newListings: true, fees: true, status: true, keepQueues: true },
      });
    },
    [],
  );

  const attachGoogle = useCallback(async (uid: string) => {
    const [{ hydrateCloud }, { pushState }] = await Promise.all([
      import("@/lib/firebase/sync"),
      import("@/lib/firebase/repository"),
    ]);
    await hydrateCloud(uid, (remote: CloudState) => {
      const current = latest() ?? createLoggedOut();
      const sources = current.sources.map((source) => {
        const limit = remote.limits[source.id];
        return limit ? { ...source, ...limit } : source;
      });
      const remoteUser = remote.user?.profile ? remote.user : null;
      const keptName = remoteUser?.name?.trim() || current.user?.name || "";
      commit({
        ...current,
        user: remoteUser ? { ...remoteUser, name: keptName } : current.user,
        filters: remote.filters
          ? { ...remote.filters, hiddenSources: [...new Set([...(remote.filters.hiddenSources ?? []), ...(current.filters.hiddenSources ?? [])])] }
          : current.filters,
        savedFilters: remote.savedFilters?.length ? remote.savedFilters : current.savedFilters,
        prefs: remote.prefs ?? current.prefs,
        waiting: remote.waiting ?? [],
        applications: remote.applications ?? [],
        queues: remote.queues ?? [],
        dismissed: remote.dismissed ?? [],
        customLandlords: remote.customLandlords ?? current.customLandlords,
        sources,
      });
    });
    const uidNow = cloudUid();
    const state = latest();
    if (uidNow && state) await pushState(uidNow, state);
  }, []);

  const logout = useCallback(() => {
    setCloudSession(null);
    signOutFirebase();
    const current = latest() ?? createLoggedOut();
    const fresh = createLoggedOut();
    commit({
      ...fresh,
      listings: current.listings,
      sources: current.sources,
      pushes: current.pushes,
      directory: current.directory,
    });
    setToast(null);
    setUndo(null);
  }, []);

  const reset = useCallback(() => {
    setCloudSession(null);
    commit(createLoggedOut());
    setToast("Prototypen är återställd");
    setUndo(null);
  }, []);

  const updateProfile = useCallback((patch: Partial<Profile>) => {
    const current = latest();
    if (!current?.user) return;
    commit({
      ...current,
      user: { ...current.user, profile: { ...current.user.profile, ...patch } },
    });
  }, []);

  const updateAccount = useCallback((patch: { name?: string; email?: string; phone?: string; monthlyIncome?: number | null }) => {
    const current = latest();
    if (!current?.user) return;
    commit({
      ...current,
      user: {
        ...current.user,
        name: patch.name?.trim() || current.user.name,
        email: patch.email?.trim() || current.user.email,
        profile: {
          ...current.user.profile,
          phone: patch.phone !== undefined ? patch.phone : current.user.profile.phone ?? "",
          monthlyIncome: patch.monthlyIncome !== undefined ? patch.monthlyIncome : current.user.profile.monthlyIncome,
        },
      },
    });
  }, []);

  const setDocument = useCallback(
    (key: keyof Profile["documents"], file: Profile["documents"]["contract"]) => {
      const current = latest();
      if (!current?.user) return;
      commit({
        ...current,
        user: {
          ...current.user,
          profile: {
            ...current.user.profile,
            documents: { ...current.user.profile.documents, [key]: file },
          },
        },
      });
    },
    [],
  );

  const setFilters = useCallback((patch: Partial<Filters>) => {
    const current = latest();
    if (!current) return;
    commit({ ...current, filters: { ...current.filters, ...patch } });
  }, []);

  const toggleArea = useCallback((area: string) => {
    const current = latest();
    if (!current) return;
    const has = current.filters.areas.includes(area);
    commit({
      ...current,
      filters: {
        ...current.filters,
        areas: has ? current.filters.areas.filter((item) => item !== area) : [...current.filters.areas, area],
      },
    });
  }, []);

  const setCityAreas = useCallback((areas: string[], on: boolean) => {
    const current = latest();
    if (!current) return;
    const rest = current.filters.areas.filter((area) => !areas.includes(area));
    commit({
      ...current,
      filters: { ...current.filters, areas: on ? [...rest, ...areas] : rest },
    });
  }, []);

  const applyFilters = useCallback((filters: Filters) => {
    const current = latest();
    if (!current) return;
    commit({ ...current, filters });
  }, []);

  const saveFilterSet = useCallback((name: string, filters: Filters) => {
    const current = latest();
    const label = name.trim().slice(0, 40);
    if (!current || !label) return;
    const entry: SavedFilter = { id: `sf-${Date.now().toString(36)}`, name: label, filters, savedAt: new Date().toISOString() };
    commit({ ...current, savedFilters: [entry, ...(current.savedFilters ?? []).filter((item) => item.name !== label)].slice(0, 12) });
  }, []);

  const deleteFilterSet = useCallback((id: string) => {
    const current = latest();
    if (!current) return;
    commit({ ...current, savedFilters: (current.savedFilters ?? []).filter((item) => item.id !== id) });
  }, []);

  const clearFilters = useCallback(() => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      // Hidden landlords have their own list under Filter, so "Rensa" leaves them alone.
      filters: clearedFilters(current.filters),
    });
  }, []);

  /** "Hoppa över alla från …": saved with the filters, so it stays on this device and is synced when signed in. */
  const hideSource = useCallback((sourceId: string) => {
    const current = latest();
    if (!current) return;
    const hidden = current.filters.hiddenSources ?? [];
    if (hidden.includes(sourceId)) return;
    commit({ ...current, filters: { ...current.filters, hiddenSources: [...hidden, sourceId] } });
    const name = current.sources.find((item) => item.id === sourceId)?.name || "Hyresvärden";
    setToast(`${name} är dold. Du visar den igen under Filter.`);
    setUndo(null);
  }, []);

  const showSource = useCallback((sourceId: string) => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      filters: { ...current.filters, hiddenSources: (current.filters.hiddenSources ?? []).filter((id) => id !== sourceId) },
    });
  }, []);

  const skip = useCallback((listingId: string) => {
    const current = latest();
    if (!current || current.dismissed.includes(listingId)) return;
    const listing = current.listings.find((item) => item.id === listingId);
    commit({ ...current, dismissed: [...current.dismissed, listingId] });
    setUndo({ kind: "skip", listingId, applicationId: "" });
    setToast(`Överhoppad · ${listing?.address ?? "bostaden"}`);
  }, []);

  const unskip = useCallback((listingId: string) => {
    const current = latest();
    if (!current || !current.dismissed.includes(listingId)) return false;
    commit({ ...current, dismissed: current.dismissed.filter((id) => id !== listingId) });
    setUndo(null);
    return true;
  }, []);

  const undoApply = useCallback(async (listingId: string) => {
    const before = latest();
    if (!before) return "missing" as const;
    const application = before.applications.find((item) => item.listingId === listingId && isActiveApplication(item.status));
    if (!application) return "missing" as const;
    const listing = before.listings.find((item) => item.id === listingId);
    const source = before.sources.find((item) => item.id === listing?.sourceId);
    const real = Boolean(source?.automated && before.user && !before.user.demo && landlordCloud?.cloudReady());
    if (real) {
      // Only the server knows whether the queued job has been sent. A sent application is never unsent here.
      try {
        await applyInFlight.get(listingId);
        const answer = (await landlordCloud!.postJson(`/listings/${encodeURIComponent(listingId)}/apply/cancel`, {})) as { cancelled?: boolean; state?: string };
        if (!answer.cancelled && (answer.state === "sent" || answer.state === "sending")) return "sent" as const;
      } catch {
        return "error" as const;
      }
    }
    const current = latest();
    if (!current) return "missing" as const;
    commit({
      ...current,
      applications: current.applications.filter((item) => item.id !== application.id),
      notifications: current.notifications.filter((item) => item.id !== application.id),
      billing: listing?.manualApply ? current.billing : { ...current.billing, usedAutoApplies: Math.max(0, current.billing.usedAutoApplies - 1) },
    });
    setUndo(null);
    return "undone" as const;
  }, []);

  const apply = useCallback((listingId: string, options?: { quiet?: boolean; confirmation?: string }) => {
    const current = latest();
    if (!current) return { status: "missing" as const };
    const listing = current.listings.find((item) => item.id === listingId);
    if (!listing) return { status: "missing" as const };
    if (current.applications.some((item) => item.listingId === listingId && isActiveApplication(item.status))) return { status: "exists" as const };
    const connection = current.connections[listing.sourceId];
    if (!connection || connection.status !== "connected") return { status: "connected-needed" as const };
    if (atApplicationLimit(current.sources, current.applications, current.listings, listing.sourceId)) return { status: "limit" as const };
    if (!listing.manualApply && !canAutoApply(current.billing)) return { status: "paywall" as const };
    const source = current.sources.find((item) => item.id === listing.sourceId);
    if (listing.sourceId === "qasa" || listing.messageApply) return { status: "confirm" as const };
    const needed = sendConfirmation(source, listing);
    const real = Boolean(source?.automated && current.user && !current.user.demo && landlordCloud?.cloudReady());
    // GB-53b: only the example account may pretend. A real user never sees "Ansökan skickad" for something Blixtbo cannot send.
    if (!real && !current.user?.demo) {
      setToast(
        source?.automated
          ? `Inget skickades. Logga in igen och koppla ${source?.name ?? "hyresvärden"} först.`
          : `Inget skickades. Blixtbo kan inte söka hos ${source?.name ?? "den här hyresvärden"}. Ansök på deras sida.`,
      );
      return { status: "connected-needed" as const };
    }
    if (needed && !options?.confirmation) return { status: "confirm" as const };
    const published = new Date(listing.publishedAt).getTime();
    const minutesAfter = Math.max(0, Math.round((Date.now() - published) / 60000));
    const position = real ? 0 : minutesAfter < 15 ? 1 : minutesAfter < 60 ? 2 : minutesAfter < 180 ? 5 : 9;
    const id = `app-${Date.now()}`;
    const note = real
      ? "Ansökan är köad. Du får en notis när den är skickad."
      : position === 1
        ? "Du var först att ansöka."
        : `Du var nummer ${position} att ansöka.`;
    if (real) {
      const applyCall = landlordCloud?.postJson(`/listings/${encodeURIComponent(listing.id)}/apply`, {
        source_id: listing.sourceId,
        object_ad_id: listing.objectAdId || listing.externalId || "",
        lagenhet_id: listing.lagenhetId || "",
        annons_id: listing.annonsId || "",
        refid: listing.refid || "",
        qasa_id: listing.qasaId || "",
        listing_url: listing.listingUrl || "",
        confirmed: Boolean(options?.confirmation),
        confirmation: options?.confirmation || "",
      }).catch((error: Error) => {
        if (error.message === "Premium krävs för att fortsätta.") {
          const fresh = latest();
          if (fresh) {
            commit({
              ...fresh,
              applications: fresh.applications.filter((item) => item.id !== id),
              billing: { ...fresh.billing, usedAutoApplies: Math.max(0, fresh.billing.usedAutoApplies - 1) },
            });
          }
          window.dispatchEvent(new Event("blixtbo-paywall"));
          return;
        }
        // Nothing was sent: take the queued card back so the list never shows an application that does not exist.
        const fresh = latest();
        if (fresh) {
          commit({
            ...fresh,
            applications: fresh.applications.filter((item) => item.id !== id),
            notifications: fresh.notifications.filter((item) => item.id !== id),
            billing: listing.manualApply ? fresh.billing : { ...fresh.billing, usedAutoApplies: Math.max(0, fresh.billing.usedAutoApplies - 1) },
          });
        }
        setToast(error.message || "Ansökan gick inte att köa. Inget skickades.");
        window.dispatchEvent(new Event("blixtbo-landlord-refresh"));
      });
      if (applyCall) {
        // GB-55: an undo that comes right after the swipe waits for this request, so it cancels the job instead of racing it.
        applyInFlight.set(listing.id, applyCall);
        void applyCall.finally(() => {
          if (applyInFlight.get(listing.id) === applyCall) applyInFlight.delete(listing.id);
        });
      }
    }
    const notice: Notice | null = current.prefs.status
      ? {
          id,
          kind: "status",
          title: real ? "Ansökan köad" : "Ansökan skickad",
          body: real
            ? `${listing.address} · köad hos ${source?.name ?? "hyresvärden"}`
            : `${listing.address} · ${position === 1 ? "du var först" : `plats ${position}`}`,
          at: new Date().toISOString(),
          read: false,
          href: "/koll",
        }
      : null;
    commit({
      ...current,
      applications: [
        {
          id,
          listingId,
          status: "skickad",
          appliedAt: new Date().toISOString(),
          eventAt: new Date().toISOString(),
          position,
          minutesAfterPublish: minutesAfter,
          note,
          // GB-62: a real application is "queued" until the server says the landlord took it.
          ...(real ? { delivery: "queued" as const, deliveryNote: `Köad hos ${source?.name ?? "hyresvärden"}` } : {}),
        },
        ...current.applications,
      ],
      waiting: current.waiting.filter((item) => item.listingId !== listingId),
      notifications: notice ? [notice, ...current.notifications] : current.notifications,
      billing: listing.manualApply
        ? current.billing
        : { ...current.billing, usedAutoApplies: current.billing.usedAutoApplies + 1 },
    });
    setUndo({ kind: "apply", listingId, applicationId: id });
    if (!options?.quiet) {
      setToast(
        real
          ? `Ansökan köad hos ${source?.name ?? "hyresvärden"}`
          : position === 1
            ? `Ansökan skickad till ${source?.name ?? "hyresvärden"} · du var först`
            : `Ansökan skickad till ${source?.name ?? "hyresvärden"} · plats ${position}`,
      );
    }
    return { status: "applied" as const, position, queued: real };
  }, []);

  const deferListing = useCallback((listingId: string) => {
    const current = latest();
    if (!current) return;
    const listing = current.listings.find((item) => item.id === listingId);
    if (!listing) return;
    if (current.waiting.some((item) => item.listingId === listingId)) {
      setToast(`${listing.address} ligger redan i Väntar på plats`);
      return;
    }
    commit({
      ...current,
      waiting: [...current.waiting, { listingId, sourceId: listing.sourceId, savedAt: new Date().toISOString() }],
    });
    setToast(`${listing.address} sparad i Väntar på plats`);
    setUndo(null);
  }, []);

  const swapApplication = useCallback((applicationId: string, listingId: string) => {
    const current = latest();
    if (!current) return;
    const withdrawn = current.applications.find((item) => item.id === applicationId);
    const listing = current.listings.find((item) => item.id === listingId);
    if (!withdrawn || !listing || !isActiveApplication(withdrawn.status)) return;
    if (current.applications.some((item) => item.listingId === listingId && isActiveApplication(item.status))) return;
    const connection = current.connections[listing.sourceId];
    if (!connection || connection.status !== "connected") return;
    if (!current.user?.demo) {
      // Swapping would need a real withdrawal at the landlord. Never fake it for a real account.
      setToast(`Dra tillbaka ansökan hos ${current.sources.find((item) => item.id === listing.sourceId)?.name ?? "hyresvärden"} först. Blixtbo kan inte byta åt dig än.`);
      return;
    }
    const published = new Date(listing.publishedAt).getTime();
    const minutesAfter = Math.max(0, Math.round((Date.now() - published) / 60000));
    const position = minutesAfter < 15 ? 1 : minutesAfter < 60 ? 2 : minutesAfter < 180 ? 5 : 9;
    const id = `app-${Date.now()}`;
    const previous = current.listings.find((item) => item.id === withdrawn.listingId);
    const notice: Notice = {
      id,
      kind: "status",
      title: "Ansökan ersatt",
      body: `${listing.address} skickades. ${previous?.address ?? "Den förra"} är tillbakadragen.`,
      at: new Date().toISOString(),
      read: false,
      href: "/koll",
    };
    commit({
      ...current,
      applications: [
        {
          id,
          listingId,
          status: "skickad",
          appliedAt: new Date().toISOString(),
          eventAt: new Date().toISOString(),
          position,
          minutesAfterPublish: minutesAfter,
          note: previous ? `Ersatte ansökan till ${previous.address}.` : "Ersatte en tidigare ansökan.",
        },
        ...current.applications.map((item) =>
          item.id === applicationId
            ? { ...item, status: "aterkallad" as const, eventAt: new Date().toISOString(), note: `Tillbakadragen för att söka ${listing.address}.` }
            : item,
        ),
      ],
      waiting: current.waiting.filter((item) => item.listingId !== listingId),
      notifications: [notice, ...current.notifications],
    });
    setToast(`${listing.address} ersatte ${previous?.address ?? "en ansökan"}`);
    setUndo(null);
  }, []);

  const setSourceLimit = useCallback((id: string, patch: Partial<Pick<Source, "applicationLimit" | "plusLimit" | "plusPriceKr" | "plusUrl">>) => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      sources: current.sources.map((source) => (source.id === id ? { ...source, ...patch } : source)),
    });
  }, []);

  const connect = useCallback((sourceId: string, email: string, options?: { quiet?: boolean; bankIdSession?: boolean }) => {
    const current = latest();
    if (!current) return;
    // GB-53b: "Kopplat" for a real account comes only from the server (refreshLandlord). This is the example account's shortcut.
    if (!current.user?.demo) return;
    const source = current.sources.find((item) => item.id === sourceId);
    const bankIdSession = Boolean(options?.bankIdSession && source?.requiresBankId);
    const connection: Connection = {
      sourceId,
      status: "connected",
      email,
      connectedAt: new Date().toISOString(),
      bankIdSession,
    };
    const born = queueForSource(sourceId);
    const queues = born && !current.queues.some((queue) => queue.sourceId === sourceId) ? [...current.queues, born] : current.queues;
    const notice: Notice | null = bankIdSession
      ? {
          id: `n-bankid-${sourceId}-${Date.now()}`,
          kind: "system",
          title: `${source?.name ?? "Hyresvärden"} är kopplat`,
          body: `Sessionen hos ${source?.name ?? "hyresvärden"} är kopplad. En förnyelse kan kräva ett nytt BankID-godkännande. Du får en notis då. Blixtbo ser inte ditt BankID.`,
          at: new Date().toISOString(),
          read: false,
          href: "/kopplingar",
        }
      : null;
    commit({
      ...current,
      connections: { ...current.connections, [sourceId]: connection },
      queues,
      notifications: notice ? [notice, ...current.notifications] : current.notifications,
    });
    if (!options?.quiet) setToast(`${source?.name ?? "Kontot"} är kopplat`);
    setUndo(null);
  }, []);

  const disconnect = useCallback((sourceId: string) => {
    const current = latest();
    if (!current) return;
    if (!current.user?.demo) {
      // GB-53b: forget it on the server too, otherwise it comes back on the next refresh.
      void loadLandlordCloud().then((cloud) => {
        if (!cloud.cloudReady()) return;
        return cloud
          .postJson(`/connections/${encodeURIComponent(sourceId)}/disconnect`, {})
          .then(() => window.dispatchEvent(new Event("blixtbo-landlord-refresh")))
          .catch((error: Error) => {
            setToast(error.message || "Det gick inte att koppla från. Försök igen.");
            window.dispatchEvent(new Event("blixtbo-landlord-refresh"));
          });
      });
    }
    commit({
      ...current,
      connections: {
        ...current.connections,
        [sourceId]: { sourceId, status: "none" },
      },
    });
  }, []);

  const markRead = useCallback((id: string) => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      notifications: current.notifications.map((notice) => (notice.id === id ? { ...notice, read: true } : notice)),
    });
  }, []);

  const markAllRead = useCallback(() => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      notifications: current.notifications.map((notice) => ({ ...notice, read: true })),
    });
  }, []);

  const setPrefs = useCallback((patch: Partial<Prefs>) => {
    const current = latest();
    if (!current) return;
    commit({ ...current, prefs: { ...current.prefs, ...patch } });
  }, []);

  const toggleListing = useCallback((id: string) => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      listings: current.listings.map((listing) => (listing.id === id ? { ...listing, active: !listing.active } : listing)),
    });
  }, []);

  const addListing = useCallback((listing: Listing) => {
    const current = latest();
    if (!current) return;
    commit({ ...current, listings: [listing, ...current.listings] });
    setToast("Annonsen är publicerad i flödet");
    setUndo(null);
  }, []);

  const setBilling = useCallback((billing: Billing) => {
    const current = latest();
    if (!current) return;
    commit({ ...current, billing });
  }, []);

  const saveCustomLandlord = useCallback((input: Omit<CustomLandlord, "id" | "createdAt" | "confirmed" | "applyMode"> & { id?: string }) => {
    const current = latest();
    if (!current) return "";
    const id = input.id || `custom-${Date.now()}`;
    const existing = current.customLandlords.find((item) => item.id === id);
    const next: CustomLandlord = {
      id,
      name: input.name.trim(),
      websiteUrl: input.websiteUrl.trim(),
      country: input.country.trim(),
      city: input.city.trim(),
      kind: input.kind,
      confirmed: existing?.confirmed ?? false,
      applyMode: existing?.applyMode ?? "manual",
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    const customLandlords = existing
      ? current.customLandlords.map((item) => (item.id === id ? next : item))
      : [next, ...current.customLandlords];
    commit({ ...current, customLandlords });
    return id;
  }, []);

  const removeCustomLandlord = useCallback((id: string) => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      customLandlords: current.customLandlords.filter((item) => item.id !== id),
      sources: current.sources.filter((item) => item.id !== id),
      listings: current.listings.filter((item) => item.sourceId !== id),
    });
  }, []);

  const confirmCustomLandlord = useCallback((id: string, websiteUrl: string, applyMode: CustomLandlord["applyMode"], listings: Listing[]) => {
    const current = latest();
    if (!current) return;
    const landlord = current.customLandlords.find((item) => item.id === id);
    if (!landlord) return;
    const source: Source = {
      id,
      name: landlord.name,
      kind: landlord.kind === "byggbolag" ? "Byggbolag" : landlord.kind === "annat" ? "Annat" : "Hyresvärd",
      blurb: [landlord.city, landlord.country].filter(Boolean).join(", ") || "Egen källa",
      syncMin: 60,
      health: "ok",
      enabled: true,
      requiresBankId: false,
    };
    const known = new Set(current.listings.map((item) => item.id));
    const fresh = listings.filter((item) => !known.has(item.id));
    commit({
      ...current,
      customLandlords: current.customLandlords.map((item) =>
        item.id === id ? { ...item, websiteUrl, confirmed: true, applyMode } : item,
      ),
      sources: [source, ...current.sources.filter((item) => item.id !== id)],
      listings: [...fresh, ...current.listings],
    });
    setToast(fresh.length === 1 ? `En bostad från ${landlord.name}` : fresh.length ? `${fresh.length} bostäder från ${landlord.name}` : `${landlord.name} är tillagd`);
  }, []);

  const toggleSource = useCallback((id: string) => {
    const current = latest();
    if (!current) return;
    commit({
      ...current,
      sources: current.sources.map((source) => (source.id === id ? { ...source, enabled: !source.enabled } : source)),
    });
  }, []);

  const answerOffer = useCallback((applicationId: string, accept: boolean) => {
    const current = latest();
    if (!current) return;
    const application = current.applications.find((item) => item.id === applicationId);
    if (!application || application.status !== "erbjuden") return;
    const listing = current.listings.find((item) => item.id === application.listingId);
    const address = listing?.address ?? "bostaden";
    const status: AppStatus = accept ? "accepterad" : "avbojd";
    const note = accept
      ? "Du tackade ja. Nästa steg är att skriva under kontraktet och betala depositionen."
      : application.affectsQueue
        ? "Du tackade nej. Bostaden går vidare. Ett nej kan påverka köpoängen."
        : "Du tackade nej. Bostaden går vidare till nästa hushåll.";
    const notice: Notice = {
      id: `n-answer-${Date.now()}`,
      kind: "status",
      title: accept ? `Du tackade ja till ${address}` : `Du tackade nej till ${address}`,
      body: note,
      at: new Date().toISOString(),
      read: false,
      href: `/erbjudande?id=${applicationId}`,
    };
    const applications = current.applications.map((item) =>
      item.id === applicationId ? { ...item, status, note, eventAt: new Date().toISOString() } : item,
    );
    const freed = isActiveApplication(application.status) && !isActiveApplication(status)
      ? slotNotice({ ...current, applications }, listing?.sourceId ?? "")
      : null;
    commit({
      ...current,
      applications,
      notifications: freed ? [freed, notice, ...current.notifications] : [notice, ...current.notifications],
    });
    setToast(accept ? `Du tackade ja till ${address}` : `Erbjudandet på ${address} är avböjt`);
  }, []);

  const signContract = useCallback((applicationId: string) => {
    const current = latest();
    if (!current) return;
    const application = current.applications.find((item) => item.id === applicationId);
    if (!application || application.status !== "accepterad") return;
    const listing = current.listings.find((item) => item.id === application.listingId);
    const address = listing?.address ?? "bostaden";
    const notice: Notice = {
      id: `n-contract-${Date.now()}`,
      kind: "status",
      title: `Kontrakt för ${address}`,
      body: "Kontraktet är markerat som signerat.",
      at: new Date().toISOString(),
      read: false,
      href: "/koll",
    };
    const applications = current.applications.map((item) =>
      item.id === applicationId
        ? { ...item, status: "kontrakt" as const, note: "Kontraktet är signerat. Inflytt enligt datumet i erbjudandet.", eventAt: new Date().toISOString() }
        : item,
    );
    const freed = slotNotice({ ...current, applications }, listing?.sourceId ?? "");
    commit({
      ...current,
      applications,
      notifications: freed ? [freed, notice, ...current.notifications] : [notice, ...current.notifications],
    });
    setToast(`Kontrakt signerat · ${address}`);
  }, []);

  const sendPush = useCallback((input: { title: string; body: string; segment: string }) => {
    const current = latest();
    if (!current) return 0;
    const directoryHits = current.directory.filter((person) => segmentMatches(input.segment, person));
    let recipients = directoryHits.length;
    const user = current.user;
    let notices = current.notifications;
    if (user) {
      const already = current.directory.some((person) => person.email === user.email);
      const ctx = {
        city: user.profile.currentCity,
        completeness: completeness(user.profile).score,
        queueWarning: current.queues.some((queue) => queueAlert(queue)),
        applications: current.applications.length,
      };
      const matches = segmentMatches(input.segment, ctx);
      if (!already && matches) recipients += 1;
      if (matches) {
        const notice: Notice = {
          id: `push-${Date.now()}`,
          kind: "system",
          title: input.title.trim(),
          body: input.body.trim(),
          at: new Date().toISOString(),
          read: false,
          href: "/notiser",
        };
        notices = [notice, ...notices];
      }
    }
    const push: Push = {
      id: `push-${Date.now()}`,
      title: input.title.trim(),
      body: input.body.trim(),
      segment: input.segment,
      sentAt: new Date().toISOString(),
      recipients,
    };
    commit({ ...current, pushes: [push, ...current.pushes], notifications: notices });
    setToast(`Utskick skickat till ${recipients} ${recipients === 1 ? "person" : "personer"}`);
    setUndo(null);
    return recipients;
  }, []);

  const saveQasaNote = useCallback((listingId: string, patch: Partial<QasaNote>) => {
    const current = latest();
    if (!current) return;
    const previous = current.qasaNotes[listingId] ?? { message: "", sent: false };
    commit({
      ...current,
      qasaNotes: {
        ...current.qasaNotes,
        [listingId]: {
          message: patch.message ?? previous.message,
          sent: patch.sent ?? previous.sent,
        },
      },
    });
  }, []);

  const refreshLandlord = useCallback(async () => {
    const { cloudReady, postJson } = await loadLandlordCloud();
    const current = latest();
    if (!current || current.user?.demo) return;
    // GB-62: the feed asks for the best LISTING_LIMIT matches (the server sorts the whole country first).
    let homeLan = "";
    try {
      const geo = await fetchGeo();
      homeLan = homeLanOf(current.user?.profile?.currentCity, geo.kommuner) || (current.filters.lan?.length === 1 ? current.filters.lan[0] : "");
    } catch {
      homeLan = "";
    }
    const pagePath = (offset: number) => `/listings?${filtersToQuery(current.filters, { near: getNearMe(), limit: LISTING_PAGE, offset, homeLan })}`;
    const listingPath = pagePath(0);
    try {
      const signedIn = Boolean(current.user && cloudReady());
      const [connections, notices, listingBody] = signedIn
        ? await Promise.all([postJson("/connections"), postJson("/notices"), postJson(listingPath)])
        : [[], [], await postJson(listingPath)];
      // GB-62: what really happened to each swipe-yes (köad, skickad, väntar på dig). Never fatal.
      const deliveryRows = signedIn
        ? await postJson("/listings/applications").then((body: { applications?: DeliveryRow[] }) => body.applications ?? []).catch(() => null)
        : null;
      const fresh = latest();
      if (!fresh) return;
      const nextConnections = { ...fresh.connections };
      for (const row of connections as {
        source_id: string;
        status: string;
        username?: string;
        last_error?: string | null;
        last_kept_alive_at?: string | null;
        next_keepalive_at?: string | null;
        keepalive_state?: string | null;
        last_keepalive_code?: string | null;
        keepalive_strategy?: string | null;
        keepalive_notice?: string | null;
        fee_due_at?: string | null;
        step?: AccountStep | null;
      }[]) {
        const status =
          row.status === "active"
            ? "connected"
            : row.status === "needs_bankid"
              ? "needs_bankid"
              : row.status === "needs_user"
                ? "needs_user"
                : "pending";
        nextConnections[row.source_id] = {
          sourceId: row.source_id,
          status,
          email: row.username || nextConnections[row.source_id]?.email,
          detail: row.last_error || undefined,
          bankIdSession: status === "needs_bankid" || status === "connected" && fresh.sources.find((item) => item.id === row.source_id)?.requiresBankId,
          lastKeptAliveAt: row.last_kept_alive_at,
          nextKeepaliveAt: row.next_keepalive_at,
          keepaliveState: row.keepalive_state,
          keepaliveCode: row.last_keepalive_code,
          keepaliveStrategy: row.keepalive_strategy,
          keepaliveNotice: row.keepalive_notice,
          feeDueAt: row.fee_due_at,
          step: row.step ?? null,
        };
      }
      const remoteNotices = (notices as {
        id: string;
        title: string;
        body: string;
        read: boolean;
        at?: string;
        kind?: string;
        action_label?: string;
        action_href?: string;
        secondary_label?: string;
        secondary_href?: string;
      }[]).map((notice) => ({
        id: `api-${notice.id}`,
        kind: notice.kind?.includes("fee") ? ("fee" as const) : ("system" as const),
        title: notice.title,
        body: notice.body,
        at: notice.at || new Date().toISOString(),
        read: Boolean(notice.read),
        href: notice.action_href && !notice.action_href.startsWith("http") ? notice.action_href : "/notiser",
        actionLabel: notice.action_label || undefined,
        actionHref: notice.action_href || undefined,
        secondaryLabel: notice.secondary_label || undefined,
        secondaryHref: notice.secondary_href || undefined,
      }));
      const remoteIds = new Set(remoteNotices.map((notice) => notice.id));
      let pageRows = (listingBody.listings || []) as Record<string, unknown>[];
      const wanted = Math.min(Number(listingBody.total) || 0, LISTING_PAGE * LISTING_MAX_PAGES);
      if (wanted > pageRows.length) {
        const offsets: number[] = [];
        for (let offset = LISTING_PAGE; offset < wanted; offset += LISTING_PAGE) offsets.push(offset);
        const more = await Promise.all(offsets.map((offset) => postJson(pagePath(offset)).then((body: { listings?: Record<string, unknown>[] }) => body.listings ?? [])));
        pageRows = pageRows.concat(...more);
      }
      const remoteListings = pageRows.map(remoteListing);
      const delivered = deliveryRows ? mergeDeliveries(fresh.applications, deliveryRows) : null;
      commit({
        ...fresh,
        ...(delivered?.changed ? { applications: delivered.applications } : {}),
        connections: nextConnections,
        notifications: [...remoteNotices, ...fresh.notifications.filter((notice) => !remoteIds.has(notice.id))],
        listings: keepCustomListings(fresh, remoteListings),
      });
    } catch {
      const fresh = latest();
      if (!fresh || fresh.user?.demo) return;
      const listings = fresh.listings.filter((item) => !isSeedListing(item));
      if (listings.length !== fresh.listings.length) commit({ ...fresh, listings });
    }
  }, []);

  useEffect(() => {
    if (state?.user?.demo) return;
    void refreshLandlord();
  }, [state?.user, state?.filters, refreshLandlord]);

  // GB-62: while an application is köad or waits for the person, ask the server again every minute.
  const openDelivery = Boolean(state?.applications && hasOpenDelivery(state.applications));
  useEffect(() => {
    if (!openDelivery || state?.user?.demo) return;
    const timer = window.setInterval(() => {
      void (async () => {
        const { cloudReady, postJson } = await loadLandlordCloud();
        if (!cloudReady()) return;
        const body = (await postJson("/listings/applications").catch(() => null)) as { applications?: DeliveryRow[] } | null;
        const fresh = latest();
        if (!body || !fresh) return;
        const merged = mergeDeliveries(fresh.applications, body.applications ?? []);
        if (merged.changed) commit({ ...fresh, applications: merged.applications });
      })();
    }, 60000);
    return () => window.clearInterval(timer);
  }, [openDelivery, state?.user?.demo]);

  useEffect(() => {
    const again = () => void refreshLandlord();
    window.addEventListener("blixtbo-landlord-refresh", again);
    return () => window.removeEventListener("blixtbo-landlord-refresh", again);
  }, [refreshLandlord]);

  const undoAction = useCallback(() => {
    const current = latest();
    const action = undo;
    if (!current || !action) return;
    if (action.kind === "skip") {
      commit({ ...current, dismissed: current.dismissed.filter((id) => id !== action.listingId) });
    } else {
      const removed = current.applications.find((item) => item.id === action.applicationId);
      const applications = current.applications.filter((item) => item.id !== action.applicationId);
      const sourceId = current.listings.find((item) => item.id === removed?.listingId)?.sourceId ?? "";
      const freed = removed && isActiveApplication(removed.status) ? slotNotice({ ...current, applications }, sourceId) : null;
      commit({
        ...current,
        applications,
        notifications: [
          ...(freed ? [freed] : []),
          ...current.notifications.filter((item) => item.id !== action.applicationId),
        ],
      });
    }
    setUndo(null);
    setToast(action.kind === "skip" ? "Bostaden ligger kvar" : "Ansökan ångrad");
  }, [undo]);

  const value = useMemo<Store>(() => {
    return {
      ...state,
      ready: state !== SERVER_STATE,
      toast,
      canUndo: Boolean(undo),
      dismissToast: () => {
        setToast(null);
        setUndo(null);
      },
      undo: undoAction,
      signInDemo,
      signIn,
      attachGoogle,
      logout,
      reset,
      updateProfile,
      updateAccount,
      setDocument,
      setFilters,
      toggleArea,
      setCityAreas,
      clearFilters,
      applyFilters,
      saveFilterSet,
      deleteFilterSet,
      hideSource,
      showSource,
      skip,
      unskip,
      undoApply,
      apply,
      deferListing,
      swapApplication,
      setSourceLimit,
      connect,
      disconnect,
      markRead,
      markAllRead,
      setPrefs,
      toggleListing,
      addListing,
      toggleSource,
      setBilling,
      saveCustomLandlord,
      removeCustomLandlord,
      confirmCustomLandlord,
      sendPush,
      answerOffer,
      signContract,
      refreshLandlord,
      saveQasaNote,
    };
  }, [
    state,
    toast,
    undo,
    undoAction,
    signInDemo,
    signIn,
    attachGoogle,
    logout,
    reset,
    updateProfile,
    updateAccount,
    setDocument,
    setFilters,
    toggleArea,
    setCityAreas,
    clearFilters,
    applyFilters,
    saveFilterSet,
    deleteFilterSet,
    hideSource,
    showSource,
    skip,
    unskip,
    undoApply,
    apply,
    deferListing,
    swapApplication,
    setSourceLimit,
    connect,
    disconnect,
    markRead,
    markAllRead,
    setPrefs,
    toggleListing,
    addListing,
    toggleSource,
    setBilling,
    saveCustomLandlord,
    removeCustomLandlord,
    confirmCustomLandlord,
    sendPush,
    answerOffer,
    signContract,
    refreshLandlord,
    saveQasaNote,
  ]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {toast ? (
        <div className="pointer-events-none fixed inset-x-0 top-4 z-50 flex justify-center px-4 md:top-6">
          <div className="pointer-events-auto flex max-w-md items-center gap-4 rounded-full border border-line bg-ink px-4 py-3 text-sm text-paper shadow-[0_18px_50px_rgba(28,25,22,0.28)]">
            <p className="min-w-0 flex-1 leading-snug">{toast}</p>
            {undo ? (
              <button type="button" className="font-semibold text-white" onClick={undoAction}>
                Ångra
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </Ctx.Provider>
  );
}

export function useStore() {
  const value = useContext(Ctx);
  if (!value) {
    throw new Error("Store saknas");
  }
  return value;
}

export function useMaybeStore() {
  return useContext(Ctx);
}
