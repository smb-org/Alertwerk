import { afterAll, afterEach } from "vitest";

// Worker tests never reach the network. This setup file replaces fetch for the isolate that runs the tests, the Worker
// and its Durable Objects; vitest.worker.config.ts additionally cuts off the runtime's outbound service.
// A test with its own answer wins: vi.stubGlobal("fetch", …) replaces this guard until vi.unstubAllGlobals(), and
// fixtures from setFetchFixturesForTest are used before fetch is called at all.
// Product code often catches fetch errors, so every blocked request is also recorded and fails the test afterwards.

const HELIX = "https://api.twitch.tv/helix";
const blocked: string[] = [];

/** Fetch of the runtime, behind the guard. Only for checking that the outbound service is cut off, too. */
export const outboundFetch = globalThis.fetch;

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  // Two lookups run on the side and default to an empty list. Every full alarm tick may refresh the live state: the
  // channel is offline. Alerts and channel lists look up avatars of users that are not cached yet, which depends on
  // the order and timing of earlier tests: Twitch knows none of them.
  if (method === "GET" && (url.startsWith(`${HELIX}/streams?`) || url.startsWith(`${HELIX}/users?`))) {
    return Response.json({ data: [] });
  }
  blocked.push(`${method} ${url}`);
  throw new Error(`Unerwartete Anfrage nach außen: ${method} ${url}`);
};

/** The requests blocked so far. Reading them accepts them, for tests of this guard. */
export function takeBlockedRequests(): string[] {
  return blocked.splice(0);
}

function failOnBlockedRequests(): void {
  const requests = takeBlockedRequests();
  if (requests.length === 0) return;
  throw new Error(`Unerwartete Anfrage nach außen. Im Test beantworten, etwa mit setFetchFixturesForTest oder ` +
    `vi.stubGlobal("fetch", …):\n${requests.join("\n")}`);
}

// Hooks of setup files run after those of the test file, so requests made during its cleanup count, too.
afterEach(failOnBlockedRequests);
// Requests from background work that finished after the last test.
afterAll(failOnBlockedRequests);
