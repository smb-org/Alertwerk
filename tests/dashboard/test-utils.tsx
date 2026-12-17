import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { clearToast } from "../../src/dashboard/shell/toast";

afterEach(() => {
  cleanup();
  clearToast();
  window.history.replaceState(null, "", "/");
});

export function testClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  });
}

export function renderDashboard(element: ReactElement, client = testClient()) {
  const view = render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  return {
    client,
    ...view,
    rerender: (next: ReactElement) => view.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>)
  };
}

/**
 * happy-dom wertet Medienabfragen nicht gegen das gestellte `innerWidth` aus. Wie im Browser kommt
 * `change` nur, wenn sich das Ergebnis ändert, `resize` bei jeder Größenänderung.
 */
export function stubMatchMedia(): void {
  vi.stubGlobal("matchMedia", (media: string) => {
    const limit = Number(/^\(min-width: (\d+)px\)$/u.exec(media)?.[1]);
    const query = Object.defineProperty(new EventTarget(), "matches", { get: () => window.innerWidth >= limit });
    let reported = window.innerWidth >= limit;
    window.addEventListener("resize", () => {
      if (reported === window.innerWidth >= limit) return;
      reported = !reported;
      query.dispatchEvent(new Event("change"));
    });
    return query;
  });
}

export function resizeTo(width: number, height = 900): void {
  act(() => {
    Object.assign(window, { innerWidth: width, innerHeight: height });
    window.dispatchEvent(new Event("resize"));
  });
}
