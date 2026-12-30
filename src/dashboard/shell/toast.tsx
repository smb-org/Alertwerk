import type { ReactNode } from "react";

export interface ToastSnapshot {
  content: ReactNode;
  kind: string;
  role: "status" | "alert";
  live: "polite" | "assertive";
  action?: true;
}

const ACTION_MS = 10_000;
/** Ein längerer Fehlertext ist in 4 Sekunden nicht zu lesen; er bleibt so lange stehen wie ein Hinweis. */
const LONG_TEXT = 80;
let current: ToastSnapshot | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function subscribeToast(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getToastSnapshot(): ToastSnapshot | null {
  return current;
}

export function clearToast(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  current = null;
  publish();
}

export function clearToastIf(expected: ToastSnapshot | null): void {
  if (expected !== null && current === expected) clearToast();
}

/** Erfolg, Hinweis oder Fehler. Rot ist nur der Fehler; ein Hinweis bleibt länger stehen. */
type ToastKind = "status" | "hint" | "error";

type Toast = ((text: string, kind?: ToastKind) => void) & {
  sticky: (content: ReactNode, kind?: string) => void;
  /** Eine Meldung mit Knopf, etwa „Rückgängig“; sie bleibt länger stehen. */
  action: (content: ReactNode) => void;
};

export const toast: Toast = Object.assign(
  (text: string, kind: ToastKind = "status") => {
    setToast({ content: text, kind, role: kind === "error" ? "alert" : "status",
      live: kind === "error" ? "assertive" : "polite" }, false,
    kind === "hint" || (kind === "error" && text.length > LONG_TEXT) ? ACTION_MS : undefined);
  },
  { sticky: (content: ReactNode, kind = "error") => setToast({ content, kind, role: "alert", live: "assertive" }, true),
    action: (content: ReactNode) => setToast({ content, kind: "status", role: "status", live: "polite", action: true }, false, ACTION_MS) }
);

/** Zeiger oder Fokus auf einer Meldung mit Knopf: Sie bleibt stehen, danach läuft die volle Zeit neu. */
export function holdToast(hold: boolean): void {
  if (!current?.action) return;
  if (timer !== undefined) clearTimeout(timer);
  timer = hold ? undefined : setTimeout(clearToast, ACTION_MS);
}

function setToast(next: ToastSnapshot, sticky: boolean, duration = 4_000): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  current = next;
  publish();
  if (!sticky) timer = setTimeout(clearToast, duration);
}

function publish(): void {
  for (const listener of listeners) listener();
}
