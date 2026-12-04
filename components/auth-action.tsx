"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/mark";
import { actionErrorMessage, type ActionMode, newPasswordProblem, parseAction } from "@/lib/firebase/action-handler";
import { firebaseAuth, firebaseConfigured } from "@/lib/firebase/client";

/**
 * GB-59: Blixtbo's own email action page (reset password, verify email, undo email change).
 * Firebase links here when "Customize action URL" is https://blixtbo.se/auth/action. The same
 * page also works if the mail link is opened by hand with the right mode and oobCode.
 */

type State =
  | { step: "loading" }
  | { step: "reset"; email: string }
  | { step: "resetDone" }
  | { step: "verifyDone" }
  | { step: "recoverDone"; email: string }
  | { step: "error"; message: string; mode: ActionMode | null };

const cardClass =
  "w-full max-w-md rounded-[28px] border border-line bg-card px-5 py-6 shadow-[0_16px_48px_rgba(28,25,22,0.06)] sm:px-7 sm:py-8";
const focusClass = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine";
const primary = `inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-pine text-base font-medium text-white transition-[background-color] hover:bg-pine-deep disabled:cursor-not-allowed disabled:opacity-60 ${focusClass}`;

export function AuthAction() {
  const [state, setState] = useState<State>({ step: "loading" });
  const [continueUrl, setContinueUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    document.title = "Konto · Blixtbo";
    if (started.current) return;
    started.current = true;
    const parsed = parseAction(window.location.search);
    setContinueUrl(parsed.continueUrl);
    setCode(parsed.oobCode);
    if (!parsed.mode || !parsed.oobCode) {
      setState({ step: "error", mode: parsed.mode, message: "Länken är ofullständig. Öppna länken i mejlet igen, eller be om en ny." });
      return;
    }
    if (!firebaseConfigured()) {
      setState({ step: "error", mode: parsed.mode, message: "Tjänsten är inte tillgänglig just nu. Försök igen om en stund." });
      return;
    }
    void run(parsed.mode, parsed.oobCode);
  }, []);

  async function run(mode: ActionMode, oobCode: string) {
    try {
      const { applyActionCode, checkActionCode, verifyPasswordResetCode } = await import("firebase/auth");
      const auth = firebaseAuth();
      auth.languageCode = "sv";
      if (mode === "resetPassword") {
        const email = await verifyPasswordResetCode(auth, oobCode);
        setState({ step: "reset", email });
      } else if (mode === "verifyEmail") {
        await applyActionCode(auth, oobCode);
        if (auth.currentUser) await auth.currentUser.reload().catch(() => undefined);
        setState({ step: "verifyDone" });
      } else {
        const info = await checkActionCode(auth, oobCode);
        await applyActionCode(auth, oobCode);
        setState({ step: "recoverDone", email: String(info.data.email ?? "") });
      }
    } catch (caught) {
      setState({ step: "error", mode, message: actionErrorMessage(caught, mode) });
    }
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const message = newPasswordProblem(password, confirm);
    setProblem(message);
    if (message) return;
    setBusy(true);
    try {
      const { confirmPasswordReset } = await import("firebase/auth");
      await confirmPasswordReset(firebaseAuth(), code, password);
      setPassword("");
      setConfirm("");
      setState({ step: "resetDone" });
    } catch (caught) {
      const failed = actionErrorMessage(caught, "resetPassword");
      const code2 = (caught as { code?: string })?.code;
      if (code2 === "auth/weak-password" || code2 === "auth/network-request-failed") setProblem(failed);
      else setState({ step: "error", mode: "resetPassword", message: failed });
    } finally {
      setBusy(false);
    }
  }

  const next = continueUrl ?? "/";

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-10">
      <section className={cardClass} aria-live="polite">
        <div className="mb-5 flex justify-center">
          <Link href="/" className={`inline-flex rounded-lg ${focusClass}`} aria-label="Blixtbo, till startsidan">
            <Wordmark />
          </Link>
        </div>

        {state.step === "loading" ? (
          <p className="text-center text-sm text-soft" role="status">
            Kontrollerar länken…
          </p>
        ) : null}

        {state.step === "reset" ? (
          <form noValidate onSubmit={submitPassword}>
            <h1 className="text-center font-serif text-3xl tracking-[-0.03em] text-ink">Nytt lösenord</h1>
            <p className="mx-auto mt-2 max-w-[34ch] text-center text-sm leading-6 text-soft">
              Välj ett nytt lösenord för <span className="font-medium text-ink">{state.email}</span>.
            </p>
            <label htmlFor="blixtbo-new-password" className="mt-6 block text-sm font-medium text-ink">
              Nytt lösenord
            </label>
            <div className="relative mt-1.5">
              <input
                id="blixtbo-new-password"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={problem ? true : undefined}
                aria-describedby="blixtbo-new-password-message"
                className={`h-12 w-full rounded-xl border bg-white px-3.5 pr-20 text-base text-ink ${problem ? "border-danger" : "border-line"} focus-visible:border-pine ${focusClass}`}
              />
              <button
                type="button"
                className={`absolute inset-y-0 right-1.5 my-1.5 rounded-lg px-3 text-sm font-medium text-pine ${focusClass}`}
                aria-pressed={show}
                onClick={() => setShow((value) => !value)}
              >
                {show ? "Dölj" : "Visa"}
              </button>
            </div>
            <label htmlFor="blixtbo-new-password-2" className="mt-3 block text-sm font-medium text-ink">
              Upprepa lösenordet
            </label>
            <input
              id="blixtbo-new-password-2"
              type={show ? "text" : "password"}
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              aria-describedby="blixtbo-new-password-message"
              className={`mt-1.5 h-12 w-full rounded-xl border bg-white px-3.5 text-base text-ink ${problem ? "border-danger" : "border-line"} focus-visible:border-pine ${focusClass}`}
            />
            <p id="blixtbo-new-password-message" className="mt-1.5 min-h-5 text-sm leading-5" role={problem ? "alert" : undefined}>
              {problem ? <span className="text-danger">{problem}</span> : <span className="text-soft">Minst 8 tecken.</span>}
            </p>
            <button type="submit" className={`${primary} mt-3`} disabled={busy} aria-busy={busy}>
              {busy ? "Sparar…" : "Spara nytt lösenord"}
            </button>
          </form>
        ) : null}

        {state.step === "resetDone" ? (
          <div className="text-center">
            <h1 className="font-serif text-3xl tracking-[-0.03em] text-ink">Lösenordet är ändrat</h1>
            <p className="mx-auto mt-2 max-w-[34ch] text-sm leading-6 text-soft">Logga in med ditt nya lösenord.</p>
            <a href={next} className={`${primary} mt-6`}>
              Fortsätt till Blixtbo
            </a>
          </div>
        ) : null}

        {state.step === "verifyDone" ? (
          <div className="text-center">
            <h1 className="font-serif text-3xl tracking-[-0.03em] text-ink">E-postadressen är bekräftad</h1>
            <p className="mx-auto mt-2 max-w-[34ch] text-sm leading-6 text-soft">Tack. Nu kan du fortsätta i Blixtbo.</p>
            <a href={next} className={`${primary} mt-6`}>
              Fortsätt till Blixtbo
            </a>
          </div>
        ) : null}

        {state.step === "recoverDone" ? (
          <div className="text-center">
            <h1 className="font-serif text-3xl tracking-[-0.03em] text-ink">E-postadressen är återställd</h1>
            <p className="mx-auto mt-2 max-w-[36ch] text-sm leading-6 text-soft">
              Kontot använder {state.email ? <span className="font-medium text-ink">{state.email}</span> : "den gamla adressen"} igen. Var det inte du som bad om ändringen
              bör du byta lösenord.
            </p>
            <a href="/" className={`${primary} mt-6`}>
              Gå till Blixtbo
            </a>
          </div>
        ) : null}

        {state.step === "error" ? (
          <div className="text-center">
            <h1 className="font-serif text-3xl tracking-[-0.03em] text-ink">Länken fungerar inte</h1>
            <p className="mx-auto mt-2 max-w-[36ch] text-sm leading-6 text-soft" role="alert">
              {state.message}
            </p>
            <a href="/" className={`${primary} mt-6`}>
              Till Blixtbo
            </a>
          </div>
        ) : null}
      </section>
    </main>
  );
}
