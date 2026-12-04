"use client";

import { DistanceLine } from "@/components/distance-line";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Boot } from "@/components/boot";
import { ReviewApplicationAction } from "@/components/review-prompt";
import { LandlordIdentity, LandlordLogo } from "@/components/landlord-logo";
import { Countdown } from "@/components/countdown";
import { EmptyState, Segmented, StatusPill, Switch, cx } from "@/components/ui";
import { formatDate, formatDateTime, formatNumber, kr, monthYear, relative, rokShort } from "@/lib/format";
import { activeForSource, applicationLimit, limitCounter } from "@/lib/limits";
import { landlordLabel } from "@/lib/landlord-logos";
import { queueAlert, queuePlace } from "@/lib/profile";
import { useStore } from "@/lib/store";
import type { Application, AppStatus, Queue } from "@/lib/types";
import { cloudReady } from "@/lib/landlord-cloud";
import { supportFetch } from "@/lib/support-client";
import { deliveryLabel } from "@/lib/delivery";

const STATUS: Record<AppStatus, { label: string; tone: "info" | "gold" | "pine" | "danger" }> = {
  skickad: { label: "Skickad", tone: "info" },
  visning: { label: "Visning", tone: "gold" },
  erbjuden: { label: "Erbjuden", tone: "pine" },
  accepterad: { label: "Accepterad", tone: "pine" },
  avbojd: { label: "Avböjd", tone: "danger" },
  kontrakt: { label: "Kontrakt", tone: "pine" },
  nekad: { label: "Nekad", tone: "danger" },
  aterkallad: { label: "Tillbakadragen", tone: "danger" },
};

const DELIVERY_TONE = { queued: "info", sent: "info", waiting: "gold", not_sent: "danger", cancelled: "danger" } as const;

/** Before the landlord answers, the pill shows what really happened to the application (GB-62). */
function pillFor(application: Application) {
  const label = deliveryLabel(application);
  if (label && application.delivery && (application.status === "skickad" || application.status === "aterkallad")) {
    return { label, tone: DELIVERY_TONE[application.delivery] };
  }
  return STATUS[application.status];
}

const OFFER_STATUS = new Set<AppStatus>(["erbjuden", "accepterad", "avbojd", "kontrakt"]);

function OfferTrail({ status }: { status: AppStatus }) {
  if (!OFFER_STATUS.has(status)) return null;
  const steps = status === "avbojd" ? ["Erbjuden", "Avböjd"] : ["Erbjuden", "Accepterad", "Kontrakt"];
  const current = status === "erbjuden" ? 0 : status === "accepterad" || status === "avbojd" ? 1 : 2;
  return (
    <p className="mt-2 text-xs">
      {steps.map((label, index) => (
        <span key={label} className={index <= current ? "font-medium text-ink" : "text-faint"}>
          {index > 0 ? " → " : ""}
          {label}
        </span>
      ))}
    </p>
  );
}

function TrackerInner() {
  const store = useStore();
  const params = useSearchParams();
  const initial = params.get("flik") === "koer" ? "koer" : "ansokningar";
  const [tab, setTab] = useState(initial);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Koll · Blixtbo";
  }, []);

  const autoKeep = store.prefs.keepQueues !== false;
  const warnings = store.queues
    .map((queue) => ({ queue, place: queuePlace(queue, autoKeep), alert: queueAlert(queue) }))
    .filter((item) => item.place.badge === "Betala årsavgift" || item.place.badge === "BankID behövs");

  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8 md:py-10">
      <p className="text-sm text-soft">Ansökningar och köer</p>
      <h1 className="mt-1 font-serif text-4xl tracking-[-0.03em]">Koll</h1>
      <p className="mt-2 max-w-lg text-sm leading-relaxed text-soft">
        Allt du har sökt, och varje kö du står i. Varningarna kommer innan kötiden kan nollställas.
      </p>
      <ApplicationCounters />
      {warnings.length > 0 ? (
        <div className="mt-5 space-y-2">
          {warnings.map(({ queue, place, alert }) => (
            <button
              key={queue.id}
              type="button"
              onClick={() => setTab("koer")}
              className={cx(
                "block w-full rounded-2xl px-4 py-3 text-left text-sm leading-relaxed",
                place.badge === "BankID behövs" ? "bg-danger-soft text-danger" : "bg-clay-soft text-clay",
              )}
            >
              <span className="font-medium">{queue.name}. </span>
              {place.badge === "BankID behövs"
                ? `BankID behövs. Det godkänner du själv på mobilen, Blixtbo kan inte legitimera dig. Annars kan ${queue.days ? `${formatNumber(queue.days)} ködagar` : "platsen"} nollställas.`
                : alert?.text}
            </button>
          ))}
        </div>
      ) : null}
      <div className="mt-6">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { id: "ansokningar", label: `Ansökningar ${store.applications.length}` },
            { id: "koer", label: `Köer ${store.queues.length}` },
          ]}
        />
      </div>
      <div className="mt-5 space-y-3">
        {tab === "ansokningar" ? (
          store.applications.length === 0 ? (
            <EmptyState
              title="Inga ansökningar ännu"
              body="När du svarar ja på en bostad hamnar den här, med status från hyresvärden."
              action={<Link href="/hem" className="rounded-full bg-ink px-4 py-2 text-sm text-paper">Till flödet</Link>}
            />
          ) : (
            <>
              <WaitingList />
              {store.applications.map((application) => {
              const listing = store.listings.find((item) => item.id === application.listingId);
              // GB-62: a real application says "Köad" / "Väntar på dig" until the landlord really has it.
              const status = pillFor(application);
              const expanded = open === application.id;
              if (!listing) return null;
              return (
                <article key={application.id} className="rounded-3xl border border-line bg-card p-4">
                  <button type="button" className="w-full text-left" onClick={() => setOpen(expanded ? null : application.id)}>
                    <div className="flex items-start justify-between gap-3">
                      <StatusPill tone={status.tone}>{status.label}</StatusPill>
                      <span className="text-xs text-faint">{relative(application.eventAt)}</span>
                    </div>
                    <LandlordIdentity
                      id={listing.sourceId}
                      name={listing.sourceName || landlordLabel(listing.sourceId)}
                      size={36}
                      className="mt-3"
                      nameClassName="text-sm font-medium"
                    />
                    <h2 className="mt-2 text-lg font-semibold tracking-tight">{listing.address}</h2>
                    <DistanceLine listing={listing} className="mt-0.5" />
                    <p className="mt-1 text-sm text-soft">
                      {listing.area} · {rokShort(listing.rooms)} · {kr(listing.rent)}
                    </p>
                    <p className="mt-2 text-sm">
                      {application.minutesAfterPublish < 60
                        ? `${application.minutesAfterPublish} min efter publicering`
                        : `${Math.round(application.minutesAfterPublish / 60)} tim efter publicering`}
                      {" · "}
                      {application.position === 1 ? "plats 1" : `plats ${application.position}`}
                    </p>
                    <OfferTrail status={application.status} />
                  </button>
                  <div className="empty:hidden mt-3">
                    <ReviewApplicationAction applicationId={application.id} status={application.status} />
                  </div>
                  {expanded ? (
                    <div className="mt-4 border-t border-line pt-4">
                      <p className="text-sm leading-relaxed text-soft">{application.note}</p>
                      {application.viewingAt ? (
                        <p className="mt-2 text-sm font-medium">Visning {formatDateTime(application.viewingAt)}</p>
                      ) : null}
                      {application.respondBy && application.status === "erbjuden" ? (
                        <p className="mt-2 text-sm font-medium text-clay">Svara senast {formatDateTime(application.respondBy)} · <Countdown deadline={application.respondBy} /></p>
                      ) : null}
                      <ol className="mt-4 space-y-3 text-sm">
                        <li className="flex justify-between gap-4">
                          <span>Publicerad</span>
                          <span className="text-soft">{relative(new Date(new Date(application.appliedAt).getTime() - application.minutesAfterPublish * 60000).toISOString())}</span>
                        </li>
                        <li className="flex justify-between gap-4">
                          <span>{application.delivery && application.delivery !== "sent" ? "Ansökan gjord i Blixtbo" : "Ansökan skickad"}</span>
                          <span className="text-soft">{formatDateTime(application.appliedAt)}</span>
                        </li>
                        {application.status !== "skickad" ? (
                          <li className="flex justify-between gap-4">
                            <span>{status.label}</span>
                            <span className="text-soft">{formatDateTime(application.eventAt)}</span>
                          </li>
                        ) : null}
                      </ol>
                      <Link href={OFFER_STATUS.has(application.status) ? `/erbjudande?id=${application.id}` : `/bostad?id=${listing.id}`} className="mt-4 inline-block text-sm font-medium">
                        {OFFER_STATUS.has(application.status) ? "Öppna erbjudandet" : "Visa bostad"}
                      </Link>
                    </div>
                  ) : null}
                </article>
              );
            })}
            </>
          )
        ) : store.queues.length === 0 ? (
          <>
            <SavedQueues />
          </>
        ) : (
          <>
            <SavedQueues />
            <QueueKeep storeKeep={store.prefs.keepQueues !== false} queues={store.queues} onToggle={() => store.setPrefs({ keepQueues: store.prefs.keepQueues === false })} />
            {store.queues.map((queue) => {
              const place = queuePlace(queue, store.prefs.keepQueues !== false);
              return (
                <article key={queue.id} className="rounded-3xl border border-line bg-card p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <LandlordLogo id={queue.sourceId} name={queue.name} size={48} />
                      <div className="min-w-0">
                        <h2 className="text-lg font-semibold tracking-tight">{queue.name}</h2>
                        <p className="text-sm text-soft">{queue.city} · i kön sedan {monthYear(queue.since)}</p>
                      </div>
                    </div>
                    <p className="num text-right text-2xl font-semibold tracking-tight">
                      {queue.days != null ? formatNumber(queue.days) : queue.points != null ? formatNumber(queue.points) : "–"}
                      <span className="mt-1 block text-xs font-normal text-soft">{queue.days != null ? "dagar" : "poäng"}</span>
                    </p>
                  </div>
                  <div className="mt-3">
                    <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", place.secured ? "bg-pine-soft text-pine-deep" : "bg-clay-soft text-clay")}>
                      <span className={cx("h-2 w-2 rounded-full", place.secured ? "bg-pine" : "bg-clay")} />
                      {place.badge}
                    </span>
                    <p className="mt-2 text-sm">{place.status}</p>
                    <p className="mt-1 text-sm leading-relaxed text-soft">{place.detail}</p>
                  </div>
                  <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                    <div className="rounded-2xl bg-paper px-3 py-2">
                      <dt className="text-xs text-soft">Årsavgift</dt>
                      <dd className="mt-1">{queue.feeKr ? `${kr(queue.feeKr)}${queue.feeDue ? ` · ${formatDate(queue.feeDue)}` : ""}` : "Ingen avgift"}</dd>
                    </div>
                    <div className="rounded-2xl bg-paper px-3 py-2">
                      <dt className="text-xs text-soft">Förnyelse</dt>
                      <dd className="mt-1">{queue.renewDue ? formatDate(queue.renewDue) : queue.nextRenewal ? formatDate(queue.nextRenewal) : "Ingen spärr"}</dd>
                    </div>
                  </dl>
                </article>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

type SavedQueue = {
  id: string;
  name: string;
  points: number | null;
  queueDays: number | null;
  renewBy: string | null;
  feeDue: string | null;
  reminders: boolean;
  next: { label: string; date: string; daysLeft: number | null } | null;
};

/** GB-64: the queues the person saved themselves (points, renewal and fee dates). The server keeps them and reminds 14, 7 and 1 day before. */
function SavedQueues() {
  const [rows, setRows] = useState<SavedQueue[] | null>(null);
  useEffect(() => {
    if (!cloudReady()) return;
    let alive = true;
    void supportFetch("/bot/overview")
      .then(({ response, data }) => {
        if (alive) setRows(response.ok && Array.isArray((data as { queues?: unknown }).queues) ? ((data as { queues: SavedQueue[] }).queues) : []);
      })
      .catch(() => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, []);
  if (!cloudReady()) {
    return <EmptyState title="Inga köer sparade" body="Logga in för att spara din kö, dina poäng och förnyelsedatum. Då påminner vi dig i tid." />;
  }
  if (rows === null) return null;
  if (rows.length === 0) {
    return (
      <EmptyState
        title="Inga köer sparade"
        body="Lägg till din kö med poäng och förnyelsedatum. Vi påminner dig 14, 7 och 1 dag innan."
        action={<Link href="/bot" className="rounded-full bg-ink px-4 py-2 text-sm text-paper">Lägg till en kö</Link>}
      />
    );
  }
  return (
    <div className="space-y-3">
      {rows.map((queue) => (
        <article key={queue.id} className="rounded-3xl border border-line bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight">{queue.name}</h2>
            <p className="num text-right text-2xl font-semibold tracking-tight">
              {queue.points != null ? formatNumber(queue.points) : queue.queueDays != null ? formatNumber(queue.queueDays) : "–"}
              <span className="mt-1 block text-xs font-normal text-soft">{queue.points != null ? "poäng" : "dagar"}</span>
            </p>
          </div>
          <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
            <div className="rounded-2xl bg-paper px-3 py-2">
              <dt className="text-xs text-soft">Förnyelse</dt>
              <dd className="mt-1">{queue.renewBy ? formatDate(queue.renewBy) : "Inget datum sparat"}</dd>
            </div>
            <div className="rounded-2xl bg-paper px-3 py-2">
              <dt className="text-xs text-soft">Årsavgift</dt>
              <dd className="mt-1">{queue.feeDue ? formatDate(queue.feeDue) : "Inget datum sparat"}</dd>
            </div>
          </dl>
          <p className="mt-3 text-sm text-soft">
            {queue.reminders ? "Påminnelser är på." : "Påminnelser är av."}{" "}
            <Link href="/bot" className="underline">Ändra</Link>
          </p>
        </article>
      ))}
      <Link href="/bot" className="inline-block text-sm text-pine underline">Lägg till en kö till</Link>
    </div>
  );
}

function ApplicationCounters() {
  const store = useStore();
  const rows = store.sources.flatMap((source) => {
    if (applicationLimit(source) == null) return [];
    const connected = store.connections[source.id]?.status === "connected";
    const count = activeForSource(store.applications, store.listings, source.id).length;
    if (!connected && count === 0) return [];
    return [{ id: source.id, name: source.name, label: limitCounter(source, count) }];
  });
  if (rows.length === 0) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {rows.map((row) => (
        <p key={row.id} className="inline-flex items-center gap-2 rounded-full bg-paper-deep px-3 py-1 text-sm text-ink">
          <LandlordLogo id={row.id} name={row.name} layout="inline" size={16} />
          {row.label}
        </p>
      ))}
    </div>
  );
}

function WaitingList() {
  const store = useStore();
  if (store.waiting.length === 0) return null;
  return (
    <section className="rounded-3xl border border-line bg-card p-4">
      <h2 className="text-sm font-medium">Väntar på plats</h2>
      <ul className="mt-3 space-y-3">
        {store.waiting.map((spot) => {
          const listing = store.listings.find((item) => item.id === spot.listingId);
          const source = store.sources.find((item) => item.id === spot.sourceId);
          if (!listing) return null;
          return (
            <li key={spot.listingId} className="text-sm">
              <Link href={`/bostad?id=${listing.id}`} className="font-medium">{listing.address}</Link>
              <DistanceLine listing={listing} className="mt-0" />
              <p className="mt-0.5 flex items-center gap-2 text-soft">
                {source ? <LandlordLogo id={source.id} name={source.name} layout="inline" size={16} /> : null}
                <span>{source?.name}. Vi säger till när en ansökan avslutas och en plats öppnas.</span>
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function QueueKeep({
  storeKeep,
  queues,
  onToggle,
}: {
  storeKeep: boolean;
  queues: Queue[];
  onToggle: () => void;
}) {
  const secured = queues.filter((queue) => queuePlace(queue, storeKeep).secured).length;
  return (
    <section className="rounded-3xl border border-line bg-card p-4">
      <h2 className="text-sm font-medium">Behåll din plats</h2>
      <p className="mt-1 text-sm leading-relaxed text-soft">
        En missad förnyelse kan nollställa flera års kötid. Blixtbo loggar in och bekräftar intresset i den takt varje kö kräver.
      </p>
      <div className="mt-4 flex items-center justify-between gap-4 border-t border-line pt-3">
        <p className="text-sm font-medium">Håll mina köplatser aktiva automatiskt</p>
        <Switch on={storeKeep} label="Håll mina köplatser aktiva automatiskt" onClick={onToggle} />
      </div>
      <p className={cx("mt-3 text-sm", secured === queues.length && storeKeep ? "text-pine" : "text-soft")}>
        {storeKeep ? `${secured} av ${queues.length} platser är säkrade` : "Automatiken är av. Du förnyar själv."}
      </p>
    </section>
  );
}

export function Tracker() {
  return (
    <Suspense fallback={<Boot />}>
      <TrackerInner />
    </Suspense>
  );
}
