"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { IconCheck, IconChevron, IconLock } from "@/components/icons";
import { Button, cx } from "@/components/ui";
import { postJson } from "@/lib/landlord-cloud";
import {
  SENTINEL,
  closedText,
  inputModeFor,
  isTap,
  liveSocketUrl,
  parseLiveEvent,
  readKeyboardInput,
  specialKey,
  viewportFor,
} from "@/lib/live-login";

type Phase = "connecting" | "live" | "saving" | "verifying" | "connected" | "error";

export type LiveResult = { partial?: "needs_email" | "needs_identity" };

/**
 * The real landlord page, streamed from a browser on Blixtbo's server. The person taps and types in it
 * directly. Blixtbo never reads what is typed. When the landlord shows that they are logged in, only that
 * login is kept (encrypted) and the window closes.
 */
export function LiveLogin({
  sourceId,
  name,
  mode,
  prefill,
  onConnected,
  onBack,
}: {
  sourceId: string;
  name: string;
  mode: "login" | "signup";
  prefill: { name: string; email: string; phone: string };
  onConnected: (result: LiveResult) => void;
  onBack: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("connecting");
  const [address, setAddress] = useState("");
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [showConfirm, setShowConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const socket = useRef<WebSocket | null>(null);
  const size = useRef({ w: 820, h: 640 });
  const mounted = useRef(true);
  const finished = useRef(false);
  const composing = useRef(false);
  const noticeTimer = useRef<number | null>(null);
  const [inputMode, setInputMode] = useState<"text" | "email" | "tel" | "numeric" | "url">("text");

  const send = useCallback((message: Record<string, unknown>) => {
    const ws = socket.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }, []);

  const flash = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 9000);
  }, []);

  const resetKeyboard = useCallback(() => {
    const field = keyboard.current;
    if (!field) return;
    field.value = SENTINEL;
    field.setSelectionRange(1, 1);
  }, []);

  const follow = useCallback(
    async (jobId: string) => {
      setPhase("verifying");
      const deadline = Date.now() + 60_000;
      try {
        while (Date.now() < deadline) {
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
          if (!mounted.current) return;
          const result = await postJson(`/connections/${sourceId}/session/${jobId}`);
          if (result.status === "verified") {
            setMessage(typeof result.message === "string" ? result.message : "");
            setPhase("connected");
            onConnected({ partial: result.partial === "needs_email" || result.partial === "needs_identity" ? result.partial : undefined });
            return;
          }
          if (result.status === "invalid") {
            setProblem(typeof result.message === "string" ? result.message : `${name} godkände inte inloggningen. Inget är kopplat.`);
            setPhase("error");
            return;
          }
        }
        setProblem("Kontrollen tar längre tid än vanligt. Inget är kopplat än. Försök igen om en stund.");
        setPhase("error");
      } catch (caught) {
        if (!mounted.current) return;
        setProblem(caught instanceof Error ? caught.message : "Kontrollen gick inte att göra. Inget är kopplat.");
        setPhase("error");
      }
    },
    [name, onConnected, sourceId],
  );

  const connect = useCallback(async () => {
    finished.current = false;
    try {
      const rect = wrap.current?.getBoundingClientRect();
      const view = viewportFor(rect?.width ?? 600, window.innerHeight);
      const started = await postJson(`/live/${sourceId}/start`, { mode });
      const ws = new WebSocket(liveSocketUrl(String(started.ws), window.location));
      ws.binaryType = "arraybuffer";
      socket.current = ws;
      let latest = 0;
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", ticket: started.ticket, w: view.w, h: view.h }));
      ws.onmessage = async (event) => {
        if (typeof event.data !== "string") {
          const stamp = ++latest;
          const bitmap = await createImageBitmap(new Blob([event.data as ArrayBuffer], { type: "image/jpeg" })).catch(() => null);
          const target = canvas.current;
          if (!bitmap || !target || stamp < latest) return;
          if (target.width !== size.current.w || target.height !== size.current.h) {
            target.width = size.current.w;
            target.height = size.current.h;
          }
          target.getContext("2d")?.drawImage(bitmap, 0, 0, target.width, target.height);
          bitmap.close();
          return;
        }
        const item = parseLiveEvent(event.data);
        if (!item || !mounted.current) return;
        if (item.t === "ready") {
          size.current = { w: item.w, h: item.h };
          setPhase("live");
          window.setTimeout(() => mounted.current && setShowConfirm(true), 20_000);
        } else if (item.t === "url") setAddress(item.url.replace(/^https?:\/\//, ""));
        else if (item.t === "notice") flash(item.text);
        else if (item.t === "prefilled") flash(item.count > 0 ? "Dina uppgifter är ifyllda. Kontrollera dem och fortsätt själv." : "Hittade inga fält att fylla i på den här sidan.");
        else if (item.t === "focus") {
          if (item.editable) {
            setInputMode(inputModeFor(item.type));
            keyboard.current?.focus({ preventScroll: true });
            resetKeyboard();
          } else keyboard.current?.blur();
        } else if (item.t === "saving") setPhase("saving");
        else if (item.t === "captured") {
          finished.current = true;
          void follow(item.job_id);
        } else if (item.t === "error") {
          finished.current = true;
          setProblem(item.text);
          setPhase("error");
        } else if (item.t === "closed" && !finished.current) {
          finished.current = true;
          setProblem(closedText(item.reason, name));
          setPhase("error");
        }
      };
      ws.onclose = () => {
        if (!mounted.current || finished.current) return;
        finished.current = true;
        setProblem("Anslutningen bröts. Inget är kopplat. Försök igen.");
        setPhase("error");
      };
    } catch (caught) {
      if (!mounted.current) return;
      setProblem(caught instanceof Error ? caught.message : "Fönstret kunde inte öppnas. Försök igen.");
      setPhase("error");
    }
  }, [flash, follow, mode, name, resetKeyboard, sourceId]);

  const retry = useCallback(() => {
    setPhase("connecting");
    setProblem("");
    setNotice("");
    setAddress("");
    setShowConfirm(false);
    void connect();
  }, [connect]);

  useEffect(() => {
    mounted.current = true;
    void connect();
    return () => {
      mounted.current = false;
      finished.current = true;
      socket.current?.close();
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
    // open once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Touch and mouse: a tap clicks, a drag scrolls, the wheel scrolls.
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let start: { x: number; y: number; id: number } | null = null;
    let last = { x: 0, y: 0 };
    let moved = false;
    let queued = 0;
    let timer: number | null = null;
    const rel = (event: { clientX: number; clientY: number }) => {
      const rect = target.getBoundingClientRect();
      return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height, px: event.clientX, py: event.clientY, h: rect.height };
    };
    const flush = (x: number, y: number) => {
      if (queued) send({ t: "scroll", x, y, dy: queued });
      queued = 0;
      timer = null;
    };
    const down = (event: PointerEvent) => {
      const point = rel(event);
      start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      last = { x: event.clientX, y: event.clientY };
      moved = false;
      target.setPointerCapture(event.pointerId);
      void point;
    };
    const move = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      if (!moved && !isTap(event.clientX - start.x, event.clientY - start.y)) moved = true;
      if (!moved) return;
      const point = rel(event);
      const scale = size.current.h / point.h;
      queued += (last.y - event.clientY) * scale;
      last = { x: event.clientX, y: event.clientY };
      if (timer === null) timer = window.setTimeout(() => flush(point.x, point.y), 40);
    };
    const up = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const point = rel(event);
      if (!moved) {
        // Focus inside the gesture so iPad raises the keyboard; the server says at once if it was not a field.
        keyboard.current?.focus({ preventScroll: true });
        resetKeyboard();
        send({ t: "tap", x: point.x, y: point.y });
      }
      start = null;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const point = rel(event);
      send({ t: "scroll", x: point.x, y: point.y, dy: event.deltaY });
    };
    target.addEventListener("pointerdown", down);
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
    target.addEventListener("wheel", wheel, { passive: false });
    return () => {
      target.removeEventListener("pointerdown", down);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      target.removeEventListener("wheel", wheel);
      if (timer) window.clearTimeout(timer);
    };
  }, [phase, resetKeyboard, send]);

  function onInput() {
    if (composing.current) return;
    const field = keyboard.current;
    if (!field) return;
    const read = readKeyboardInput(field.value);
    if (read.backspace) send({ t: "key", key: "Backspace" });
    else if (read.text) send({ t: "text", text: read.text });
    resetKeyboard();
  }

  const live = phase === "live";

  return (
    <div className="space-y-3" ref={wrap}>
      <div className="flex items-center gap-2 rounded-2xl border border-line bg-card px-3 py-2">
        <IconLock className="h-4 w-4 shrink-0 text-pine" />
        <p className="min-w-0 flex-1 truncate text-sm" aria-label="Adress hos hyresvärden (kan inte ändras)" data-testid="live-url">
          {address || (phase === "connecting" ? "Öppnar…" : name)}
        </p>
      </div>
      <p className="text-sm font-medium">Du loggar in direkt hos {name}</p>

      <div className={cx("relative overflow-hidden rounded-2xl border border-line bg-white", !live && phase !== "saving" && "min-h-[260px]")}>
        <canvas
          ref={canvas}
          width={820}
          height={640}
          data-testid="live-canvas"
          className={cx("block h-auto w-full touch-none select-none", !live && phase !== "saving" && "invisible h-0")}
          aria-label={`${name} – tryck och skriv direkt på sidan`}
        />
        {phase === "connecting" ? (
          <div className="absolute inset-0 grid place-items-center text-sm text-soft" role="status">
            Öppnar {name}…
          </div>
        ) : null}
        {phase === "saving" || phase === "verifying" ? (
          <div className="absolute inset-0 grid place-items-center bg-paper/80 text-sm font-medium" role="status">
            Kontrollerar att du är inloggad hos {name}…
          </div>
        ) : null}
        {phase === "connected" ? (
          <div className="grid place-items-center gap-3 px-4 py-12 text-center">
            <div className="grid h-14 w-14 place-items-center rounded-full bg-pine-soft text-pine">
              <IconCheck className="h-6 w-6" />
            </div>
            <p className="text-lg font-semibold">Kopplat ✓</p>
            {message ? <p className="text-sm leading-relaxed text-soft">{message}</p> : null}
          </div>
        ) : null}
        {phase === "error" ? (
          <div className="grid gap-3 px-4 py-10 text-center">
            <p className="text-base font-semibold">Inget är kopplat</p>
            <p className="text-sm leading-relaxed text-soft" role="alert">{problem}</p>
            <div>
              <Button size="md" onClick={retry}>Försök igen</Button>
            </div>
          </div>
        ) : null}
      </div>

      <textarea
        ref={keyboard}
        defaultValue={SENTINEL}
        inputMode={inputMode}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none fixed bottom-0 left-0 h-px w-px opacity-0"
        style={{ fontSize: 16 }}
        onInput={onInput}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          onInput();
        }}
        onKeyDown={(event) => {
          const key = specialKey(event);
          if (key) {
            event.preventDefault();
            send({ t: "key", key });
          }
        }}
        onPaste={(event) => {
          const text = event.clipboardData.getData("text");
          event.preventDefault();
          if (text) send({ t: "text", text });
        }}
      />

      {notice ? (
        <p className="rounded-2xl bg-paper-deep px-3 py-2 text-sm leading-relaxed" role="status">{notice}</p>
      ) : null}

      {live ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="soft" onClick={() => send({ t: "prefill", name: prefill.name, email: prefill.email, phone: prefill.phone })}>
            Fyll i mina uppgifter
          </Button>
          <Button size="sm" variant="outline" onClick={() => send({ t: "back" })} aria-label="Tillbaka på sidan">
            <IconChevron className="h-4 w-4 rotate-180" />
          </Button>
          <Button size="sm" variant="outline" onClick={() => send({ t: "reload" })}>
            Ladda om
          </Button>
          {showConfirm ? (
            <Button size="sm" variant="pine" onClick={() => send({ t: "confirm" })}>
              Jag är inloggad
            </Button>
          ) : null}
        </div>
      ) : null}
      {live ? (
        <p className="text-xs leading-relaxed text-soft">
          Det du skriver går direkt till {name}. Blixtbo läser eller sparar det inte. När du är inloggad sparas bara inloggningen, krypterad, och fönstret stängs. Det stängs också efter 10 minuter utan aktivitet.
        </p>
      ) : null}
      {phase !== "connected" ? (
        <button type="button" className="text-sm text-soft" onClick={onBack}>
          Tillbaka
        </button>
      ) : null}
    </div>
  );
}
