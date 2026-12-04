"use client";

import { useEffect, useRef, useState } from "react";
import { BankIdConnect } from "@/components/bankid-connect";
import { IconCheck } from "@/components/icons";
import { LiveConnect } from "@/components/live-connect";
import { SourceMark } from "@/components/source-mark";
import { Button, PrivacyNote, Sheet, cx } from "@/components/ui";
import { kr, parseMoney } from "@/lib/format";
import { cloudReady, postJson } from "@/lib/landlord-cloud";
import { assess } from "@/lib/profile";
import { isLiveSource } from "@/lib/live-login";
import { checkPastedSession } from "@/lib/session-paste";
import { useStore } from "@/lib/store";
import type { AccountStep, Listing } from "@/lib/types";

const DOC_LABEL = {
  contract: "Anställningsavtal",
  payslips: "Lönespecifikationer",
  personbevis: "Personbevis",
} as const;

export function ConnectSheet({
  sourceId,
  open,
  intent,
  listing = null,
  onClose,
}: {
  sourceId: string | null;
  open: boolean;
  intent: "login" | "signup";
  listing?: Listing | null;
  onClose: () => void;
}) {
  const store = useStore();
  const source = store.sources.find((item) => item.id === sourceId);
  const user = store.user;
  const link = sourceId ? store.connections[sourceId] : undefined;
  // GB-52: open on the step the server says is next (same state the swipe check reads), never on "no account" when one is on its way.
  const resume = Boolean(link?.step && link.status !== "connected" && link.status !== "none" && link.step.action !== "bankid" && link.step.state !== "none");
  const [mode, setMode] = useState<"create" | "existing">(intent === "login" ? "existing" : "create");
  // GB-57: a BankID landlord opens straight on the BankID screen (no review/approve detour).
  const bankOnlyReal = Boolean(source?.automated && user && !user.demo && cloudReady() && source?.requiresBankId && !source?.passwordLogin);
  const [step, setStep] = useState<"review" | "approve" | "bankid" | "done" | "status">(resume ? "status" : bankOnlyReal ? "bankid" : "review");
  const [account, setAccount] = useState<AccountStep | null>(resume ? link?.step ?? null : null);
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState("");
  const [appliedTo, setAppliedTo] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "wait" | "done">("idle");
  const [editing, setEditing] = useState<"details" | "documents" | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [phone, setPhone] = useState(user?.profile.phone ?? "");
  const [income, setIncome] = useState(user?.profile.monthlyIncome ? String(user.profile.monthlyIncome) : "");
  const [username, setUsername] = useState(user?.email ?? "");
  const [password, setPassword] = useState("");
  const [cookie, setCookie] = useState("");
  const [error, setError] = useState("");
  const [verified, setVerified] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const real = Boolean(source?.automated && user && !user.demo && cloudReady());
  const choosePassword = Boolean(real && mode === "create" && source?.canCreate && !source?.requiresBankId);
  // GB-53b: say plainly what Blixtbo can and cannot do here, before any button promises it.
  const manual = Boolean(source && !source.automated);
  const needsCloud = Boolean(source?.automated && user && !user.demo && !cloudReady());
  const selfSignup = Boolean(source?.automated && mode === "create" && !source.canCreate);
  const blocked = manual || needsCloud || selfSignup;
  const [taken, setTaken] = useState("");
  // GB-57: password landlords log in on their own page in a live window; BankID landlords use the app.
  const [liveOpen, setLiveOpen] = useState(false);
  const live = Boolean(real && source && isLiveSource(source.id));

  // A step that was already "working" when the sheet opened (no job id here): follow the connection list until it changes.
  useEffect(() => {
    if (step !== "status" || account?.state !== "working" || phase === "wait") return;
    let stop = false;
    const timer = window.setInterval(async () => {
      if (stop) return;
      await store.refreshLandlord();
    }, 2500);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, account?.state, phase]);

  // While a step is "working" and no job is being followed here, show what the connection list says now.
  const view: AccountStep | null =
    account && account.state === "working" && phase !== "wait" && link
      ? link.status === "connected"
        ? { state: "connected", action: "none", title: `${source?.name ?? "Hyresvärden"} är kopplat`, body: "" }
        : link.step ?? account
      : account;

  /** Follow one job until the landlord has answered. Reads the same row the worker writes. */
  async function follow(jobId: string) {
    if (!sourceId) return;
    setPhase("wait");
    setStep("status");
    const deadline = Date.now() + 120_000;
    try {
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        if (!mounted.current) return;
        const result = (await postJson(`/connections/${sourceId}/jobs/${jobId}`)) as AccountStep;
        setAccount(result);
        if (result.state === "working") continue;
        await store.refreshLandlord();
        if (!mounted.current) return;
        if (result.state === "connected" && listing) {
          const sent = store.apply(listing.id, { quiet: true });
          if (sent.status === "applied") setAppliedTo(listing.address);
        }
        setPhase("idle");
        return;
      }
      setAccount((current) => ({
        ...(current ?? { action: "wait", title: "", body: "" }),
        state: "working",
        title: `Det tar längre tid än vanligt hos ${source?.name ?? "hyresvärden"}`,
        body: "Inget är klart än. Du får en notis när hyresvärden har svarat, och status syns under Hyresvärdar.",
      }));
    } catch (caught) {
      if (!mounted.current) return;
      setError(caught instanceof Error ? caught.message : "Vi kunde inte läsa statusen. Försök igen.");
    }
    setPhase("idle");
  }

  async function startCreate() {
    if (!sourceId || !source) return;
    setError("");
    if (choosePassword && newPassword.length < 10) {
      setStep("status");
      setAccount({ state: "needs_step", action: "create", title: `Välj ett lösenord för ${source.name}`, body: "Minst 10 tecken, gärna med stor bokstav, siffra och tecken." });
      return;
    }
    setPhase("wait");
    try {
      const queued = await postJson(`/connections/${sourceId}/approve`, {
        purpose: "create_account",
        method: user?.method || "google",
        email: email.trim() || user?.email || "",
        ...(choosePassword && newPassword ? { password: newPassword } : {}),
      });
      if (queued.step) setAccount(queued.step as AccountStep);
      setStep("status");
      if (typeof queued.job_id === "string" && queued.job_id) {
        await follow(queued.job_id);
      } else {
        setPhase("idle");
        void store.refreshLandlord();
      }
    } catch (caught) {
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Kontot gick inte att skapa. Inget skickades.");
    }
  }

  async function sendPassword() {
    if (!sourceId) return;
    setError("");
    if (!username.trim() || !password) {
      setError("Skriv e-post och lösenord.");
      return;
    }
    setPhase("wait");
    try {
      const queued = await postJson(`/connections/${sourceId}/credentials`, { username: username.trim(), password });
      setPassword("");
      setAccount({ state: "working", action: "wait", title: `Loggar in hos ${source?.name ?? "hyresvärden"}…`, body: "Det tar oftast några sekunder." });
      await follow(String(queued.job_id || ""));
    } catch (caught) {
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Inloggningen gick inte att skicka.");
    }
  }

  async function sendCode() {
    if (!sourceId) return;
    setError("");
    const digits = code.replace(/\D/g, "");
    if (digits.length < 4) {
      setError("Skriv de sex siffrorna från mejlet.");
      return;
    }
    setPhase("wait");
    try {
      const queued = await postJson(`/connections/${sourceId}/code`, { code: digits });
      setCode("");
      setAccount({ state: "working", action: "wait", title: `Bekräftar koden hos ${source?.name ?? "hyresvärden"}…`, body: "Det tar oftast några sekunder." });
      await follow(String(queued.job_id || ""));
    } catch (caught) {
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Koden gick inte att skicka.");
    }
  }

  /** "Skapa nytt konto istället": forget the half-done connection here and go back to the create step. */
  async function startOver() {
    if (!sourceId) return;
    setError("");
    setPhase("wait");
    try {
      await postJson(`/connections/${sourceId}/reset`, {});
      await store.refreshLandlord();
    } catch (caught) {
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Det gick inte att börja om.");
      return;
    }
    setPhase("idle");
    setAccount(null);
    setPassword("");
    setCode("");
    setMode("create");
    setStep("review");
  }

  async function checkAgain() {
    if (!sourceId) return;
    setError("");
    setPhase("wait");
    try {
      const queued = await postJson(`/connections/${sourceId}/resume`, {});
      setAccount({ state: "working", action: "wait", title: `Kontrollerar hos ${source?.name ?? "hyresvärden"}…`, body: "Det tar oftast några sekunder." });
      await follow(String(queued.job_id || ""));
    } catch (caught) {
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Det gick inte att kontrollera.");
    }
  }

  function saveDetails() {
    store.updateAccount({
      name,
      email,
      phone,
      monthlyIncome: parseMoney(income),
    });
    setEditing(null);
  }

  function finishConnect(bankIdSession: boolean) {
    if (!sourceId) return;
    store.connect(sourceId, email.trim() || user?.email || "", { quiet: true, bankIdSession });
    let nextPosition: number | null = null;
    if (listing) {
      const result = store.apply(listing.id, { quiet: true });
      if (result.status === "applied") nextPosition = result.position;
    }
    setPosition(nextPosition);
    setPhase("done");
    setStep("done");
  }

  async function approve() {
    if (!sourceId || phase !== "idle" || !source) return;
    store.dismissToast();
    setError("");
    if (!real) {
      setPhase("wait");
      window.setTimeout(() => {
        if (source.requiresBankId) {
          setPhase("idle");
          setStep("bankid");
          return;
        }
        finishConnect(false);
      }, 1300);
      return;
    }
    if (source.requiresBankId && !source.passwordLogin) {
      setStep("bankid");
      return;
    }
    if (mode === "create" && !source.canCreate) {
      setMode("existing");
      setError(`Skapa kontot hos ${source.name} själv. Logga sedan in här med det lösenordet.`);
      return;
    }
    if (mode === "existing" && source.passwordLogin) {
      await sendPassword();
      return;
    }
    await startCreate();
  }

  // Klart only after the server has checked the session against the landlord (pending, verified or invalid).
  async function verifySession(raw: string) {
    if (!sourceId || phase !== "idle" || !source) return;
    setError("");
    if (!real) {
      openDemoBankId();
      return;
    }
    const checked = checkPastedSession(raw);
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    setPhase("wait");
    try {
      const queued = await postJson(`/connections/${sourceId}/session`, { cookie: checked.value });
      const jobId = typeof queued.job_id === "string" ? queued.job_id : "";
      if (!jobId) throw new Error("Kontrollen kunde inte startas. Inget är kopplat.");
      setCookie("");
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        if (!mounted.current) return;
        const result = await postJson(`/connections/${sourceId}/session/${jobId}`);
        if (result.status === "verified") {
          setVerified(true);
          setPhase("done");
          setStep("done");
          void store.refreshLandlord();
          return;
        }
        if (result.status === "invalid") {
          setPhase("idle");
          setError(typeof result.message === "string" ? result.message : "Sessionen gick inte att kontrollera. Inget är kopplat.");
          return;
        }
      }
      setPhase("idle");
      setError("Kontrollen tar längre tid än vanligt. Inget är kopplat än. Försök igen om en stund.");
    } catch (caught) {
      if (!mounted.current) return;
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Sessionen gick inte att kontrollera. Inget är kopplat.");
    }
  }

  // Demo only: nothing is connected for real.
  function openDemoBankId() {
    if (!sourceId || phase !== "idle") return;
    setPhase("wait");
    window.setTimeout(() => finishConnect(true), 700);
  }

  if (!source) return null;

  if (live) {
    return (
      <Sheet open={open} title={liveOpen ? `${source.name} – logga in` : `Koppla ${source.name}`} onClose={onClose} wide={liveOpen}>
        <LiveConnect source={source} listing={listing} onLiveChange={setLiveOpen} onClose={onClose} />
      </Sheet>
    );
  }

  const docs = user?.profile.documents;
  const sharedDocs = (["contract", "payslips", "personbevis"] as const).map((key) => ({
    key,
    label: DOC_LABEL[key],
    file: docs?.[key]?.name ?? null,
  }));

  const known = Boolean(link && link.status !== "none");
  const headline =
    source.requiresBankId && !source.passwordLogin
      ? known
        ? `Koppla ${source.name} igen`
        : `Koppla ${source.name}`
      : mode === "create" && !known
        ? `Du har inget konto hos ${source.name} – vi skapar ett åt dig`
        : mode === "create"
          ? `Skapa eller koppla kontot hos ${source.name}`
          : `Logga in en gång hos ${source.name}`;

  const stepLabels = source.requiresBankId ? ["Granska", "Godkänn", "BankID", "Klart"] : ["Granska", "Godkänn", "Klart"];
  const stepIndex = source.requiresBankId
    ? step === "review"
      ? 0
      : step === "approve"
        ? 1
        : step === "bankid"
          ? 2
          : 3
    : step === "review"
      ? 0
      : step === "approve"
        ? 1
        : 2;
  const fieldClass = "mt-1 h-11 w-full rounded-2xl border border-line bg-card px-3 outline-none focus:border-ink";
  const dialogTitle =
    step === "review" && blocked
      ? source.name
      : step === "bankid"
      ? `BankID hos ${source.name}`
      : step === "status"
        ? view?.title || source.name
      : step === "done"
        ? !real
          ? `Demo: ${source.name} är inte kopplat på riktigt`
          : verified
            ? `Sessionen hos ${source.name} är kopplad`
            : `Inloggningen hos ${source.name} skickades`
        : step === "approve"
          ? "Bekräfta en gång"
          : headline;

  return (
    <Sheet open={open} title={dialogTitle} onClose={onClose}>
      {(step === "review" && blocked) || (step === "bankid" && real) ? null : <Steps labels={stepLabels} current={stepIndex} />}
      {step === "review" && blocked ? (
        <div className="mt-5 space-y-4">
          <div className="flex items-center gap-3">
            <SourceMark id={source.id} name={source.name} />
            <div>
              <p className="text-xs text-soft">{source.kind}</p>
              <p className="text-lg font-semibold tracking-tight">{source.name}</p>
            </div>
          </div>
          {manual ? (
            <>
              <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">Blixtbo kan inte koppla {source.name} än</h2>
              <p className="text-sm leading-relaxed text-soft">
                Vi kan inte logga in, skapa konto eller skicka ansökningar hos {source.name}. Du söker direkt på deras sida. Inget sparas hos Blixtbo.
              </p>
              <div className="flex flex-col gap-2">
                {source.signupUrl ? (
                  <a href={source.signupUrl} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center justify-center rounded-full bg-ink px-5 text-sm font-medium text-paper">
                    Skapa konto hos {source.name}
                  </a>
                ) : null}
                {source.siteUrl ? (
                  <a href={source.siteUrl} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center justify-center rounded-full border border-line bg-card px-5 text-sm font-medium">
                    Öppna {source.name}
                  </a>
                ) : null}
              </div>
            </>
          ) : needsCloud ? (
            <>
              <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">Logga in igen först</h2>
              <p className="text-sm leading-relaxed text-soft">
                För att koppla {source.name} och söka åt dig behöver Blixtbo ett riktigt konto. Logga ut och logga in igen med e-post, Google eller Apple. Inget är kopplat och inget skickades.
              </p>
            </>
          ) : (
            <>
              <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">Skapa kontot hos {source.name} själv – sedan kopplar du det här</h2>
              <p className="text-sm leading-relaxed text-soft">
                Blixtbo kan inte skapa konto hos {source.name} åt dig. Det tar ett par minuter på deras sida{source.requiresBankId ? " med BankID" : ""}.
              </p>
              <ol className="space-y-2 text-sm leading-relaxed">
                <li>1. Öppna {source.name}s registrering och skapa kontot{source.requiresBankId ? " med ditt BankID" : " med e-post och ett lösenord du väljer"}.</li>
                <li>2. Bekräfta e-posten om {source.name} ber om det.</li>
                <li>3. Kom tillbaka hit och tryck Koppla kontot. Du loggar in en gång{source.requiresBankId ? " med BankID hos " + source.name : " med lösenordet du valde"}.</li>
              </ol>
              <a
                href={source.signupUrl || source.loginUrl || "#"}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-12 w-full items-center justify-center rounded-full border border-line bg-card px-5 text-sm font-medium"
              >
                Öppna registreringen hos {source.name}
              </a>
              <Button
                size="lg"
                className="w-full"
                onClick={() => {
                  setError("");
                  setMode("existing");
                }}
              >
                Koppla kontot
              </Button>
            </>
          )}
          <PrivacyNote />
        </div>
      ) : null}

      {step === "review" && !blocked ? (
        <div className="mt-5 space-y-4">
          <h2 className="font-serif text-[1.7rem] leading-tight tracking-[-0.03em]">{headline}</h2>
          {mode === "create" ? (
            <ol className="space-y-2 text-sm leading-relaxed text-soft">
              <li>1. Ett konto skapas hos {source.name} med uppgifterna nedan.</li>
              {source.requiresBankId ? (
                <>
                  <li>2. Du loggar in hos {source.name} med BankID på din egen enhet. Inte hos Blixtbo.</li>
                  <li>3. En förnyelse kan kräva ett nytt BankID-godkännande. Du får en notis.</li>
                </>
              ) : (
                <>
                  <li>2. {listing ? `Ansökan till ${listing.address} skickas i samma stund.` : "Du kan sedan svara ja utan att logga in igen."}</li>
                  <li>3. Nästa bostad hos {source.name} kräver ingen ny inloggning.</li>
                </>
              )}
            </ol>
          ) : (
            <p className="text-sm leading-relaxed text-soft">
              {source.requiresBankId
                ? `Du har redan konto. Efter godkännandet loggar du in hos ${source.name} med BankID på din egen enhet. Blixtbo ser inte det BankID:t.`
                : "Du har redan konto. Ett godkännande räcker. Blixtbo kan därefter skicka ansökningar och läsa status åt dig. Inget nytt konto skapas."}
            </p>
          )}

          {mode === "create" ? (
            <section className="rounded-2xl border border-line bg-card">
              <div className="flex items-center justify-between px-4 pt-3">
                <h3 className="text-sm font-medium">Det här delas</h3>
                <button type="button" className="text-sm text-pine" onClick={() => setEditing(editing === "details" ? null : "details")}>
                  {editing === "details" ? "Stäng" : "Ändra"}
                </button>
              </div>
              {editing === "details" ? (
                <div className="space-y-3 px-4 py-3">
                  <MiniField label="Namn" value={name} onChange={setName} />
                  <MiniField label="E-post" value={email} onChange={setEmail} />
                  <MiniField label="Telefon" value={phone} onChange={setPhone} placeholder="070-000 00 00" />
                  <MiniField label="Månadsinkomst före skatt" value={income} onChange={setIncome} inputMode="numeric" />
                  <Button size="sm" onClick={saveDetails}>Spara</Button>
                </div>
              ) : (
                <dl className="divide-y divide-line px-4 text-sm">
                  <Row label="Namn" value={name || "Saknas"} />
                  <Row label="E-post" value={email || "Saknas"} />
                  <Row label="Telefon" value={phone || "Saknas"} />
                  <Row label="Inkomst" value={parseMoney(income) ? `${kr(parseMoney(income) ?? 0)}/mån` : "Saknas"} />
                </dl>
              )}
              <div className="border-t border-line px-4 py-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Dokument</p>
                  <button type="button" className="text-sm text-pine" onClick={() => setEditing(editing === "documents" ? null : "documents")}>
                    {editing === "documents" ? "Stäng" : "Ändra"}
                  </button>
                </div>
                <ul className="mt-2 space-y-2">
                  {sharedDocs.map((doc) => (
                    <li key={doc.key} className="flex items-center justify-between gap-3 text-sm">
                      <span>{doc.label}</span>
                      <span className={doc.file ? "truncate text-soft" : "text-clay"}>{doc.file ?? "Saknas"}</span>
                    </li>
                  ))}
                </ul>
                {editing === "documents" ? (
                  <div className="mt-3 space-y-2">
                    <p className="text-sm leading-relaxed text-soft">Ett foto eller en PDF ersätter det som följer med till {source.name}.</p>
                    {sharedDocs.map((doc) => (
                      <label key={doc.key} className="flex cursor-pointer items-center justify-between rounded-xl bg-paper px-3 py-2 text-sm">
                        <span>Byt {doc.label.toLowerCase()}</span>
                        <input
                          type="file"
                          accept="image/*,.pdf"
                          className="sr-only"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            if (!file) return;
                            store.setDocument(doc.key, { name: file.name, addedAt: new Date().toISOString() });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            </section>
          ) : source.passwordLogin && real ? (
            <div className="space-y-3">
              <MiniField label={source.usernameLabel || `E-post hos ${source.name}`} value={username} onChange={setUsername} />
              <MiniField label="Lösenord" value={password} onChange={setPassword} secret />
              <p className="text-sm leading-relaxed text-soft">Lösenordet krypteras innan det sparas. Blixtbo skapar inget nytt konto.</p>
            </div>
          ) : (
            <MiniField label={`E-post hos ${source.name}`} value={email} onChange={setEmail} />
          )}
          {choosePassword ? (
            <div className="space-y-2">
              <label className="block text-sm">
                <span className="text-soft">E-post för kontot hos {source.name}</span>
                <input
                  value={email}
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  onChange={(event) => setEmail(event.target.value)}
                  className={fieldClass}
                />
              </label>
              <label className="block text-sm">
                <span className="text-soft">Välj lösenord för {source.name}</span>
                <div className="relative">
                  <input
                    value={newPassword}
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    name="new-password"
                    minLength={10}
                    onChange={(event) => setNewPassword(event.target.value)}
                    className={fieldClass + " pr-16"}
                  />
                  <button type="button" className="absolute right-3 top-1/2 mt-0.5 -translate-y-1/2 text-xs text-pine" onClick={() => setShowPassword(!showPassword)}>
                    {showPassword ? "Dölj" : "Visa"}
                  </button>
                </div>
              </label>
              <p className="text-sm leading-relaxed text-soft">
                Spara lösenordet. Du loggar in hos {source.name} med {email || "din e-post"} och det här lösenordet när du verifierar dig där. Blixtbo sparar det krypterat och använder det bara hos {source.name}.
              </p>
            </div>
          ) : null}
          {mode === "create" && source.id === "homeq" ? (
            <p className="text-sm leading-relaxed text-soft">
              Ett godkännande här är ditt ja till HomeQ:s villkor. Sedan behöver du bekräfta e-posten från HomeQ och verifiera dig med BankID hos HomeQ.
            </p>
          ) : null}
          {error ? <p className="text-sm leading-relaxed text-clay">{error}</p> : null}
          {taken ? (
            <div className="space-y-3 rounded-2xl border border-clay/40 bg-paper-deep px-4 py-3 text-sm leading-relaxed">
              <p className="font-medium">{source.name} har redan ett konto med {taken}.</p>
              <p className="text-soft">Inget nytt konto skapades. Logga in med det kontots lösenord, eller välj en annan e-post ovan.</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    setUsername(taken);
                    setTaken("");
                    setMode("existing");
                  }}
                >
                  Logga in med det kontot
                </Button>
                <a
                  href={source.loginUrl || "#"}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center rounded-full border border-line bg-card px-3 text-sm font-medium"
                >
                  Glömt lösenord hos {source.name}
                </a>
              </div>
            </div>
          ) : null}

          {listing ? <MatchNote listing={listing} /> : null}
          <button
            type="button"
            className="w-full text-center text-sm text-soft"
            onClick={() => setMode(mode === "create" ? "existing" : "create")}
          >
            {mode === "create" ? "Jag har redan konto" : source.canCreate ? "Jag har inget konto – skapa ett" : `Jag har inget konto hos ${source.name}`}
          </button>
          <PrivacyNote />
          <Button
            size="lg"
            className="w-full"
            disabled={phase !== "idle"}
            onClick={async () => {
              if (choosePassword && newPassword.length < 10) {
                setError("Välj ett lösenord med minst 10 tecken.");
                return;
              }
              setError("");
              setTaken("");
              if (choosePassword) {
                const wanted = email.trim();
                if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(wanted)) {
                  setError("Skriv en giltig e-postadress för kontot.");
                  return;
                }
                setPhase("wait");
                try {
                  const checked = await postJson(`/connections/${source.id}/email-check`, { email: wanted });
                  if (checked.registered === true) {
                    setTaken(wanted);
                    return;
                  }
                } catch {
                  // Could not ask. Creation asks the landlord again before anything is made.
                } finally {
                  if (mounted.current) setPhase("idle");
                }
              }
              setStep("approve");
            }}
          >
            {mode === "create" && real ? "Fortsätt" : "Logga in en gång"}
          </Button>
        </div>
      ) : null}

      {step === "approve" ? (
        <div className="mt-5 space-y-4">
          <h2 className="font-serif text-[1.7rem] leading-tight tracking-[-0.03em]">Bekräfta en gång</h2>
          <p className="text-sm leading-relaxed text-soft">
            {source.requiresBankId
              ? `Ett godkännande här gäller bara Blixtbo. Inloggningen hos ${source.name} gör du i nästa steg, med BankID på din egen enhet.`
              : mode === "create"
                ? `Ett godkännande i appen räcker. Då skapar Blixtbo kontot hos ${source.name} och kan ansöka åt dig utan att du loggar in igen.`
                : `Ett godkännande i appen räcker. Då kopplas ditt konto hos ${source.name}, och nästa ansökan går utan en ny inloggning.`}
          </p>
          <div className="rounded-3xl border border-line bg-card px-5 py-6">
            <p className="text-xs font-medium tracking-wide text-soft">{user?.method === "apple" ? "APPLE" : user?.method === "email" ? "E-POST" : "GOOGLE"}</p>
            <p className="mt-3 text-lg font-semibold">
              {phase === "done" ? "Godkänt" : phase === "wait" ? "Väntar på bekräftelse…" : user?.method === "email" ? `Bekräfta som ${user.email}` : user?.method === "apple" ? "Bekräfta med Apple" : "Bekräfta med Google"}
            </p>
            <p className="mt-2 text-sm leading-relaxed text-soft">
              {source.requiresBankId
                ? `Nästa steg är BankID hos ${source.name}. Blixtbo ser det inte och sparar det inte.`
                : mode === "create" && real
                  ? `${name ? `${name} ger` : "Ge"} Blixtbo lov att skapa kontot hos ${source.name} med ${email || "din e-post"} och lösenordet du valde. Blixtbo gör det på ${source.name}s egen sida och visar direkt om något steg behöver dig.`
                  : `${name ? `${name} ger Blixtbo lov att hantera ${source.name}.` : `Ge Blixtbo lov att hantera ${source.name}.`} Lösenordet krypteras innan det sparas.`}
            </p>
            <Button size="lg" className="mt-5 w-full" disabled={phase !== "idle"} onClick={approve}>
              {phase === "idle" ? "Bekräfta en gång" : phase === "wait" ? "Väntar…" : "Godkänt"}
            </Button>
          </div>
          <PrivacyNote />
          <button type="button" className="text-sm text-soft" onClick={() => setStep("review")}>
            Tillbaka
          </button>
        </div>
      ) : null}

      {step === "bankid" && real ? (
        <BankIdConnect
          source={source}
          connected={link?.status === "connected"}
          refresh={store.refreshLandlord}
          onClose={onClose}
          advanced={
            <>
              <p className="text-sm leading-relaxed text-soft">
                Bara för dig som vet vad en Cookie-rad är: logga in hos {source.name} på den här datorn och klistra in sessionens Cookie-rad. Vi kontrollerar den hos {source.name} innan något kopplas.
              </p>
              <label className="block text-sm">
                <span className="text-soft">Cookie-raden från {source.name}</span>
                <textarea
                  value={cookie}
                  placeholder="namn=värde; namn2=värde2"
                  disabled={phase !== "idle"}
                  onChange={(event) => {
                    setCookie(event.target.value);
                    setError("");
                  }}
                  onPaste={(event) => {
                    const pasted = event.clipboardData.getData("text");
                    if (!pasted.trim()) return;
                    event.preventDefault();
                    setCookie(pasted);
                    void verifySession(pasted);
                  }}
                  className="mt-1 h-24 w-full rounded-2xl border border-line bg-card px-3 py-2 outline-none focus:border-ink disabled:opacity-60"
                />
              </label>
              {phase === "wait" ? (
                <p className="text-sm leading-relaxed text-soft" role="status">Kontrollerar att du är inloggad hos {source.name}…</p>
              ) : null}
              {error ? <p className="text-sm leading-relaxed text-clay" role="alert">{error}</p> : null}
              <Button size="lg" className="w-full" disabled={phase !== "idle" || !cookie.trim()} onClick={() => void verifySession(cookie)}>
                {phase === "wait" ? "Kontrollerar…" : "Kontrollera sessionen"}
              </Button>
              <p className="text-sm leading-relaxed text-soft">
                Klistra bara in Cookie-raden. Aldrig personnummer eller något från BankID.
              </p>
            </>
          }
        />
      ) : null}

      {step === "bankid" && !real ? (
        <div className="mt-5 space-y-4">
          <div className="flex items-center gap-3">
            <SourceMark id={source.id} name={source.name} />
            <div>
              <p className="text-xs text-soft">Hyresvärd</p>
              <p className="text-lg font-semibold tracking-tight">{source.name}</p>
            </div>
          </div>
          <h2 className="font-serif text-[1.65rem] leading-tight tracking-[-0.03em]">Logga in med BankID hos {source.name}</h2>
            <>
              <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={openDemoBankId}>
                {phase === "wait" ? "Simulerar…" : "Demo: simulera inloggning"}
              </Button>
              <p className="text-sm leading-relaxed text-soft">
                Demo. Inget kopplas på riktigt och inget BankID startas.
              </p>
            </>
          <button type="button" className="text-sm text-soft" onClick={() => { setPhase("idle"); setStep("approve"); }}>
            Tillbaka
          </button>
        </div>
      ) : null}

      {step === "status" && view ? (
        <div className="mt-5 space-y-4">
          <div className="flex items-center gap-3">
            <SourceMark id={source.id} name={source.name} />
            <div>
              <p className="text-xs text-soft">Hyresvärd</p>
              <p className="text-lg font-semibold tracking-tight">{source.name}</p>
            </div>
          </div>
          {view.state === "connected" ? (
            <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-pine-soft text-pine">
              <IconCheck className="h-6 w-6" />
            </div>
          ) : null}
          <h2 className="font-serif text-[1.6rem] leading-tight tracking-[-0.03em]" role={view.state === "working" ? "status" : undefined}>
            {view.title}
          </h2>
          {view.body ? <p className="text-sm leading-relaxed text-soft">{view.body}</p> : null}
          {view.state === "working" ? (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-deep">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-ink" />
            </div>
          ) : null}
          {view.state === "connected" ? (
            <p className="text-sm leading-relaxed">
              {appliedTo ? `Ansökan till ${appliedTo} är köad. Du får en notis när den är skickad.` : `Nästa ja hos ${source.name} skickas med ditt konto där.`}
            </p>
          ) : null}

          {view.state !== "working" && view.state !== "connected" && view.action === "code" ? (
            <div className="space-y-3">
              <label className="block text-sm">
                <span className="text-soft">Koden från mejlet från {source.name}</span>
                <input
                  value={code}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={8}
                  placeholder="123456"
                  onChange={(event) => setCode(event.target.value)}
                  className={fieldClass + " tracking-[0.3em]"}
                />
              </label>
              <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={() => void sendCode()}>
                {phase === "wait" ? "Bekräftar…" : "Bekräfta koden"}
              </Button>
            </div>
          ) : null}

          {view.state !== "working" && view.state !== "connected" && (view.action === "open" || view.action === "open_then_password") && view.url ? (
            <a
              href={view.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-11 w-full items-center justify-center rounded-full border border-line bg-card px-4 text-sm font-medium text-ink hover:bg-paper"
            >
              {view.label || `Öppna ${source.name}`}
            </a>
          ) : null}
          {view.state !== "working" && view.state !== "connected" && view.action === "open" ? (
            <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={() => void checkAgain()}>
              {phase === "wait" ? "Kontrollerar…" : "Jag är klar – kontrollera igen"}
            </Button>
          ) : null}

          {view.state !== "working" && view.state !== "connected" && (view.action === "password" || view.action === "open_then_password") ? (
            <div className="space-y-3">
              <MiniField label={source.usernameLabel || `E-post hos ${source.name}`} value={username} onChange={setUsername} />
              <MiniField label={`Lösenord hos ${source.name}`} value={password} onChange={setPassword} secret />
              <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={() => void sendPassword()}>
                {phase === "wait" ? "Loggar in…" : view.action === "open_then_password" ? "Jag har skapat kontot – koppla det" : "Koppla kontot"}
              </Button>
              {view.action === "password" && view.url ? (
                <a href={view.url} target="_blank" rel="noreferrer" className="block text-center text-sm text-pine">
                  {view.label || `Glömt lösenordet? Återställ hos ${source.name}`}
                </a>
              ) : null}
            </div>
          ) : null}

          {view.state !== "working" && view.state !== "connected" && view.action === "create" ? (
            <div className="space-y-3">
              <label className="block text-sm">
                <span className="text-soft">Välj lösenord för {source.name}</span>
                <input
                  value={newPassword}
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  onChange={(event) => setNewPassword(event.target.value)}
                  className={fieldClass}
                />
              </label>
              <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={() => void startCreate()}>
                {phase === "wait" ? "Skapar…" : `Skapa kontot hos ${source.name}`}
              </Button>
            </div>
          ) : null}

          {view.state !== "working" && view.state !== "connected" && (view.action === "retry" || view.state === "failed") ? (
            <div className="space-y-2">
              <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={() => void startCreate()}>
                {phase === "wait" ? "Försöker…" : "Försök igen"}
              </Button>
              {source.passwordLogin ? (
                <button
                  type="button"
                  className="w-full text-center text-sm text-soft"
                  onClick={() => setAccount({ ...view, action: "password", title: `Koppla ditt konto hos ${source.name}`, body: "Skriv e-post och lösenord för kontot du redan har." })}
                >
                  Jag har redan konto
                </button>
              ) : null}
            </div>
          ) : null}

          {view.action === "bankid" ? (
            <Button size="lg" className="w-full" onClick={() => setStep("bankid")}>
              Fortsätt till BankID hos {source.name}
            </Button>
          ) : null}

          {error ? <p className="text-sm leading-relaxed text-clay" role="alert">{error}</p> : null}
          {view.state !== "working" && view.state !== "connected" && view.action !== "bankid" ? (
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3 text-sm">
              <button
                type="button"
                className="text-soft"
                disabled={phase === "wait"}
                onClick={() => {
                  setError("");
                  setMode(view.action === "password" || view.action === "open_then_password" ? "existing" : "create");
                  setStep("review");
                }}
              >
                ← Tillbaka
              </button>
              {real && source.canCreate && view.action !== "create" ? (
                <button type="button" className="font-medium text-pine" disabled={phase === "wait"} onClick={() => void startOver()}>
                  Skapa nytt konto istället
                </button>
              ) : null}
            </div>
          ) : null}
          <Button size="lg" variant={view.state === "connected" ? undefined : "ghost"} className="w-full" onClick={onClose}>
            {view.state === "connected" ? "Fortsätt" : "Stäng"}
          </Button>
          {view.state === "working" ? (
            <p className="text-center text-xs text-faint">Du kan stänga. Status syns under Hyresvärdar och du får en notis.</p>
          ) : null}
        </div>
      ) : null}

      {step === "done" ? (
        <div className="mt-6 text-center">
          {source.requiresBankId ? (
            <div className="mb-5 flex items-center justify-center gap-3 text-left">
              <SourceMark id={source.id} name={source.name} />
              <div>
                <p className="text-xs text-soft">Hyresvärd</p>
                <p className="text-lg font-semibold tracking-tight">{source.name}</p>
              </div>
            </div>
          ) : null}
          <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-pine-soft text-pine">
            <IconCheck className="h-7 w-7" />
          </div>
          <h2 className="mt-5 font-serif text-[1.7rem] leading-tight tracking-[-0.03em]">
            {!real
              ? `Demo: ${source.name} är inte kopplat på riktigt`
              : verified
                ? `Sessionen hos ${source.name} är kopplad och kontrollerad`
                : `Inloggningen hos ${source.name} skickades`}
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-soft">
            {real && verified ? (
              <>Vi har kontrollerat att du är inloggad hos {source.name}. Du får en notis om BankID behövs igen.</>
            ) : real ? (
              <>Inget är klart förrän {source.name} har tagit emot inloggningen. Status visas under Hyresvärdar, och du får en notis om något behöver göras hos {source.name}.</>
            ) : source.requiresBankId ? (
              <>
                {position === 1
                  ? "Du var först på den här bostaden. "
                  : position
                    ? `Du var nummer ${position} att ansöka. `
                    : null}
                Förnyelser kan behöva ett nytt BankID-godkännande. Du får en notis när det behövs.
              </>
            ) : (
              <>
                {position === 1
                  ? "Du var först på den här bostaden."
                  : position
                    ? `Du var nummer ${position} att ansöka.`
                    : `Nästa ja hos ${source.name} går utan en ny inloggning.`}
                {" "}Du kan koppla bort {source.name} när som helst under Hyresvärdar.
              </>
            )}
          </p>
          <Button size="lg" className="mt-6 w-full" onClick={onClose}>
            Fortsätt
          </Button>
        </div>
      ) : null}
    </Sheet>
  );
}

function MatchNote({ listing }: { listing: Listing }) {
  const store = useStore();
  const result = assess(listing, store.user?.profile ?? null);
  if (result.ready) return null;
  return (
    <p className="text-sm leading-relaxed text-clay">
      {result.lines.filter((line) => line.tone !== "ok").map((line) => line.text).join(" ")} Ansökan kan skickas ändå.
    </p>
  );
}

function Steps({ labels, current }: { labels: string[]; current: number }) {
  return (
    <ol className="flex items-center gap-2">
      {labels.map((label, index) => (
        <li key={label} className="flex items-center gap-2">
          <span className={cx("grid h-6 w-6 place-items-center rounded-full text-xs", index <= current ? "bg-ink text-paper" : "bg-paper-deep text-faint")}>
            {index + 1}
          </span>
          <span className={cx("text-xs", index === current ? "font-medium" : "text-faint")}>{label}</span>
          {index < labels.length - 1 ? <span className="mx-1 h-px w-3 bg-line sm:w-5" /> : null}
        </li>
      ))}
    </ol>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2.5">
      <dt className="text-soft">{label}</dt>
      <dd className="truncate text-right">{value}</dd>
    </div>
  );
}

function MiniField({
  label,
  value,
  onChange,
  placeholder,
  inputMode,
  secret,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  inputMode?: "numeric" | "text";
  secret?: boolean;
}) {
  return (
    <label className="block text-sm">
      <span className="text-soft">{label}</span>
      <input
        value={value}
        placeholder={placeholder}
        inputMode={inputMode}
        type={secret ? "password" : "text"}
        autoComplete={secret ? "current-password" : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 h-11 w-full rounded-2xl border border-line bg-card px-3 outline-none focus:border-ink"
      />
    </label>
  );
}
