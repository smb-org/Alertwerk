import type { ReactNode } from "react";

export interface ToastSnapshot {
  content: ReactNode;
  kind: string;
  role: "status" | "alert";
  live: "polite" | "assertive";
}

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

type Toast = ((text: string, kind?: "status" | "error") => void) & {
  sticky: (content: ReactNode, kind?: string) => void;
};

export const toast: Toast = Object.assign(
  (text: string, kind: "status" | "error" = "status") => {
    setToast({ content: text, kind, role: kind === "error" ? "alert" : "status",
      live: kind === "error" ? "assertive" : "polite" }, false);
  },
  { sticky: (content: ReactNode, kind = "error") => setToast({ content, kind, role: "alert", live: "assertive" }, true) }
);

function setToast(next: ToastSnapshot, sticky: boolean): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  current = next;
  publish();
  if (!sticky) timer = setTimeout(clearToast, 4_000);
}

function publish(): void {
  for (const listener of listeners) listener();
}
