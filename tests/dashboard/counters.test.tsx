import { openView, openViewWhenReady } from "./navigation";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { renderDashboard } from "./test-utils";

interface CounterFixture {
  name: string;
  label: string;
  value: number;
  goal: number | null;
}

interface CapturedCall {
  path: string;
  method: string;
  body?: Record<string, unknown>;
}

const seedCounters: CounterFixture[] = [
  { name: "subs", label: "Subs", value: 25, goal: 50 }
];

let execCommandDescriptor: PropertyDescriptor | undefined;

function installSettingsApi(initialCounters: CounterFixture[] = seedCounters,
  options: { countersFail?: boolean; deferWrites?: boolean } = {}) {
  let counters = structuredClone(initialCounters);
  let failCounters = options.countersFail ?? false;
  const calls: CapturedCall[] = [];
  const pendingWrites: Array<{ method: string; response: Response; resolve: (response: Response) => void }> = [];
  function writeResponse(method: string, response: Response): Promise<Response> {
    if (!options.deferWrites) return Promise.resolve(response);
    return new Promise((resolve) => pendingWrites.push({ method, response, resolve }));
  }
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    const path = url.pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ path, method, ...(body ? { body } : {}) });

    if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
    ] });
    if (path === "/api/c/1234/counters") {
      if (method === "GET") return failCounters
        ? new Response("{}", { status: 500 })
        : Response.json({ generation: 0, counters });
      if (method === "POST") {
        const label = String(body?.label ?? "");
        if (counters.some((counter) => counter.label.trim().toLowerCase() === label.trim().toLowerCase())) {
          return Response.json({ error: "counter_label_taken" }, { status: 409 });
        }
        const name = "twitch-subs";
        const counter = { name, label, value: 0, goal: null };
        counters = [...counters, counter];
        return writeResponse(method, Response.json(counter, { status: 201 }));
      }
    }
    const counterMatch = path.match(/^\/api\/c\/1234\/counters\/([a-z0-9_-]+)$/u);
    if (counterMatch && method === "PATCH") {
      const nextLabel = typeof body?.label === "string" ? body.label.trim().toLowerCase() : null;
      if (nextLabel !== null && counters.some((counter) => counter.name !== counterMatch[1] &&
          counter.label.trim().toLowerCase() === nextLabel)) {
        return Response.json({ error: "counter_label_taken" }, { status: 409 });
      }
      counters = counters.map((counter) => counter.name === counterMatch[1]
        ? { ...counter, ...(typeof body?.label === "string" ? { label: body.label } : {}),
          ...(Object.hasOwn(body ?? {}, "goal") ? { goal: body?.goal as number | null } : {}) }
        : counter);
      return writeResponse(method, Response.json(counters.find((counter) => counter.name === counterMatch[1])));
    }
    if (counterMatch && method === "DELETE") {
      return Response.json({ error: "counter_in_use", rules: ["Subs zählen", "Resubs zählen"] }, { status: 409 });
    }
    const valueMatch = path.match(/^\/api\/c\/1234\/counters\/([a-z0-9_-]+)\/value$/u);
    if (valueMatch && method === "POST") {
      counters = counters.map((counter) => counter.name === valueMatch[1] ? { ...counter,
        value: typeof body?.value === "number" ? body.value : counter.value + Number(body?.delta) } : counter);
      return Response.json(counters.find((counter) => counter.name === valueMatch[1]));
    }
    const resetMatch = path.match(/^\/api\/c\/1234\/counters\/([a-z0-9_-]+)\/reset$/u);
    if (resetMatch && method === "POST") {
      counters = counters.map((counter) => counter.name === resetMatch[1] ? { ...counter, value: 0 } : counter);
      return Response.json(counters.find((counter) => counter.name === resetMatch[1]));
    }

    if (path.endsWith("/links")) return Response.json({ links: { goal: "https://alertwerk.test/goal/signed-token" } });
    if (path.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    if (path.endsWith("/alerts")) return Response.json({ alerts: [] });
    if (path.endsWith("/media")) return Response.json({ media: [] });
    if (path.endsWith("/config")) return Response.json({ config: {}, block_terms: [], revision: 1 });
    if (path.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
    if (path.endsWith("/topfi/status")) return Response.json({ ready: false });
    if (path.endsWith("/topfi")) return Response.json({ enabled: false, embed: {} });
    if (path.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [],
      overlay_socket: { connected: false, count: 0 }, queue_size: 0 });
    if (path.endsWith("/lists")) return Response.json({ lists: [] });
    if (path.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
    if (path.endsWith("/members")) return Response.json({ members: [] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetcher);
  return {
    calls,
    setCounters(next: CounterFixture[]) { counters = structuredClone(next); },
    recoverCounters() { failCounters = false; },
    releaseWrite(method: string) {
      const index = pendingWrites.findIndex((write) => write.method === method);
      const pending = index < 0 ? undefined : pendingWrites.splice(index, 1)[0];
      if (!pending) throw new Error(`counter_write_not_pending:${method}`);
      pending.resolve(pending.response);
    }
  };
}

/** Die rechte Seite mit dem gewählten Zähler; Name und Stand stehen auch links in der Zeile. */
async function detail(name = "subs") {
  return within(await waitFor(() => {
    const element = document.querySelector<HTMLElement>(`[data-counter="${name}"]`);
    if (!element) throw new Error("counter_detail_missing");
    return element;
  }));
}

async function openCounters(): Promise<void> {
  renderDashboard(<SettingsPage channelId="1234" />);
  await openViewWhenReady("Zähler");
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "confirm");
  Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  execCommandDescriptor = undefined;
});

describe("Zähler section", () => {
  it("lists current values, goals, progress, and copies a counter-specific goal link", async () => {
    const api = installSettingsApi();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    await openCounters();

    expect((await detail()).getByRole("heading", { name: "Subs" })).toBeInTheDocument();
    expect((await detail()).getByText("25")).toBeInTheDocument();
    expect(screen.getByText("Ziel: 50")).toBeInTheDocument();
    expect((await detail()).getByRole("progressbar", { name: "Fortschritt für Subs" })).toHaveAttribute("aria-valuenow", "25");
    fireEvent.click(screen.getByRole("button", { name: "Zielleisten-Link für Subs kopieren" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://alertwerk.test/goal/signed-token?counter=subs"));
    expect(api.calls.some((call) => call.path === "/api/c/1234/links")).toBe(true);
  });

  it("reports rejected fallback copy and removes the temporary textarea", async () => {
    execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    installSettingsApi();
    await openCounters();

    fireEvent.click(await screen.findByRole("button", { name: "Zielleisten-Link für Subs kopieren" }));

    await waitFor(() => expect(screen.getByRole("alert"))
      .toHaveTextContent("Der Zielleisten-Link konnte nicht kopiert werden."), { timeout: 500 });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(screen.queryByText("Zielleisten-Link kopiert.")).not.toBeInTheDocument();
    expect(document.querySelector("textarea[readonly]")).toBeNull();
  });

  it("disables create, rename, and goal inputs while their saves are pending", async () => {
    const api = installSettingsApi(seedCounters, { deferWrites: true });
    await openCounters();

    const createInput = await screen.findByRole("textbox", { name: "Anzeigename des neuen Zählers" });
    fireEvent.change(createInput, { target: { value: "Noch ein Zähler" } });
    fireEvent.click(screen.getByRole("button", { name: "Zähler anlegen" }));
    await waitFor(() => expect(createInput).toBeDisabled());
    api.releaseWrite("POST");
    await waitFor(() => expect(createInput).not.toBeDisabled());
    expect(createInput).toHaveValue("");

    // Der neue Zähler ist gewählt; zurück zu Subs.
    fireEvent.click(screen.getByRole("button", { name: "Subs" }));
    fireEvent.click(screen.getByRole("button", { name: "Anzeigename umbenennen: Subs" }));
    const renameInput = screen.getByRole("textbox", { name: "Neuer Anzeigename für Subs" });
    fireEvent.change(renameInput, { target: { value: "Renamed Subs" } });
    fireEvent.click(screen.getByRole("button", { name: "Anzeigename speichern" }));
    await waitFor(() => expect(renameInput).toBeDisabled());
    api.releaseWrite("PATCH");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Neuer Anzeigename für Subs" }))
      .not.toBeInTheDocument());

    const goalInput = screen.getByRole("spinbutton", { name: "Ziel für Renamed Subs" });
    fireEvent.change(goalInput, { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Ziel speichern" }));
    await waitFor(() => expect(goalInput).toBeDisabled());
    api.releaseWrite("PATCH");
    await waitFor(() => expect(goalInput).not.toBeDisabled());
    expect(goalInput).toHaveValue(100);
  });

  it("refreshes counter values after returning to the section", async () => {
    const api = installSettingsApi();
    await openCounters();
    expect((await detail()).getByText("25")).toBeInTheDocument();

    api.setCounters([{ name: "subs", label: "Subs", value: 26, goal: 50 }]);
    openView("Listen");
    openView("Zähler");

    await waitFor(async () => expect((await detail()).getByText("26")).toBeInTheDocument());
  });

  it("creates a counter using only its display label", async () => {
    const api = installSettingsApi([]);
    await openCounters();

    fireEvent.change(screen.getByRole("textbox", { name: "Anzeigename des neuen Zählers" }), {
      target: { value: "Twitch Subs" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Zähler anlegen" }));

    expect(await screen.findByRole("heading", { name: "Twitch Subs" })).toBeInTheDocument();
    expect(api.calls.find((call) => call.path === "/api/c/1234/counters" && call.method === "POST")?.body)
      .toEqual({ label: "Twitch Subs" });
  });

  it("shows the reserved message when a new counter label is already taken", async () => {
    installSettingsApi();
    await openCounters();
    expect((await detail()).getByRole("heading", { name: "Subs" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Anzeigename des neuen Zählers" }), {
      target: { value: "  sUBS  " }
    });
    fireEvent.click(screen.getByRole("button", { name: "Zähler anlegen" }));

    const message = await screen.findByText("Diesen Namen gibt es schon.");
    expect(message.closest(".counter-feedback")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-counter]")).toHaveLength(1);
  });

  it("renames a counter and sets or clears its goal", async () => {
    const api = installSettingsApi();
    await openCounters();

    fireEvent.click(await screen.findByRole("button", { name: "Anzeigename umbenennen: Subs" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Neuer Anzeigename für Subs" }), {
      target: { value: "Abo-Zähler" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Anzeigename speichern" }));
    await screen.findByRole("heading", { name: "Abo-Zähler" });
    expect(api.calls.find((call) => call.path.endsWith("/counters/subs") && call.method === "PATCH")?.body)
      .toEqual({ label: "Abo-Zähler" });

    fireEvent.click(screen.getByRole("button", { name: "Ziel entfernen: Abo-Zähler" }));
    await waitFor(() => expect(api.calls.some((call) => call.path.endsWith("/counters/subs") && call.method === "PATCH" &&
      Object.hasOwn(call.body ?? {}, "goal") && call.body?.goal === null)).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Ziel setzen: Abo-Zähler" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Ziel für Abo-Zähler" }), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Ziel speichern" }));
    await screen.findByText("Ziel: 100");
    expect(api.calls.find((call) => call.path.endsWith("/counters/subs") && call.method === "PATCH" && call.body?.goal)
      ?.body).toEqual({ goal: 100 });

    fireEvent.click(await screen.findByRole("button", { name: "Ziel entfernen: Abo-Zähler" }));
    await waitFor(() => expect(api.calls.some((call) => call.path.endsWith("/counters/subs") && call.method === "PATCH" &&
      Object.hasOwn(call.body ?? {}, "goal") && call.body?.goal === null)).toBe(true));
  });

  it("shows the reserved message when a counter is renamed to another counter label", async () => {
    installSettingsApi([
      { name: "subs", label: "Subs", value: 25, goal: 50 },
      { name: "raids", label: "Raids", value: 2, goal: null }
    ]);
    await openCounters();

    fireEvent.click(await screen.findByRole("button", { name: "Raids" }));
    fireEvent.click(screen.getByRole("button", { name: "Anzeigename umbenennen: Raids" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Neuer Anzeigename für Raids" }), {
      target: { value: "  sUBS  " }
    });
    fireEvent.click(screen.getByRole("button", { name: "Anzeigename speichern" }));

    const message = await screen.findByText("Diesen Namen gibt es schon.");
    expect(message.closest('[data-counter="raids"]')).toBeInTheDocument();
    // Der gespeicherte Name steht weiter in der Zeile links; rechts ist das Feld noch offen.
    expect(screen.getByRole("button", { name: "Raids" })).toBeInTheDocument();
  });

  it("confirms reset in the page before sending the reset request", async () => {
    const api = installSettingsApi();
    const confirm = vi.fn();
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
    await openCounters();

    fireEvent.click(await screen.findByRole("button", { name: "Zurücksetzen: Subs" }));

    expect(screen.getByText("„Subs“ auf 0 setzen?")).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Auf 0 zurücksetzen" }));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/c/1234/counters/subs/reset" &&
      call.method === "POST")).toBe(true));
    await waitFor(async () => expect((await detail()).getByText("0")).toBeInTheDocument());
  });

  it("shows the referencing rules when counter deletion is blocked", async () => {
    installSettingsApi();
    await openCounters();

    fireEvent.click(await screen.findByRole("button", { name: "Zähler löschen: Subs" }));
    fireEvent.click(screen.getByRole("button", { name: "Löschen bestätigen" }));

    const message = await screen.findByText("Dieser Zähler wird in folgenden Regeln verwendet: Subs zählen, Resubs zählen.");
    expect(message.closest('[data-counter="subs"]')).toBeInTheDocument();
  });

  it("invites creating the first counter and explains what it counts", async () => {
    installSettingsApi([]);
    await openCounters();

    expect(await screen.findByText("Erstelle deinen ersten Zähler.")).toBeInTheDocument();
    expect(screen.getByText("Ein Zähler zählt z. B. Subs für eine Zielleiste.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Anzeigename des neuen Zählers" })).toBeInTheDocument();
  });

  it("verliert bei schnellen Klicks auf Plus keinen Schritt", async () => {
    const api = installSettingsApi();
    await openCounters();

    const plus = await screen.findByRole("button", { name: "Eins dazuzählen: Subs" });
    fireEvent.click(plus);
    fireEvent.click(plus);
    fireEvent.click(plus);

    // Sofort sichtbar, noch bevor die erste Antwort da ist.
    expect((await detail()).getByText("28")).toBeInTheDocument();
    await waitFor(() => expect(api.calls.filter((call) => call.path.endsWith("/counters/subs/value"))
      .map((call) => call.body)).toEqual([{ delta: 1 }, { delta: 1 }, { delta: 1 }]));
    await waitFor(async () => expect((await detail()).getByText("28")).toBeInTheDocument());
  });

  it("setzt den Stand auf einen eingegebenen Wert", async () => {
    const api = installSettingsApi();
    await openCounters();

    fireEvent.change(await screen.findByRole("spinbutton", { name: "Stand für Subs" }), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Stand setzen" }));

    await waitFor(() => expect(api.calls.find((call) => call.path.endsWith("/counters/subs/value"))?.body)
      .toEqual({ value: 40, generation: 0 }));
    await waitFor(async () => expect((await detail()).getByText("40")).toBeInTheDocument());
  });

  it("shows a retry action when counters fail to load", async () => {
    const api = installSettingsApi([], { countersFail: true });
    await openCounters();

    expect(await screen.findByText("Zähler konnten nicht geladen werden.")).toBeInTheDocument();
    api.recoverCounters();
    fireEvent.click(screen.getByRole("button", { name: "Zähler erneut laden" }));
    expect(await screen.findByText("Erstelle deinen ersten Zähler.")).toBeInTheDocument();
  });
});
