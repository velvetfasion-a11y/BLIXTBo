"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { ApplicationLimitSheet } from "@/components/application-limit";
import { FullscreenSwipe } from "@/components/fullscreen-swipe";
import { IconExpand, IconUndo } from "@/components/icons";
import { LandlordLogo } from "@/components/landlord-logo";
import { canAutoApply } from "@/lib/billing";
import { ConfirmApply, ConfirmSend } from "@/components/confirm-apply";
import { Paywall } from "@/components/paywall";
import { QueueNudge } from "@/components/queue-nudge";
import { Countdown } from "@/components/countdown";
import { ConnectSheet } from "@/components/connect-sheet";
import { DistanceLine } from "@/components/distance-line";
import { SortMenu } from "@/components/sort-menu";
import { EmptyState, StatusPill } from "@/components/ui";
import { isSameDay } from "@/lib/billing";
import { ListingPhoto, listingPhotoSrc, realPhotoSrcs } from "@/components/listing-photo";
import { PhotoStage } from "@/components/photo-stage";
import { allocationLabel, floorLabel, formatDateTime, freshness, hasClock, rentText, rokShort, sqmText } from "@/lib/format";
import { isQasaListing, sendConfirmation } from "@/lib/landlord-api";
import { activeFilterCount, filterChips, sortListings, sortOf } from "@/lib/listing-filters";
import { landlordLabel } from "@/lib/landlord-logos";
import { getNearMe } from "@/lib/near-me";
import { QasaSend } from "@/components/qasa-send";
import { atApplicationLimit } from "@/lib/limits";
import { assess, passesFilters } from "@/lib/profile";
import { useFirebaseSession } from "@/lib/firebase/use-session";
import { useStore } from "@/lib/store";
import { EXIT_MS, decideHorizontal, exitDistance, exitDocumentFullscreen, fullscreenApiEnabled, isInteractiveTarget, requestElementFullscreen, stackOf, stackProgress } from "@/lib/swipe";
import type { Listing } from "@/lib/types";

const HISTORY_KEY = "blixtbo-swipes";

function readHistory(): { id: string; dir: "yes" | "no" }[] {
  if (typeof window === "undefined") return [];
  try {
    const saved = JSON.parse(sessionStorage.getItem(HISTORY_KEY) || "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter((item) => item && typeof item.id === "string" && (item.dir === "yes" || item.dir === "no")).slice(-20);
  } catch {
    return [];
  }
}

const SignupGate = dynamic(() => import("@/components/signup-gate").then((mod) => mod.SignupGate), { ssr: false });

function feedStatus(listings: Listing[]) {
  const active = listings.filter((listing) => listing.active);
  const dated = active.filter((listing) => listing.publishedAt);
  const recent = dated.filter((listing) => hasClock(listing.publishedAt) && listing.ageMinutes < 180).length;
  const today = dated.filter((listing) => isSameDay(listing.publishedAt, new Date())).length;
  if (recent > 0) return `${recent} publicerade de senaste timmarna`;
  if (today > 0) return `${today} publicerade i dag`;
  if (active.length > 0) return `${active.length} lediga bostäder`;
  return "Bevakningen är på";
}

export function Feed() {
  const store = useStore();
  const [gate, setGate] = useState<string | null>(null);
  const [pendingApply, setPendingApply] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [limitId, setLimitId] = useState<string | null>(null);
  const [paywall, setPaywall] = useState(false);
  const [sendId, setSendId] = useState<string | null>(null);
  const [qasaId, setQasaId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [signupFor, setSignupFor] = useState<Listing | null>(null);
  // GB-55: the swipes of this visit, newest last. "Ångra senaste" takes the last one back.
  const [history, setHistory] = useState<{ id: string; dir: "yes" | "no" }[]>(readHistory);
  const [undoing, setUndoing] = useState(false);
  const [enter, setEnter] = useState<{ id: string; dir: "yes" | "no" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const session = useFirebaseSession();
  const fullscreenRoot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = "Hem · Blixtbo";
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {
      /* Private mode: undo still works for this page view. */
    }
  }, [history]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!enter) return;
    const timer = window.setTimeout(() => setEnter(null), 700);
    return () => window.clearTimeout(timer);
  }, [enter]);

  useEffect(() => {
    // Load the sign-up sheet ahead of time so it opens at once on the first swipe.
    if (session === "signed-out") void import("@/components/signup-gate");
  }, [session]);

  useEffect(() => {
    const open = () => setPaywall(true);
    window.addEventListener("blixtbo-paywall", open);
    return () => window.removeEventListener("blixtbo-paywall", open);
  }, []);

  const deck = useMemo(() => {
    const applied = new Set(store.applications.filter((item) => item.status !== "aterkallad").map((item) => item.listingId));
    const skipped = new Set(store.dismissed);
    const waiting = new Set(store.waiting.map((item) => item.listingId));
    const rows = store.listings
      .filter((listing) => passesFilters(listing, store.filters, store.sources))
      .filter((listing) => !applied.has(listing.id) && !skipped.has(listing.id) && !waiting.has(listing.id));
    // The server sorts the whole country (GB-56) and the list keeps its order; demo data is sorted here with the same rules.
    return store.user?.demo ? sortListings(rows, sortOf(store.filters, Boolean(getNearMe())), getNearMe()) : rows;
  }, [store.applications, store.dismissed, store.filters, store.listings, store.sources, store.user?.demo, store.waiting]);

  const statusLine = feedStatus(store.listings);

  const activeChips = chips(store.filters);
  const dialogOpen = Boolean(gate || confirmId || limitId || paywall || sendId || qasaId || signupFor);

  /** Nobody is signed in with Google or Apple (an e-mail login on this device is local only): ask for an account first. */
  function requireAccount(listing: Listing) {
    if (session !== "signed-out") return true;
    setSignupFor(listing);
    return false;
  }

  function leaveForLogin() {
    exitDocumentFullscreen(document, fullscreenRoot.current);
    setFullscreen(false);
    setSignupFor(null);
  }

  /** The one place a listing is skipped: the Nej button, a left swipe and "Hoppa över bara den här" all end here. */
  function skipListing(id: string) {
    store.skip(id);
    setHistory((items) => [...items.filter((item) => item.id !== id), { id, dir: "no" as const }].slice(-20));
  }

  function applyListing(id: string) {
    const result = store.apply(id);
    if (result.status === "applied") setHistory((items) => [...items.filter((item) => item.id !== id), { id, dir: "yes" as const }].slice(-20));
    return result;
  }

  /** "Ångra senaste": a Nej comes back; a Ja is cancelled only while it is still queued, never unsent after it was sent. */
  async function undoLast() {
    const last = history[history.length - 1];
    if (!last || undoing) return;
    setUndoing(true);
    try {
      if (last.dir === "no") {
        if (store.unskip(last.id)) setEnter(last);
        else setNotice("Den bostaden går inte att hämta tillbaka.");
      } else {
        const result = await store.undoApply(last.id);
        if (result === "undone") {
          setEnter(last);
          setNotice("Ansökan ångrad. Inget skickades.");
        } else if (result === "sent") {
          setNotice("Ansökan är redan skickad och kan inte tas tillbaka här. Kontakta hyresvärden om du vill dra tillbaka den.");
        } else if (result === "error") {
          setNotice("Det gick inte att ångra just nu. Försök igen.");
          return;
        } else {
          setNotice("Ansökan finns inte längre.");
        }
      }
      setHistory((items) => items.filter((item) => item.id !== last.id));
    } finally {
      setUndoing(false);
    }
  }

  const canUndo = history.length > 0 && !undoing;


  function requestApply(listing: Listing) {
    if (!requireAccount(listing)) return false;
    const source = store.sources.find((item) => item.id === listing.sourceId);
    if (isQasaListing(source, listing)) {
      setQasaId(listing.id);
      return false;
    }
    const connected = store.connections[listing.sourceId]?.status === "connected";
    if (listing.manualApply) return false;
    if (!connected) {
      setPendingApply(listing.id);
      setGate(listing.sourceId);
      return false;
    }
    if (atApplicationLimit(store.sources, store.applications, store.listings, listing.sourceId)) {
      setLimitId(listing.id);
      return false;
    }
    if (!canAutoApply(store.billing)) {
      setPaywall(true);
      return false;
    }
    if (!assess(listing, store.user?.profile ?? null).ready) {
      setConfirmId(listing.id);
      return false;
    }
    if (sendConfirmation(source, listing)) {
      setSendId(listing.id);
      return false;
    }
    return true;
  }

  function openFullscreen() {
    // The Fullscreen API only accepts the call in the same turn as the tap.
    flushSync(() => setFullscreen(true));
    const doc = document as Document & { webkitFullscreenEnabled?: boolean };
    requestElementFullscreen(fullscreenRoot.current, fullscreenApiEnabled(doc));
  }

  return (
    <>
    <div className="px-4 pt-5 md:px-8 md:pt-8" inert={fullscreen ? true : undefined}>
      <div className="mx-auto grid max-w-6xl lg:grid-cols-[minmax(320px,440px)_minmax(0,1fr)] lg:gap-8 lg:items-start">
        <div className="flex h-[calc(100dvh-8.25rem)] flex-col md:h-[calc(100dvh-5.25rem)]">
          {store.applications.some((item) => item.status === "erbjuden") ? <OfferBanner /> : null}
          <QueueNudge />
          <header className="mb-3 flex shrink-0 items-end justify-between gap-3">
            <div>
              <p className="text-sm text-soft">{statusLine}</p>
              <h1 className="mt-1 font-serif text-4xl tracking-[-0.03em]">För dig</h1>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <SortMenu />
              <Link href="/filter" className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-4 py-2 text-sm font-medium">
                Filter
                {activeFilterCount(store.filters) > 0 ? <span className="num grid h-5 min-w-5 place-items-center rounded-full bg-ink px-1 text-xs text-paper">{activeFilterCount(store.filters)}</span> : null}
              </Link>
            </div>
          </header>
          {activeChips.length > 0 ? (
            <div className="mb-3 flex shrink-0 flex-wrap gap-2">
              {activeChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={chip.clear}
                  className="rounded-full bg-ink px-3 py-1 text-xs text-paper"
                >
                  {chip.label} · ta bort
                </button>
              ))}
            </div>
          ) : null}
          <div className="min-h-0 flex-1">
            {deck.length === 0 ? (
              <EmptyState
                title={store.listings.some((listing) => passesFilters(listing, store.filters, store.sources)) ? "Du är ikapp" : "Inget matchar filtren"}
                body={
                  store.listings.some((listing) => passesFilters(listing, store.filters, store.sources))
                    ? "Inga fler bostäder just nu. Vi lägger nästa annons överst så fort den publiceras."
                    : "Vidga hyra, område eller inflytt. Bevakningen fortsätter med de filter du sparar."
                }
                action={
                  <Link href="/filter" className="rounded-full bg-ink px-4 py-2 text-sm text-paper">
                    Justera filter
                  </Link>
                }
              />
            ) : (
              <Deck
                listings={deck}
                paused={fullscreen}
                onExpand={openFullscreen}
                onSkip={skipListing}
                onYes={requestApply}
                onApply={applyListing}
                canUndo={canUndo}
                onUndo={undoLast}
                enter={enter}
              />
            )}
          </div>
          <p className="mt-2 hidden shrink-0 text-center text-xs text-faint lg:block">Pil vänster nej · pil höger ja</p>
        </div>
        <div className="sticky top-8 hidden max-h-[calc(100dvh-4rem)] overflow-y-auto lg:block">
          {deck[0] ? <DetailPanel listing={deck[0]} /> : <div className="rounded-3xl border border-dashed border-line px-6 py-16 text-sm text-soft">När en bostad ligger överst syns detaljerna här.</div>}
        </div>
      </div>
    </div>
      {fullscreen ? (
        <FullscreenSwipe
          rootRef={fullscreenRoot}
          listings={deck}
          dialogOpen={dialogOpen}
          onClose={() => setFullscreen(false)}
          onSkip={skipListing}
          onYes={requestApply}
          onApply={applyListing}
          canUndo={canUndo}
          onUndo={undoLast}
          enter={enter}
          overlay={signupFor ? <SignupGate listing={signupFor} onClose={() => setSignupFor(null)} onLeave={leaveForLogin} onSkip={skipListing} onHideLandlord={store.hideSource} /> : null}
        />
      ) : null}
      {signupFor && !fullscreen ? <SignupGate listing={signupFor} onClose={() => setSignupFor(null)} onLeave={leaveForLogin} onSkip={skipListing} onHideLandlord={store.hideSource} /> : null}
      {gate ? (
        <ConnectSheet
          key={gate}
          sourceId={gate}
          listing={store.listings.find((item) => item.id === pendingApply) ?? null}
          open
          intent="signup"
          onClose={() => {
            setGate(null);
            setPendingApply(null);
          }}
        />
      ) : null}
      <ApplicationLimitSheet listing={store.listings.find((item) => item.id === limitId) ?? null} onClose={() => setLimitId(null)} />
      <Paywall open={paywall} onClose={() => setPaywall(false)} />
      <ConfirmApply
        listing={store.listings.find((item) => item.id === confirmId) ?? null}
        onClose={() => setConfirmId(null)}
        onSend={() => {
          if (confirmId) store.apply(confirmId);
          setConfirmId(null);
        }}
      />
      <ConfirmSend
        open={Boolean(sendId)}
        title="Bekräfta innan något skickas"
        body={sendConfirmation(
          store.sources.find((item) => item.id === store.listings.find((listing) => listing.id === sendId)?.sourceId),
          store.listings.find((listing) => listing.id === sendId),
        ) || ""}
        onClose={() => setSendId(null)}
        onSend={() => {
          const listing = store.listings.find((item) => item.id === sendId);
          const source = store.sources.find((item) => item.id === listing?.sourceId);
          const text = sendConfirmation(source, listing);
          if (sendId && text) store.apply(sendId, { confirmation: text });
          setSendId(null);
        }}
      />
      <QasaSend
        listing={store.listings.find((item) => item.id === qasaId) ?? null}
        open={Boolean(qasaId)}
        onClose={() => setQasaId(null)}
      />
      {notice ? (
        <div role="status" className="pointer-events-none fixed inset-x-0 top-4 z-50 flex justify-center px-4 md:top-6">
          <p className="pointer-events-auto max-w-md rounded-full border border-line bg-ink px-4 py-3 text-sm leading-snug text-paper shadow-[0_18px_50px_rgba(28,25,22,0.28)]">{notice}</p>
        </div>
      ) : null}
    </>
  );

  function chips(filters: typeof store.filters) {
    const sources: Record<string, string> = {};
    for (const source of store.sources) sources[source.id] = source.name;
    return filterChips(filters, { sources }).map((chip) => ({
      id: chip.id,
      label: chip.label,
      clear: () => store.setFilters(chip.clear(store.filters)),
    }));
  }
}

function Deck({
  listings,
  paused,
  onExpand,
  onYes,
  onApply,
  onSkip,
  canUndo,
  onUndo,
  enter,
}: {
  listings: Listing[];
  paused: boolean;
  onExpand: () => void;
  onYes: (listing: Listing) => boolean;
  onApply: (id: string) => unknown;
  onSkip: (id: string) => void;
  canUndo: boolean;
  onUndo: () => void;
  enter: { id: string; dir: "yes" | "no" } | null;
}) {
  const [leaving, setLeaving] = useState<{ id: string; dir: "yes" | "no" } | null>(null);
  const deckRef = useRef<HTMLDivElement>(null);
  const top = listings[0];
  const exiting = leaving && top && leaving.id === top.id ? leaving.dir : null;
  const stack = stackOf(listings);

  function setProgress(value: number) {
    deckRef.current?.style.setProperty("--p", String(value));
  }

  function setDragFlag(on: boolean) {
    if (on) deckRef.current?.setAttribute("data-drag", "1");
    else deckRef.current?.removeAttribute("data-drag");
  }

  /** The one entry for Ja/Nej: buttons, keys and a released drag all end here, so they all fly off the same way. */
  function commit(direction: "yes" | "no") {
    if (!top || exiting) return false;
    if (direction === "yes" && !onYes(top)) return false;
    setProgress(1);
    setLeaving({ id: top.id, dir: direction });
    return true;
  }

  // Let the card finish flying, then remove it from the deck. The element is removed (keyed by id), never reused.
  useEffect(() => {
    if (!leaving) return;
    const { id, dir } = leaving;
    const finish = window.setTimeout(() => {
      if (dir === "yes") onApply(id);
      else onSkip(id);
    }, EXIT_MS);
    // If the listing is somehow still on top (the app refused to remove it), bring the card back instead of hiding it.
    const recover = window.setTimeout(() => {
      setLeaving((current) => (current === leaving ? null : current));
      setProgress(0);
    }, EXIT_MS + 600);
    return () => {
      window.clearTimeout(finish);
      window.clearTimeout(recover);
    };
    // onApply/onSkip are read once, when the card has left.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);

  // The card underneath already sits where the top card was by the time the old one is removed: nothing jumps.
  useLayoutEffect(() => {
    setProgress(0);
    setDragFlag(false);
  }, [top?.id]);

  // Load the photos of the next cards before they are needed.
  const preloadKey = listings.slice(1, 6).map((item) => item.id).join("|");
  useEffect(() => {
    const keep: HTMLImageElement[] = [];
    for (const item of listings.slice(1, 6)) {
      const href = listingPhotoSrc(realPhotoSrcs(item.photos)[0]);
      if (!href) continue;
      const img = new Image();
      img.decoding = "async";
      img.src = href;
      keep.push(img);
    }
    return () => {
      keep.length = 0;
    };
    // preloadKey stands for the ids it was built from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preloadKey]);

  useEffect(() => {
    if (paused) return;
    function onKey(event: KeyboardEvent) {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.key === "ArrowRight") commit("yes");
      if (event.key === "ArrowLeft") commit("no");
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // commit is recreated every render together with top and exiting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [top, exiting, paused, onYes]);

  if (!top) return null;

  return (
    <div ref={deckRef} className="deck relative h-full">
      {stack.map((listing, depth) => (
        <div
          key={listing.id}
          className={`deck-layer absolute inset-0${depth > 0 ? " deck-under pointer-events-none" : ""}`}
          style={{ zIndex: 10 - depth, ...(depth > 0 ? ({ "--d": depth } as CSSProperties) : null) }}
          aria-hidden={depth > 0 ? true : undefined}
          inert={depth > 0 ? true : undefined}
        >
          <DeckCard
            listing={listing}
            active={depth === 0}
            exit={depth === 0 ? exiting : null}
            enter={depth === 0 && enter?.id === listing.id ? enter.dir : null}
            canUndo={depth === 0 && canUndo && !exiting}
            onUndo={onUndo}
            onExpand={onExpand}
            onCommit={commit}
            onProgress={setProgress}
            onDragging={setDragFlag}
          />
        </div>
      ))}
    </div>
  );
}

function DeckCard({
  listing: top,
  active,
  exit,
  enter,
  canUndo,
  onUndo,
  onExpand,
  onCommit,
  onProgress,
  onDragging,
}: {
  listing: Listing;
  active: boolean;
  exit: "yes" | "no" | null;
  /** Set when this card was just taken back: it slides in from the side it left. */
  enter: "yes" | "no" | null;
  canUndo: boolean;
  onUndo: () => void;
  onExpand: () => void;
  onCommit: (direction: "yes" | "no") => boolean;
  onProgress: (value: number) => void;
  onDragging: (on: boolean) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [photoIndex, setPhotoIndex] = useState(0);
  const cardRef = useRef<HTMLElement>(null);
  const yesRef = useRef<HTMLDivElement>(null);
  const noRef = useRef<HTMLDivElement>(null);
  const xRef = useRef(0);
  const origin = useRef(0);
  const frame = useRef<number | null>(null);

  /** Moves the card without re-rendering it: the transform is written straight to the element. */
  function paint(x: number) {
    xRef.current = x;
    const node = cardRef.current;
    if (!node) return;
    node.style.transform = x === 0 ? "" : `translate3d(${x}px, 0, 0) rotate(${x / 32}deg)`;
    if (yesRef.current) yesRef.current.style.opacity = String(Math.max(0, Math.min(1, x / 90)));
    if (noRef.current) noRef.current.style.opacity = String(Math.max(0, Math.min(1, -x / 90)));
  }

  useEffect(() => {
    if (exit) paint(exitDistance(exit, window.innerWidth));
    else if (xRef.current !== 0 && !dragging) paint(0);
    // paint only touches refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exit]);

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    [],
  );

  function release(decision: "yes" | "no" | "reset") {
    setDragging(false);
    onDragging(false);
    if (decision === "reset" || !onCommit(decision)) {
      paint(0);
      onProgress(0);
    }
  }

  const busy = dragging || Boolean(exit);

  return (
    <article
      ref={cardRef}
      className={`deck-card flex h-full w-full flex-col overflow-hidden rounded-[28px] border border-line bg-card shadow-[0_18px_50px_rgba(48,36,22,0.08)]${dragging ? " is-dragging" : ""}${enter ? " deck-enter" : ""}`}
      style={enter ? enterStyle(enter) : undefined}
      onPointerDown={
        active
          ? (event) => {
              if (exit) return;
              if (isInteractiveTarget(event.target)) return;
              origin.current = event.clientX;
              setDragging(true);
              onDragging(true);
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          : undefined
      }
      onPointerMove={
        active
          ? (event) => {
              if (!dragging) return;
              const x = event.clientX - origin.current;
              xRef.current = x;
              if (frame.current) return;
              frame.current = requestAnimationFrame(() => {
                frame.current = null;
                paint(xRef.current);
                onProgress(stackProgress(xRef.current));
              });
            }
          : undefined
      }
      onPointerUp={
        active
          ? () => {
              if (!dragging) return;
              if (frame.current) {
                cancelAnimationFrame(frame.current);
                frame.current = null;
              }
              release(decideHorizontal(xRef.current));
            }
          : undefined
      }
      onPointerCancel={
        active
          ? () => {
              if (frame.current) {
                cancelAnimationFrame(frame.current);
                frame.current = null;
              }
              release("reset");
            }
          : undefined
      }
    >
      <PhotoStage
        className="basis-0"
        photos={top.photos}
        index={photoIndex}
        onIndex={setPhotoIndex}
        imageClassName="absolute inset-0 h-full w-full object-cover"
      >
        <button
          id={active ? "helskarm-knapp" : undefined}
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onExpand}
          className={`absolute top-3 right-3 z-20 inline-flex touch-manipulation items-center gap-1.5 rounded-full bg-card/95 px-3 py-1.5 text-sm font-medium text-ink shadow-[0_8px_24px_rgba(28,25,22,0.12)]${busy ? " pointer-events-none opacity-0" : ""}`}
        >
          <IconExpand className="h-4 w-4" />
          Helskärm
        </button>
        {freshness(top.publishedAt) ? (
          <div className="absolute top-3 left-3 z-20">
            <StatusPill tone="ink">{freshness(top.publishedAt)}</StatusPill>
          </div>
        ) : null}
        <div
          ref={yesRef}
          className="pointer-events-none absolute top-4 left-4 z-10 rounded-xl border-2 border-pine px-2 py-1 text-sm font-semibold tracking-wide text-pine"
          style={{ opacity: 0 }}
        >
          JA
        </div>
        <div
          ref={noRef}
          className="pointer-events-none absolute top-14 right-4 z-10 rounded-xl border-2 border-clay px-2 py-1 text-sm font-semibold tracking-wide text-clay"
          style={{ opacity: 0 }}
        >
          NEJ
        </div>
      </PhotoStage>
      <div className="relative z-20 shrink-0 space-y-3 bg-card px-4 pt-4 pb-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">{top.address}</h2>
            <DistanceLine listing={top} />
            <p className="mt-0.5 text-sm text-soft">
              {[top.area, top.city, floorLabel(top.floor, top.floors, top.floorKnown !== false)].filter(Boolean).join(" · ")}
            </p>
          </div>
          <p className="num shrink-0 text-right text-lg font-semibold tracking-tight whitespace-nowrap">{rentText(top)}</p>
        </div>
        <p className="text-sm text-soft">
          {[rokShort(top.rooms), sqmText(top), ...top.features.slice(0, 2)].filter(Boolean).join(" · ")}
        </p>
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="inline-flex min-w-0 items-center gap-2 font-medium">
            <LandlordLogo id={top.sourceId} name={top.sourceName || landlordLabel(top.sourceId)} layout="inline" size={18} />
            <span className="truncate">{top.sourceName || landlordLabel(top.sourceId)}</span>
          </span>
          {allocationLabel(top) ? <span className={top.deadlineAt ? "text-clay" : "text-soft"}>{allocationLabel(top)}</span> : <span />}
        </div>
        <MatchBlock listing={top} />
        <div className="relative z-20 flex items-center justify-between pt-1">
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={!canUndo}
              title="Ångra senaste"
              className="relative z-20 grid h-12 w-12 touch-manipulation place-items-center rounded-full border border-line text-ink transition-opacity disabled:opacity-35"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={onUndo}
              aria-label="Ångra senaste"
            >
              <IconUndo className="h-5 w-5" />
            </button>
            <button type="button" className="relative z-20 grid h-14 w-14 touch-manipulation place-items-center rounded-full border border-line text-sm font-medium" onPointerDown={(event) => event.stopPropagation()} onClick={() => onCommit("no")} aria-label="Nej, hoppa över">
              Nej
            </button>
          </div>
          <Link href={`/bostad?id=${top.id}`} className="relative z-20 touch-manipulation px-1 text-center text-sm leading-tight text-soft" onPointerDown={(event) => event.stopPropagation()}>
            Mer om bostaden
          </Link>
          {top.manualApply ? (
            <a href={top.applyUrl} target="_blank" rel="noreferrer" className="relative z-20 inline-flex h-14 touch-manipulation items-center rounded-full border border-line px-4 text-sm font-medium" onPointerDown={(event) => event.stopPropagation()}>
              Ansök själv
            </a>
          ) : (
            <button type="button" className="relative z-20 grid h-14 w-14 touch-manipulation place-items-center rounded-full bg-pine text-sm font-medium text-white" onPointerDown={(event) => event.stopPropagation()} onClick={() => onCommit("yes")} aria-label="Ja, ansök">
              Ja
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

function enterStyle(dir: "yes" | "no"): CSSProperties {
  const x = exitDistance(dir, typeof window === "undefined" ? 390 : window.innerWidth);
  return { "--enter-x": `${x}px`, "--enter-r": `${x / 32}deg` } as CSSProperties;
}

function MatchBlock({ listing }: { listing: Listing }) {
  const store = useStore();
  const profile = store.user?.profile ?? null;
  const result = assess(listing, profile);
  const connected = store.connections[listing.sourceId]?.status === "connected";
  return (
    <div className="space-y-1 text-sm">
      {result.lines.map((line) => (
        <p key={line.text} className={line.tone === "ok" ? "text-pine" : line.tone === "warn" ? "text-clay" : "text-soft"}>
          {line.text}
        </p>
      ))}
      {!connected && !listing.manualApply ? <p className="text-soft">Koppla {listing.sourceName || sourceName(listing.sourceId)} för att ansöka.</p> : null}
    </div>
  );
}

export function DetailPanel({ listing }: { listing: Listing }) {
  const store = useStore();
  const profile = store.user?.profile ?? null;
  const result = assess(listing, profile);
  const source = store.sources.find((item) => item.id === listing.sourceId);
  return (
    <article className="overflow-hidden rounded-[28px] border border-line bg-card">
      <ListingPhoto src={listing.photos[0]} className="h-64 w-full object-cover" />
      <div className="space-y-4 p-6">
        <div>
          <p className="flex items-center gap-2 text-sm text-soft">
            <LandlordLogo id={listing.sourceId} name={listing.sourceName || source?.name || landlordLabel(listing.sourceId)} layout="inline" size={18} />
            <span className="min-w-0 truncate">{[freshness(listing.publishedAt), listing.sourceName || source?.name].filter(Boolean).join(" · ")}</span>
          </p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">{listing.address}</h2>
          <DistanceLine listing={listing} className="mt-0" />
          <p className="text-soft">{listing.area}, {listing.city}</p>
        </div>
        <p className="num text-3xl font-semibold tracking-tight">{rentText(listing)}<span className="text-base font-normal text-soft"> / mån</span></p>
        <p className="text-sm leading-relaxed text-soft">{listing.description}</p>
        <div className="space-y-1 text-sm">
          {result.lines.map((line) => (
            <p key={line.text} className={line.tone === "ok" ? "text-pine" : line.tone === "warn" ? "text-clay" : "text-soft"}>
              {line.text}
            </p>
          ))}
        </div>
        <Link href={`/bostad?id=${listing.id}`} className="inline-flex text-sm font-medium">
          Öppna hela annonsen
        </Link>
      </div>
    </article>
  );
}

function OfferBanner() {
  const store = useStore();
  const application = store.applications.find((item) => item.status === "erbjuden" && item.respondBy);
  const listing = store.listings.find((item) => item.id === application?.listingId);
  if (!application?.respondBy || !listing) return null;
  return (
    <Link href={`/erbjudande?id=${application.id}`} className="mb-3 block shrink-0 rounded-2xl border border-line bg-card px-4 py-3">
      <p className="text-sm font-medium">Grattis! Du har erbjudits {listing.address}</p>
      <p className="mt-1 text-sm text-soft">
        Svara senast {formatDateTime(application.respondBy)} · <Countdown deadline={application.respondBy} />
      </p>
    </Link>
  );
}

function sourceName(id: string) {
  const names: Record<string, string> = {
    homeq: "HomeQ",
    wahlin: "Wåhlin",
    heimstaden: "Heimstaden",
    akelius: "Akelius",
    qasa: "Qasa",
    bostadsformedlingen: "Bostadsförmedlingen",
    boplats: "Boplats Göteborg",
    boplatssyd: "Boplats Syd",
    uppsala: "Uppsala Bostadsförmedling",
    wallenstam: "Wallenstam",
    stena: "Stena Fastigheter",
  };
  return names[id] ?? id;
}
