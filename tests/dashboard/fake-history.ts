import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Der Verlauf eines Browsers: happy-dom kennt weder Zurück noch eingetippte Adressen. `replaceState` und `pushState` der
 * Anwendung landen darin; `go` und `type` melden sich wie im Browser erst danach mit `popstate`.
 */
export function fakeHistory(start: string) {
  const move = window.history.replaceState.bind(window.history);
  const entries: Array<{ hash: string; state: unknown }> = [{ hash: start, state: null }];
  let at = 0;
  const apply = (): void => { move(entries[at]!.state, "", entries[at]!.hash || "/"); };
  const hashOfUrl = (url: string | URL | null | undefined): string =>
    url === undefined || url === null || url === "" ? entries[at]!.hash : new URL(url, window.location.href).hash;
  const travel = (to: number): void => {
    if (to < 0 || to >= entries.length || to === at) return;
    at = to;
    apply();
    window.dispatchEvent(new PopStateEvent("popstate", { state: entries[at]!.state }));
  };
  apply();
  vi.spyOn(window.history, "replaceState").mockImplementation((state: unknown, _title, url) => {
    entries[at] = { hash: hashOfUrl(url), state };
    apply();
  });
  vi.spyOn(window.history, "pushState").mockImplementation((state: unknown, _title, url) => {
    entries.splice(at + 1, Infinity, { hash: hashOfUrl(url), state });
    at += 1;
    apply();
  });
  vi.spyOn(window.history, "go").mockImplementation((delta = 0) => { setTimeout(() => { travel(at + delta); }, 0); });
  const settle = (action: () => void) => act(async () => {
    action();
    await new Promise((done) => { setTimeout(done, 10); });
  });
  return {
    hashes: () => entries.map(({ hash }) => hash),
    hash: () => window.location.hash,
    /** Zurück, Vorwärts oder mehrere Schritte auf einmal, samt dem Rückweg nach einer Ablehnung. */
    go: (delta: number) => settle(() => { travel(at + delta); }),
    /** In der Adresszeile eingegeben; dieselbe Adresse ersetzt den Eintrag. */
    type: (hash: string) => settle(() => {
      if (hash === entries[at]!.hash) entries[at] = { hash, state: null };
      else { entries.splice(at + 1, Infinity, { hash, state: null }); at += 1; }
      apply();
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    })
  };
}
