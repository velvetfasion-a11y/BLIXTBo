"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Field, StatusPill, Switch, TextArea, cx } from "@/components/ui";
import {
  BOT_BUTTONS,
  BOT_GREETING,
  QUEUE_CATALOG,
  botMatches,
  catalogEntry,
  composeDraft,
  daysText,
  listingUrl,
  missingQueues,
  type BotAccount,
  type BotDraft,
  type BotIntent,
  type BotOverview,
  type BotQueue,
  type BotReply,
} from "@/lib/bostadsbot";
import { formatLongDate, kr, relative, rokShort } from "@/lib/format";
import { passesFilters } from "@/lib/profile";
import { useStore } from "@/lib/store";
import { supportFetch as rawFetch } from "@/lib/support-client";
import type { Listing } from "@/lib/types";

let authReady: Promise<void> | null = null;

/** Wait once for Firebase to restore the session, so a fresh page load does not get a 401. */
async function supportFetch(path: string, init: RequestInit = {}) {
  authReady ??= import("@/lib/firebase/client")
    .then(async (firebase) => {
      if (firebase.firebaseConfigured()) await firebase.firebaseAuth().authStateReady();
    })
    .catch(() => undefined);
  await authReady;
  return rawFetch(path, init);
}

const PRIVACY = "Jag ser aldrig dina lösenord. Du loggar in själv på sidans egen inloggning, och BankID godkänner du alltid själv.";

function useBotData(enabled: boolean) {
  const [data, setData] = useState<BotOverview | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const { response, data: body, detail } = await supportFetch("/bot/overview");
      if (!response.ok) {
        setError(response.status === 401 ? "Logga in igen för att använda Bostadsboten." : detail || "Bostadsboten svarar inte just nu.");
        return;
      }
      setError("");
      setData(body as BotOverview);
    } catch {
      setError("Bostadsboten svarar inte just nu.");
    }
  }, [enabled]);
  useEffect(() => {
    let stop = false;
    if (enabled) {
      void supportFetch("/bot/overview")
        .then(({ response, data: body, detail }) => {
          if (stop) return;
          if (!response.ok) {
            setError(response.status === 401 ? "Logga in igen för att använda Bostadsboten." : detail || "Bostadsboten svarar inte just nu.");
            return;
          }
          setData(body as BotOverview);
        })
        .catch(() => {
          if (!stop) setError("Bostadsboten svarar inte just nu.");
        });
    }
    return () => {
      stop = true;
    };
  }, [enabled]);
  return { data, error, reload };
}

type ChatItem = { id: string; from: "bot" | "user"; text: string; reply?: BotReply };

let counter = 0;
const nextId = () => `m${Date.now()}-${(counter += 1)}`;

export function BotPage() {
  const store = useStore();
  const demo = Boolean(store.user?.demo);
  useEffect(() => {
    document.title = "Bostadsboten · Blixtbo";
  }, []);
  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-6 md:px-8 md:py-10">
      <p className="text-sm text-soft">Din egen assistent</p>
      <h1 className="mt-1 font-serif text-4xl tracking-[-0.03em]">Bostadsboten</h1>
      <p className="mt-2 max-w-lg text-sm leading-relaxed text-soft">
        Håller dina köer vid liv, påminner dig innan något går ut och gör ansökningsutkast som du skickar själv.
      </p>
      {demo ? (
        <p className="mt-6 rounded-3xl border border-line bg-card px-4 py-4 text-sm leading-relaxed text-soft">
          Exempelkontot ligger bara i webbläsaren. Logga in med ett riktigt konto för att använda Bostadsboten.
        </p>
      ) : (
        <BotChat />
      )}
    </div>
  );
}

export function BotChat({ compact = false, onSupport }: { compact?: boolean; onSupport?: () => void }) {
  const store = useStore();
  const enabled = Boolean(store.user && !store.user.demo);
  const { data, error, reload } = useBotData(enabled);
  const [items, setItems] = useState<ChatItem[]>(() => [
    { id: "hello", from: "bot", text: BOT_GREETING, reply: { intent: "unknown", reply: BOT_GREETING, buttons: Object.keys(BOT_BUTTONS).filter((key) => key !== "support"), patch: null } },
  ]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [chatError, setChatError] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (items.length > 1) endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [items.length]);

  async function ask(input: { message?: string; action?: string }) {
    if (busy) return;
    const label = input.action ? BOT_BUTTONS[input.action] ?? input.action : (input.message ?? "").trim();
    if (!label) return;
    if (input.action === "support" && onSupport) {
      onSupport();
      return;
    }
    setBusy(true);
    setChatError("");
    setItems((current) => [...current, { id: nextId(), from: "user", text: label }]);
    try {
      const { response, data: body, detail } = await supportFetch("/bot/chat", { method: "POST", body: JSON.stringify(input) });
      if (!response.ok) {
        setChatError(response.status === 401 ? "Logga in igen för att chatta med Bostadsboten." : detail || "Det gick inte att svara just nu.");
        return;
      }
      const reply = body as BotReply;
      setItems((current) => [...current, { id: nextId(), from: "bot", text: reply.reply, reply }]);
      if (input.message) setDraft("");
      if (["queues", "reminders", "missing", "drafts"].includes(reply.intent)) void reload();
    } catch {
      setChatError("Det gick inte att svara just nu.");
    } finally {
      setBusy(false);
    }
  }

  if (!enabled) {
    return (
      <p className="mt-4 text-sm leading-relaxed text-soft">
        <Link href="/" className="font-medium text-pine">
          Logga in
        </Link>{" "}
        för att använda Bostadsboten.
      </p>
    );
  }

  const last = [...items].reverse().find((item) => item.from === "bot");

  return (
    <section className={cx("mt-6 rounded-3xl border border-line bg-card", compact ? "px-3 py-3" : "px-4 py-4")} aria-label="Bostadsboten">
      <Summary data={data} onPick={(action) => void ask({ action })} />
      {error ? (
        <p className="mt-3 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <ol className="mt-4 space-y-3" aria-live="polite">
        {items.map((item) => (
          <li key={item.id} className={item.from === "user" ? "ml-10 rounded-2xl bg-ink px-3 py-2 text-paper" : "mr-6 rounded-2xl border border-line bg-paper px-3 py-2"}>
            <p className={item.from === "user" ? "text-xs text-paper/70" : "text-xs text-soft"}>{item.from === "user" ? "Du" : "Bostadsboten"}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{item.text}</p>
            {item === last && item.reply ? (
              <IntentPanel reply={item.reply} data={data} reload={reload} onSupport={onSupport} />
            ) : null}
          </li>
        ))}
      </ol>
      <div ref={endRef} />
      {last?.reply && last.reply.buttons.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {last.reply.buttons.map((button) => (
            <button
              key={button}
              type="button"
              disabled={busy}
              onClick={() => void ask({ action: button })}
              className="rounded-full border border-line bg-paper px-3 py-1.5 text-sm font-medium hover:bg-paper-deep disabled:opacity-40"
            >
              {BOT_BUTTONS[button] ?? button}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="mt-4 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void ask({ message: draft });
        }}
      >
        <label className="flex-1">
          <span className="sr-only">Skriv till Bostadsboten</span>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Skriv, t.ex. ”maxhyra 9000” eller ”vilka köer saknar jag?”"
            className="h-11 w-full rounded-2xl border border-line bg-paper px-4 text-sm outline-none focus:border-ink"
            maxLength={1000}
            autoComplete="off"
          />
        </label>
        <Button type="submit" disabled={busy || draft.trim().length === 0}>
          {busy ? "…" : "Skicka"}
        </Button>
      </form>
      {chatError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {chatError}
        </p>
      ) : null}
      <p className="mt-3 text-xs leading-relaxed text-faint">{PRIVACY}</p>
    </section>
  );
}

function Summary({ data, onPick }: { data: BotOverview | null; onPick: (action: string) => void }) {
  if (!data) return <p className="text-sm text-soft">Hämtar dina köer…</p>;
  const urgent = data.queues.filter((queue) => queue.state === "urgent" || queue.state === "overdue").length;
  const drafts = data.drafts.filter((item) => item.status === "draft").length;
  const cells = [
    { action: "queues", value: data.queues.length, label: data.queues.length === 1 ? "kö" : "köer" },
    { action: "reminders", value: data.reminders.length, label: urgent ? `påminnelser, ${urgent} brådskande` : "påminnelser" },
    { action: "drafts", value: drafts, label: "utkast" },
  ];
  return (
    <div className="grid grid-cols-3 gap-2">
      {cells.map((cell) => (
        <button key={cell.action} type="button" onClick={() => onPick(cell.action)} className="rounded-2xl bg-paper px-3 py-2 text-left">
          <span className="num block text-xl font-semibold">{cell.value}</span>
          <span className="block text-xs leading-snug text-soft">{cell.label}</span>
        </button>
      ))}
    </div>
  );
}

function IntentPanel({ reply, data, reload, onSupport }: { reply: BotReply; data: BotOverview | null; reload: () => Promise<void>; onSupport?: () => void }) {
  const intent: BotIntent = reply.intent;
  if (intent === "queues") return <QueuesPanel data={data} reload={reload} />;
  if (intent === "reminders") return <RemindersPanel data={data} />;
  if (intent === "missing") return <MissingPanel data={data} reload={reload} />;
  if (intent === "matches") return <MatchesPanel reload={reload} />;
  if (intent === "drafts") return <DraftsPanel data={data} reload={reload} />;
  if (intent === "search") return <SearchPanel patch={reply.patch} />;
  if (intent === "accounts") return <AccountsPanel />;
  if (intent === "support")
    return onSupport ? (
      <Button size="sm" variant="outline" className="mt-3" onClick={onSupport}>
        Skriv till support
      </Button>
    ) : (
      <Link href="/hjalp" className="mt-3 inline-block text-sm font-medium text-pine">
        Till Hjälp & support
      </Link>
    );
  return null;
}

/* ---------------- queues ---------------- */

const STATE_TONE: Record<BotQueue["state"], "pine" | "gold" | "danger" | "clay" | "info"> = {
  ok: "pine",
  soon: "gold",
  urgent: "clay",
  overdue: "danger",
  no_date: "info",
};

function QueuesPanel({ data, reload }: { data: BotOverview | null; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<BotQueue | "new" | null>(null);
  if (!data) return null;
  return (
    <div className="mt-3 space-y-2">
      {data.queues.map((queue) => (
        <QueueRow key={queue.id} queue={queue} onEdit={() => setEditing(queue)} reload={reload} />
      ))}
      {editing ? (
        <QueueForm initial={editing === "new" ? null : editing} onDone={() => { setEditing(null); void reload(); }} />
      ) : (
        <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
          Lägg till en kö
        </Button>
      )}
    </div>
  );
}

function QueueRow({ queue, onEdit, reload }: { queue: BotQueue; onEdit: () => void; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    await supportFetch(`/bot/queues/${queue.id}`, { method: "PUT", body: JSON.stringify(body) }).catch(() => null);
    await reload();
    setBusy(false);
  }
  async function remove() {
    if (!window.confirm(`Ta bort ${queue.name} från Bostadsboten? Din plats i själva kön påverkas inte.`)) return;
    setBusy(true);
    await supportFetch(`/bot/queues/${queue.id}`, { method: "DELETE" }).catch(() => null);
    await reload();
    setBusy(false);
  }
  const amount = [queue.points !== null ? `${queue.points} poäng` : "", queue.queueDays !== null ? `${queue.queueDays} ködagar` : ""].filter(Boolean).join(" · ");
  return (
    <article className="rounded-2xl border border-line bg-card px-3 py-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{queue.name}</p>
          <p className="mt-0.5 text-xs text-soft">{amount || "Poäng och ködagar inte ifyllda"}{queue.connected ? " · Inloggad via säkert fönster" : ""}</p>
        </div>
        <StatusPill tone={STATE_TONE[queue.state]}>
          {queue.next ? daysText(queue.next.daysLeft) : "Inget datum"}
        </StatusPill>
      </div>
      {queue.next ? (
        <p className={cx("mt-2 text-sm", queue.state === "overdue" || queue.state === "urgent" ? "font-medium text-clay" : "text-ink")}>
          {queue.next.label} senast {formatLongDate(queue.next.date)}
        </p>
      ) : (
        <p className="mt-2 text-sm text-soft">Lägg in datumet då kön ska förnyas, så påminner jag dig.</p>
      )}
      {queue.note ? <p className="mt-1 text-xs text-soft">{queue.note}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {queue.url ? (
          <a href={queue.url} target="_blank" rel="noopener noreferrer" className="rounded-full bg-ink px-3 py-1.5 text-sm text-paper">
            Logga in själv
          </a>
        ) : null}
        <Button size="sm" variant="outline" onClick={onEdit} disabled={busy}>
          Ändra
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void remove()} disabled={busy}>
          Ta bort
        </Button>
        <span className="ml-auto">
          <Switch on={queue.reminders} label="Påminnelser" onClick={() => void patch({ reminders: !queue.reminders })} />
        </span>
      </div>
    </article>
  );
}

function QueueForm({ initial, preset, onDone }: { initial: BotQueue | null; preset?: string; onDone: () => void }) {
  const store = useStore();
  const startSource = initial?.sourceId ?? preset ?? "";
  const fromKoll = store.queues.find((queue) => queue.sourceId === startSource);
  const [sourceId, setSourceId] = useState(startSource || QUEUE_CATALOG[0].id);
  const [name, setName] = useState(initial?.name ?? catalogEntry(startSource)?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? catalogEntry(startSource)?.loginUrl ?? "");
  const [points, setPoints] = useState(initial?.points?.toString() ?? fromKoll?.points?.toString() ?? "");
  const [queueDays, setQueueDays] = useState(initial?.queueDaysEntered ? String(initial.queueDays ?? "") : "");
  const [since, setSince] = useState(initial?.since ?? fromKoll?.since ?? "");
  const [renewBy, setRenewBy] = useState(initial?.renewBy ?? "");
  const [loginBy, setLoginBy] = useState(initial?.loginBy ?? "");
  const [feeDue, setFeeDue] = useState(initial?.feeDue ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function pick(id: string) {
    setSourceId(id);
    const entry = catalogEntry(id);
    if (entry) {
      setName(entry.name);
      setUrl(entry.loginUrl);
    } else {
      setName("");
      setUrl("");
    }
  }

  async function save() {
    setBusy(true);
    setError("");
    const body = { sourceId, name, url, points, queueDays, since, renewBy, loginBy, feeDue, note };
    try {
      const { response, detail } = await supportFetch(initial ? `/bot/queues/${initial.id}` : "/bot/queues", {
        method: initial ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setError(detail || "Det gick inte att spara.");
        return;
      }
      onDone();
    } catch {
      setError("Det gick inte att spara.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-2xl border border-line bg-paper px-3 py-3">
      <p className="text-sm font-medium">{initial ? `Ändra ${initial.name}` : "Lägg till en kö du står i"}</p>
      {!initial ? (
        <label className="block">
          <span className="text-sm font-medium">Kö</span>
          <select value={sourceId} onChange={(event) => pick(event.target.value)} className="mt-2 h-12 w-full rounded-2xl border border-line bg-card px-3 text-base">
            {QUEUE_CATALOG.filter((item) => item.hasQueue).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            <option value="annan">Annan kö</option>
          </select>
        </label>
      ) : null}
      {sourceId === "annan" || initial ? <Field label="Namn" value={name} onChange={(event) => setName(event.target.value)} placeholder="Till exempel Familjebostäder" /> : null}
      {sourceId === "annan" || initial ? <Field label="Länk till Mina sidor (valfritt)" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" /> : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Poäng" inputMode="numeric" value={points} onChange={(event) => setPoints(event.target.value.replace(/\D/g, ""))} />
        <Field label="Ködagar" inputMode="numeric" value={queueDays} onChange={(event) => setQueueDays(event.target.value.replace(/\D/g, ""))} hint="Tomt = räknas från datumet nedan" />
      </div>
      <Field label="Står i kön sedan" type="date" value={since} onChange={(event) => setSince(event.target.value)} />
      <Field label="Förnya kön senast" type="date" value={renewBy} onChange={(event) => setRenewBy(event.target.value)} />
      <Field label="Logga in senast" type="date" value={loginBy} onChange={(event) => setLoginBy(event.target.value)} hint="Om kön kräver att du loggar in med jämna mellanrum" />
      <Field label="Betala köavgiften senast" type="date" value={feeDue} onChange={(event) => setFeeDue(event.target.value)} />
      <TextArea label="Anteckning (valfritt)" value={note} onChange={(event) => setNote(event.target.value)} className="min-h-16" />
      <p className="text-xs leading-relaxed text-soft">Datumen hittar du på köns Mina sidor. Jag påminner dig 14, 7 och 1 dag innan.</p>
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void save()} disabled={busy || (sourceId === "annan" && name.trim().length < 2)}>
          {busy ? "Sparar…" : "Spara"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </div>
  );
}

function RemindersPanel({ data }: { data: BotOverview | null }) {
  if (!data) return null;
  return (
    <div className="mt-3 space-y-2">
      {data.reminders.length === 0 ? <p className="text-sm text-soft">Inga datum inom 30 dagar.</p> : null}
      {data.reminders.map((queue) => (
        <p key={queue.id} className={cx("rounded-2xl px-3 py-2 text-sm", queue.state === "overdue" || queue.state === "urgent" ? "bg-clay-soft text-clay" : "bg-card")}>
          <span className="font-medium">{queue.name}: </span>
          {queue.next ? `${queue.next.label.toLowerCase()} senast ${formatLongDate(queue.next.date)} (${daysText(queue.next.daysLeft)})` : ""}
        </p>
      ))}
      <p className="text-xs text-soft">
        Påminnelserna kommer under{" "}
        <Link href="/notiser" className="font-medium text-pine">
          Notiser
        </Link>
        {data.mailEnabled ? " och till din e-post." : "."}
      </p>
    </div>
  );
}

function MissingPanel({ data, reload }: { data: BotOverview | null; reload: () => Promise<void> }) {
  const store = useStore();
  const [adding, setAdding] = useState<string | null>(null);
  if (!data) return null;
  const have = [...data.queues.map((queue) => queue.sourceId), ...data.connected];
  const region = store.user?.profile.currentCity || "Stockholm";
  const list = missingQueues(have, region);
  if (list.length === 0) return <p className="mt-3 text-sm text-soft">Du står redan i alla köer jag känner till.</p>;
  return (
    <div className="mt-3 space-y-2">
      {list.map((item) => (
        <article key={item.id} className="rounded-2xl border border-line bg-card px-3 py-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-medium">{item.name}</p>
              <p className="mt-0.5 text-xs text-soft">
                {item.kind} · {item.region}
                {item.bankId ? " · BankID" : ""}
              </p>
            </div>
          </div>
          <p className="mt-2 text-sm text-soft">{item.note}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a href={item.signupUrl} target="_blank" rel="noopener noreferrer" className="rounded-full bg-ink px-3 py-1.5 text-sm text-paper">
              Skapa konto på {item.name}
            </a>
            {item.hasQueue ? (
              <Button size="sm" variant="outline" onClick={() => setAdding(item.id)}>
                Jag har gått med
              </Button>
            ) : null}
          </div>
          {adding === item.id ? (
            <div className="mt-3">
              <QueueForm initial={null} preset={item.id} onDone={() => { setAdding(null); void reload(); }} />
            </div>
          ) : null}
        </article>
      ))}
      <p className="text-xs leading-relaxed text-soft">Du skapar kontot själv på den officiella sidan. Blixtbo ser aldrig ditt lösenord.</p>
    </div>
  );
}

/* ---------------- matches and drafts ---------------- */

function MatchesPanel({ reload }: { reload: () => Promise<void> }) {
  const store = useStore();
  const [made, setMade] = useState<Record<string, string>>({});
  const list = botMatches({
    listings: store.listings,
    applications: store.applications,
    dismissed: store.dismissed,
    passes: (listing) => passesFilters(listing, store.filters, store.sources),
  });
  async function makeDraft(listing: Listing) {
    if (!store.user) return;
    const message = composeDraft(listing, { name: store.user.name, email: store.user.email }, store.user.profile);
    const { response, detail } = await supportFetch("/bot/drafts", {
      method: "POST",
      body: JSON.stringify({ listingId: listing.id, sourceId: listing.sourceId, address: listing.address, url: listingUrl(listing), message }),
    }).catch(() => ({ response: null, detail: "" }));
    setMade((current) => ({ ...current, [listing.id]: response?.ok ? "Utkast sparat under Ansökningsutkast." : detail || "Det gick inte att spara." }));
    if (response?.ok) void reload();
  }
  if (list.length === 0) {
    return (
      <p className="mt-3 text-sm text-soft">
        Inga nya bostäder matchar just nu.{" "}
        <Link href="/filter" className="font-medium text-pine">
          Ändra sökningen
        </Link>
      </p>
    );
  }
  return (
    <div className="mt-3 space-y-2">
      {list.map((listing) => (
        <article key={listing.id} className="rounded-2xl border border-line bg-card px-3 py-3">
          <p className="text-sm font-medium">{listing.address}</p>
          <p className="mt-0.5 text-xs text-soft">
            {listing.area} · {rokShort(listing.rooms)} · {kr(listing.rent)}
            {listing.publishedAt ? ` · ${relative(listing.publishedAt)}` : ""}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void makeDraft(listing)}>
              Gör ansökningsutkast
            </Button>
            <Link href={`/bostad?id=${encodeURIComponent(listing.id)}`} className="rounded-full border border-line px-3 py-1.5 text-sm">
              Visa
            </Link>
          </div>
          {made[listing.id] ? <p className="mt-2 text-xs text-soft">{made[listing.id]}</p> : null}
        </article>
      ))}
      <p className="text-xs text-soft">Utkastet skickas inte. Du läser det, ändrar och skickar själv hos hyresvärden.</p>
    </div>
  );
}

function DraftsPanel({ data, reload }: { data: BotOverview | null; reload: () => Promise<void> }) {
  if (!data) return null;
  const open = data.drafts.filter((item) => item.status !== "dismissed");
  if (open.length === 0) return <p className="mt-3 text-sm text-soft">Inga utkast ännu. Välj Nya matchningar och tryck Gör ansökningsutkast.</p>;
  return (
    <div className="mt-3 space-y-2">
      {open.map((item) => (
        <DraftCard key={item.id} draft={item} reload={reload} />
      ))}
    </div>
  );
}

function DraftCard({ draft, reload }: { draft: BotDraft; reload: () => Promise<void> }) {
  const [text, setText] = useState(draft.message);
  const [note, setNote] = useState("");
  async function update(body: Record<string, unknown>, done: string) {
    const { response, detail } = await supportFetch(`/bot/drafts/${draft.id}`, { method: "PUT", body: JSON.stringify(body) }).catch(() => ({ response: null, detail: "" }));
    setNote(response?.ok ? done : detail || "Det gick inte att spara.");
    if (response?.ok) void reload();
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNote("Kopierat. Klistra in hos hyresvärden.");
    } catch {
      setNote("Markera texten och kopiera den.");
    }
  }
  return (
    <article className="rounded-2xl border border-line bg-card px-3 py-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium">{draft.address || "Bostad"}</p>
        <StatusPill tone={draft.status === "sent_by_user" ? "pine" : "info"}>{draft.status === "sent_by_user" ? "Skickad av dig" : "Utkast"}</StatusPill>
      </div>
      <TextArea label="Ansökningstext" value={text} onChange={(event) => setText(event.target.value)} className="min-h-40" />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copy()}>
          Kopiera text
        </Button>
        {draft.url ? (
          <a href={draft.url} target="_blank" rel="noopener noreferrer" className="rounded-full bg-ink px-3 py-1.5 text-sm text-paper">
            Öppna annonsen
          </a>
        ) : null}
        {text !== draft.message ? (
          <Button size="sm" variant="outline" onClick={() => void update({ message: text }, "Sparat.")}>
            Spara
          </Button>
        ) : null}
        {draft.status !== "sent_by_user" ? (
          <Button size="sm" variant="pine" onClick={() => void update({ status: "sent_by_user" }, "Markerad som skickad.")}>
            Jag har skickat
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => void update({ status: "dismissed" }, "Borttagen.")}>
          Ta bort
        </Button>
      </div>
      {note ? <p className="mt-2 text-xs text-soft">{note}</p> : null}
    </article>
  );
}

/* ---------------- search and accounts ---------------- */

function SearchPanel({ patch }: { patch: BotReply["patch"] }) {
  const store = useStore();
  const [maxRent, setMaxRent] = useState(String(patch?.maxRent ?? store.filters.maxRent ?? ""));
  const [minFloor, setMinFloor] = useState(String(patch?.minFloor ?? store.filters.minFloor ?? 0));
  const [roomsMin, setRoomsMin] = useState(String(patch?.roomsMin ?? store.filters.roomsMin ?? ""));
  const [saved, setSaved] = useState(false);
  function save() {
    const next: Record<string, number> = {};
    const rent = Number(maxRent);
    if (Number.isFinite(rent) && rent >= 1000) next.maxRent = rent;
    const floor = Number(minFloor);
    if (Number.isFinite(floor) && floor >= 0) next.minFloor = floor;
    const rooms = Number(roomsMin);
    if (roomsMin && Number.isFinite(rooms) && rooms >= 1) next.roomsMin = rooms;
    store.setFilters(next);
    setSaved(true);
  }
  return (
    <div className="mt-3 space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <Field label="Maxhyra" inputMode="numeric" value={maxRent} onChange={(event) => { setSaved(false); setMaxRent(event.target.value.replace(/\D/g, "")); }} />
        <Field label="Lägst våning" inputMode="numeric" value={minFloor} onChange={(event) => { setSaved(false); setMinFloor(event.target.value.replace(/\D/g, "")); }} />
        <Field label="Minst rum" inputMode="numeric" value={roomsMin} onChange={(event) => { setSaved(false); setRoomsMin(event.target.value.replace(/\D/g, "")); }} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={save}>
          Spara
        </Button>
        <Link href="/filter" className="text-sm font-medium text-pine">
          Alla filter och områden
        </Link>
      </div>
      {saved ? <p className="text-xs text-pine-deep" role="status">Sökningen är ändrad. Flödet visar nu bostäder som matchar.</p> : null}
    </div>
  );
}

function AccountsPanel() {
  const [rows, setRows] = useState<BotAccount[] | null>(null);
  useEffect(() => {
    let stop = false;
    void supportFetch("/bot/connected-accounts")
      .then(({ response, data }) => {
        if (!stop && response.ok && Array.isArray(data)) setRows(data as BotAccount[]);
      })
      .catch(() => null);
    return () => {
      stop = true;
    };
  }, []);
  if (!rows) return <p className="mt-3 text-sm text-soft">Hämtar…</p>;
  return (
    <div className="mt-3 space-y-2">
      {rows.map((row) => {
        const live = row.loginStatus === "active";
        return (
          <article key={row.id} className="rounded-2xl border border-line bg-card px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">{row.name}</p>
              <StatusPill tone={live ? "pine" : "info"}>{live ? "Inloggad" : row.connect === "none" ? "Du loggar in själv" : "Inte kopplad"}</StatusPill>
            </div>
            <p className="mt-1 text-xs text-soft">Automatisk ansökan: {row.autoApply ? "på" : "av"}. {row.reason}</p>
          </article>
        );
      })}
      <Link href="/kopplingar" className="inline-block text-sm font-medium text-pine">
        Logga in i det säkra fönstret
      </Link>
      <p className="text-xs leading-relaxed text-soft">Du loggar in på sidans egen inloggning. Blixtbo behåller bara inloggningen, aldrig lösenordet, och du kan koppla bort när du vill.</p>
    </div>
  );
}
