"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { AuthCard, type AuthErrors, type AuthMode, type AuthView } from "@/components/auth-card";
import { appleErrorMessage, googleErrorMessage, signInWithApple, signInWithGoogle, signOutGoogle } from "@/lib/firebase/auth";
import { getAuthFlow, getServerAuthFlow, setAuthFlow, subscribeAuthFlow } from "@/lib/firebase/auth-flow";
import { firebaseConfigured } from "@/lib/firebase/client";
import { completeSignIn } from "@/lib/firebase/complete-sign-in";
import { emailErrorField, emailErrorMessage, type EmailAction } from "@/lib/firebase/email-errors";
import { useStore } from "@/lib/store";

type Provider = "google" | "apple";

// GB-54: e-post/lösenord is a real Firebase account. Sign-up mails a confirmation link; Glömt lösenord mails Firebase's reset link.
const EMAIL_LOGIN = true as boolean;

function emailProblem(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "Skriv din e-postadress.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return "Skriv en giltig e-postadress.";
  return "";
}

function passwordProblem(value: string, mode: AuthMode) {
  if (!value) return "Skriv ditt lösenord.";
  if (mode === "signup" && value.length < 8) return "Lösenordet behöver minst 8 tecken.";
  return "";
}

function confirmProblem(password: string, confirm: string) {
  if (!confirm) return "Bekräfta lösenordet.";
  if (password !== confirm) return "Lösenorden matchar inte.";
  return "";
}

export function SignIn({ variant = "embedded" }: { variant?: "page" | "embedded" }) {
  const store = useStore();
  const router = useRouter();
  // The spinner and the error are shared with AuthBootstrap, which finishes redirect sign-ins.
  const flow = useSyncExternalStore(subscribeAuthFlow, getAuthFlow, getServerAuthFlow);
  const opening: Provider | null = flow.opening;
  const error = flow.error;
  const setOpening = (value: Provider | null) => setAuthFlow({ opening: value });
  const setError = (value: string) => setAuthFlow({ error: value });
  const [mode, setMode] = useState<AuthMode>("login");
  const [view, setView] = useState<AuthView>("credentials");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errors, setErrors] = useState<AuthErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState("");
  const shownView: AuthView = flow.verify ? "verify" : view;
  const shownEmail = flow.verify || email;

  useEffect(() => () => setAuthFlow({ opening: null, error: "" }), []);

  async function continueProvider(provider: Provider) {
    setError("");
    setOpening(provider);
    if (!firebaseConfigured()) {
      setError(
        provider === "apple"
          ? "Apple-inloggningen är inte tillgänglig just nu. Försök igen om en stund."
          : "Google-inloggningen är inte tillgänglig just nu. Försök igen om en stund.",
      );
      setOpening(null);
      return;
    }
    try {
      const result = provider === "apple" ? await signInWithApple() : await signInWithGoogle();
      if (!result) return;
      const outcome = await completeSignIn(store, { credential: result, method: provider });
      if (!outcome.ok) {
        setError(outcome.message);
        setOpening(null);
        return;
      }
      router.push("/guide");
    } catch (caught) {
      console.error(caught);
      setError(provider === "apple" ? appleErrorMessage(caught) : googleErrorMessage(caught));
      setOpening(null);
      await signOutGoogle().catch(() => undefined);
    }
  }

  useEffect(() => {
    if (variant !== "page") return;
    const title =
      shownView === "verify"
        ? "Bekräfta e-post · Blixtbo"
        : view === "credentials" ? (mode === "signup" ? "Skapa konto · Blixtbo" : "Logga in · Blixtbo") : "Återställ lösenord · Blixtbo";
    document.title = title;
  }, [variant, mode, view, shownView]);

  function clearField(field: keyof AuthErrors) {
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }

  function showEmailError(caught: unknown, action: EmailAction) {
    const message = emailErrorMessage(caught, action);
    const field = emailErrorField(caught);
    if (action !== "verify" && (field === "email" || action === "reset")) {
      setErrors({ email: message });
      emailRef.current?.focus();
    } else if (action !== "verify" && field === "password") {
      setErrors({ password: message });
      passwordRef.current?.focus();
    } else {
      setError(message);
    }
  }

  async function enter(credentialUser: Parameters<typeof completeSignIn>[1]) {
    const outcome = await completeSignIn(store, credentialUser);
    if (!outcome.ok) {
      if (outcome.verify !== undefined) {
        setAuthFlow({ verify: outcome.verify || email.trim(), error: "" });
        return false;
      }
      setError(outcome.message);
      return false;
    }
    setAuthFlow({ verify: "", error: "" });
    router.push("/guide");
    return true;
  }

  async function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (opening || submitting) return;
    if (!EMAIL_LOGIN) {
      setError("Logga in med Apple eller Google.");
      return;
    }
    if (!firebaseConfigured()) {
      setError("Inloggningen är inte tillgänglig just nu. Försök igen om en stund.");
      return;
    }
    const { sendReset, signInWithEmail, signUpWithEmail } = await import("@/lib/firebase/email-auth");
    if (view === "forgot") {
      const emailMessage = emailProblem(email);
      setErrors({ email: emailMessage });
      if (emailMessage) {
        emailRef.current?.focus();
        return;
      }
      setSubmitting(true);
      try {
        await sendReset(email);
        setView("forgotSent");
      } catch (caught) {
        // Unknown addresses are not revealed: Firebase answers the same way for them.
        if ((caught as { code?: string })?.code === "auth/user-not-found") setView("forgotSent");
        else showEmailError(caught, "reset");
      } finally {
        setSubmitting(false);
      }
      return;
    }
    const next: AuthErrors = {
      email: emailProblem(email),
      password: passwordProblem(password, mode),
      confirm: mode === "signup" ? confirmProblem(password, confirm) : undefined,
    };
    setErrors(next);
    setError("");
    if (next.email) {
      emailRef.current?.focus();
      return;
    }
    if (next.password) {
      passwordRef.current?.focus();
      return;
    }
    if (next.confirm) {
      confirmRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const credential = mode === "signup" ? await signUpWithEmail(email, password) : await signInWithEmail(email, password);
      setPassword("");
      setConfirm("");
      await enter({ credential, method: "email" });
    } catch (caught) {
      showEmailError(caught, mode === "signup" ? "signup" : "login");
    } finally {
      setSubmitting(false);
    }
  }

  async function checkVerified() {
    if (submitting) return;
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      const { refreshVerified } = await import("@/lib/firebase/email-auth");
      const { firebaseAuth } = await import("@/lib/firebase/client");
      const user = await refreshVerified();
      if (!user) {
        setError(firebaseAuth().currentUser ? "E-posten är inte bekräftad än. Tryck på länken i mejlet först." : "Logga in igen med e-post och lösenord.");
        if (!firebaseAuth().currentUser) setAuthFlow({ verify: "" });
        return;
      }
      await enter({ user, method: "email" });
    } catch (caught) {
      showEmailError(caught, "verify");
    } finally {
      setSubmitting(false);
    }
  }

  async function resend() {
    if (submitting) return;
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      const { resendVerification } = await import("@/lib/firebase/email-auth");
      await resendVerification();
      setNotice("Ett nytt mejl är skickat.");
    } catch (caught) {
      showEmailError(caught, "verify");
    } finally {
      setSubmitting(false);
    }
  }

  async function otherEmail() {
    await signOutGoogle().catch(() => undefined);
    setAuthFlow({ verify: "", error: "" });
    setNotice("");
    setMode("signup");
    setView("credentials");
    setPassword("");
    setConfirm("");
  }

  return (
    <AuthCard
      variant={variant}
      mode={mode}
      view={shownView}
      email={shownEmail}
      password={password}
      confirm={confirm}
      showPassword={showPassword}
      showConfirm={showConfirm}
      errors={errors}
      formError={error}
      opening={opening}
      submitting={submitting}
      emailRef={emailRef}
      passwordRef={passwordRef}
      confirmRef={confirmRef}
      onEmail={(value) => {
        setEmail(value);
        clearField("email");
      }}
      onPassword={(value) => {
        setPassword(value);
        clearField("password");
      }}
      onConfirm={(value) => {
        setConfirm(value);
        clearField("confirm");
      }}
      onTogglePassword={() => setShowPassword((shown) => !shown)}
      onToggleConfirm={() => setShowConfirm((shown) => !shown)}
      onMode={(next) => {
        setMode(next);
        setView("credentials");
        setPassword("");
        setConfirm("");
        setShowPassword(false);
        setShowConfirm(false);
        setErrors({});
        setError("");
        setSubmitting(false);
      }}
      onForgot={() => {
        setView("forgot");
        setErrors({});
        setError("");
        setSubmitting(false);
      }}
      onBack={() => {
        setMode("login");
        setView("credentials");
        setErrors({});
        setError("");
        setSubmitting(false);
      }}
      onSubmit={(event) => void submitCredentials(event)}
      onProvider={(provider) => void continueProvider(provider)}
      emailLogin={EMAIL_LOGIN}
      notice={notice}
      onVerified={() => void checkVerified()}
      onResend={() => void resend()}
      onOtherEmail={() => void otherEmail()}
    />
  );
}
