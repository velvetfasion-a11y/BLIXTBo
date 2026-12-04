/** Small shared state so the sign-in card and the auth bootstrap show the same spinner and error. */

export type FlowProvider = "google" | "apple";

/** verify: the e-post address waiting for its confirmation link (GB-54). */
type Flow = { opening: FlowProvider | null; error: string; verify: string };

const IDLE: Flow = { opening: null, error: "", verify: "" };
let flow: Flow = IDLE;
const listeners = new Set<() => void>();

export function getAuthFlow(): Flow {
  return flow;
}

export function getServerAuthFlow(): Flow {
  return IDLE;
}

export function setAuthFlow(patch: Partial<Flow>) {
  const next = { ...flow, ...patch };
  if (next.opening === flow.opening && next.error === flow.error && next.verify === flow.verify) return;
  flow = next;
  listeners.forEach((listener) => listener());
}

export function subscribeAuthFlow(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
