import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach } from "vitest";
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
