import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { keys } from "../../src/dashboard/data/keys";
import { renderDashboard } from "./test-utils";

type Call = { path: string; method: string; body?: Record<string, unknown> };
let clipboardDescriptor: PropertyDescriptor | undefined;

async function setup(options: {
  path?: string;
  status?: Record<string, unknown>;
  subscriptions?: Record<string, unknown>;
  links?: Record<string, unknown>;
  topfi?: Record<string, unknown>;
  deferTopfi?: boolean;
  deferTopfiPut?: boolean;
  members?: Array<{ userId: string; login: string; role: string }>;
  me?: Record<string, unknown>;
} = {}) {
  const calls: Call[] = [];
  let latestTopfi = options.topfi ?? {
    enabled: false, preview_media_id: null, embed: { x: 100, foot: 200, size: 300, subtitles: true },
    scene_place: { scene: { w: 1920, h: 1080 }, x: 64.84, y: 28.52, sw: 26.56 }
  };
  let releaseTopfiLoad: (() => void) | undefined;
  let releaseTopfiPut: (() => void) | undefined;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    const call: Call = { path: url.pathname, method,
      ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) };
    calls.push(call);
    if (url.pathname === "/api/channels") return Response.json({ channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
    ] });
    if (url.pathname === "/auth/me") return Response.json(options.me ?? { channels: [
      { channel_id: "1234", login: "fixture_channel", oauth: { status: "authorized", scopes: ["channel:read:subscriptions"] } }
    ] });
    if (url.pathname.endsWith("/voices")) return method === "PUT"
      ? Response.json({ voice: call.body?.voice }) : Response.json({ voice: "de-DE-Neural2-B" });
    if (url.pathname.endsWith("/topfi/status")) return Response.json({ ready: true });
    if (url.pathname.endsWith("/topfi")) {
      if (method === "PUT") {
        const saveTopfi = () => {
          const embed = { ...(latestTopfi.embed as Record<string, unknown>), ...(call.body?.embed as Record<string, unknown> ?? {}) };
          const requestedPlace = call.body?.scene_place as { x: number; y: number; sw: number } | undefined;
          const expectedPlace = call.body?.expected_scene_place as { x: number; y: number; sw: number } | undefined;
          const currentPlace = latestTopfi.scene_place as { x: number; y: number; sw: number };
          const applyRequestedPlace = requestedPlace && (!expectedPlace ||
            (expectedPlace.x === currentPlace.x && expectedPlace.y === currentPlace.y && expectedPlace.sw === currentPlace.sw));
          if (applyRequestedPlace && requestedPlace) {
            embed.x = Math.round(requestedPlace.x / 100 * 1920);
            embed.size = Math.round(requestedPlace.sw / 100 * 1920);
            embed.foot = Math.round(requestedPlace.y / 100 * 1080) + Number(embed.size);
          }
          const scene_place = applyRequestedPlace && requestedPlace ? requestedPlace : { x: Number(embed.x) / 1920 * 100,
            y: (Number(embed.foot) - Number(embed.size)) / 1080 * 100, sw: Number(embed.size) / 1920 * 100 };
          latestTopfi = { ...latestTopfi, ...call.body, embed, scene_place };
          return Response.json(latestTopfi);
        };
        if (options.deferTopfiPut) return new Promise<Response>((resolve) => { releaseTopfiPut = () => resolve(saveTopfi()); });
        return saveTopfi();
      }
      if (options.deferTopfi) return new Promise<Response>((resolve) => {
        releaseTopfiLoad = () => resolve(Response.json(latestTopfi));
      });
      return Response.json(latestTopfi);
    }
    if (url.pathname.endsWith("/status")) return Response.json(options.status ?? { configured: {}, unconfigured: [] });
    if (url.pathname.endsWith("/subscriptions")) return Response.json(options.subscriptions ?? { subscriptions: { ids: [] } });
    if (url.pathname.endsWith("/links")) return Response.json(options.links ?? { links: {} });
    if (url.pathname.endsWith("/members")) return Response.json({ members: options.members ?? [] });
    if (url.pathname.endsWith("/config")) return Response.json({ config: {}, block_terms: [], revision: 1 });
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [] });
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (url.pathname.endsWith("/rules")) return Response.json({ rules: [] });
    if (url.pathname.endsWith("/media")) return Response.json({ media: [
      { id: 8, kind: "image", name: "Wolken", mime: "image/png", bytes: 42, duration_ms: null, url: "/media/clouds" }
    ] });
    if (url.pathname.endsWith("/lists")) return Response.json({ lists: [] });
    return Response.json({ accepted: true });
  });
  vi.stubGlobal("fetch", fetcher);
  window.history.replaceState(null, "", options.path ?? "/settings/1234");
  const view = renderDashboard(<SettingsPage channelId="1234" />);
  await waitFor(() => expect(document.querySelector('[data-section="rules"]')).toBeInTheDocument());
  if (!options.deferTopfi) await waitFor(() => {
    expect(view.client.getQueryData(keys.alerts("1234"))).toBeDefined();
    expect(view.client.getQueryData(keys.config("1234"))).toBeDefined();
    expect(view.client.getQueryData(keys.topfi("1234"))).toBeDefined();
  });
  return { ...view, calls, fetcher, get latestTopfi() { return latestTopfi; },
    refreshTopfi(value: Record<string, unknown>) {
      latestTopfi = structuredClone(value);
      view.client.setQueryData(keys.topfi("1234"), latestTopfi);
    },
    remoteMoveTopfi(value: Record<string, unknown>) { latestTopfi = structuredClone(value); },
    finishTopfiLoad() { releaseTopfiLoad?.(); },
    finishTopfiPut() { releaseTopfiPut?.(); }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  clipboardDescriptor = undefined;
  window.history.replaceState(null, "", "/");
});

describe("Stimme, Topfi und Verbindung", () => {
  it("saves the configured Topfi preview image for the scene editor", async () => {
    const { calls } = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));

    const preview = await screen.findByRole("combobox", { name: /Vorschaubild für die Szene/u });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.change(preview, { target: { value: "8" } });
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body)
      .toMatchObject({ preview_media_id: 8 });
    await waitFor(() => expect(save).toBeDisabled());
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith("/media") && call.method === "GET").length)
      .toBeGreaterThan(1));
  });

  it("keeps Topfi controls usable when its settings response has no embed", async () => {
    await setup({ topfi: {} });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    expect(screen.getByLabelText("Widget-X")).toHaveValue(0);
    expect(screen.getByLabelText("Widget-Fuß")).toHaveValue(0);
    expect(screen.getByLabelText("Widget-Größe")).toHaveValue(0);
    expect(screen.getByLabelText("Untertitel")).toBeChecked();
  });

  it("preserves a scene placement when saving another Topfi setting", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const subtitles = await screen.findByLabelText("Untertitel");
    fireEvent.click(subtitles);

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const topfiX = await screen.findByLabelText("Topfi X %");
    fireEvent.change(topfiX, { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body)
      .toEqual({ embed: { subtitles: false } });
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 50 });

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    expect(await screen.findByLabelText("Topfi X %")).toHaveValue(50);
  });

  it("keeps a scene placement when a Topfi draft receives a newer server snapshot", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));

    expect(app.latestTopfi.scene_place).toMatchObject({ x: 50 });
  });

  it("does not restore a locally moved Topfi frame after a newer server move", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    app.remoteMoveTopfi({ ...app.latestTopfi,
      embed: { x: 1152, foot: 760, size: 450, subtitles: true },
      scene_place: { scene: { w: 1920, h: 1080 }, x: 60, y: 28.7, sw: 23.44 } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));

    expect(app.latestTopfi.scene_place).toMatchObject({ x: 60 });
  });

  it("applies a Topfi coordinate edit instead of the earlier local scene placement", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.change(await screen.findByLabelText("Widget-X"), { target: { value: "1110" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));

    const body = app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body;
    expect(body?.embed).toEqual({ x: 1110, subtitles: false });
    expect(body?.scene_place).toBeUndefined();
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 1110 / 1920 * 100 });
  });

  it("sends only edited Topfi fields and leaves a concurrently moved scene in place", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    app.refreshTopfi({ ...app.latestTopfi,
      embed: { x: 960, foot: 818, size: 510, subtitles: true },
      scene_place: { scene: { w: 1920, h: 1080 }, x: 50, y: 28.52, sw: 26.56 } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));
    const body = app.calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body;
    expect(body).toEqual({ embed: { subtitles: false } });
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 50 });
  });

  it("omits scene placement guards when only Topfi subtitles are edited", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body)
      .toEqual({ embed: { subtitles: false } });
  });

  it("omits scene placement guards when only the Topfi preview image is edited", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.change(await screen.findByRole("combobox", { name: /Vorschaubild für die Szene/u }), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body)
      .toEqual({ preview_media_id: 8 });
  });

  it("disables Topfi fields while a save is pending and resets to the server response", async () => {
    const app = await setup({ deferTopfiPut: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const subtitles = await screen.findByLabelText("Untertitel");
    const widgetX = screen.getByLabelText("Widget-X");
    fireEvent.click(subtitles);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT"))
      .toHaveLength(1));

    expect(widgetX).toBeDisabled();
    expect(subtitles).toBeDisabled();
    expect(document.querySelector("[data-topfi-preview-image]")).toBeDisabled();
    app.remoteMoveTopfi({ ...app.latestTopfi,
      embed: { ...(app.latestTopfi.embed as Record<string, unknown>), x: 1110 } });
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1);
    app.finishTopfiPut();
    await waitFor(() => expect(widgetX).toBeEnabled());
    expect(widgetX).toHaveValue(1110);
    expect(subtitles).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1);
  });

  it("keeps fallback coordinates out of a draft started before Topfi settings load", async () => {
    const app = await setup({ deferTopfi: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    app.finishTopfiLoad();
    await waitFor(() => expect(app.client.getQueryData(keys.topfi("1234"))).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    expect(app.calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body)
      .toEqual({ embed: { subtitles: false } });
  });

  it.each([
    ["Widget-X", "x", "225"],
    ["Widget-Fuß", "foot", "425"],
    ["Widget-Größe", "size", "625"]
  ])("saves the edited %s coordinate without a stale scene placement", async (label, field, value) => {
    const { calls } = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.change(await screen.findByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toBe(true));
    const body = calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body;
    expect(body?.scene_place).toBeUndefined();
    expect(body?.embed).toMatchObject({ [field!]: Number(value) });
  });

  it("changes the active tab and saves the chosen standard voice through the settings API", async () => {
    const { calls } = await setup();
    const voiceTab = screen.getByRole("tab", { name: "Stimme" });
    fireEvent.click(voiceTab);
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    const select = await screen.findByLabelText("Standardstimme");
    fireEvent.change(select, { target: { value: "de-DE-Neural2-A" } });
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/voices") && call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.path.endsWith("/voices") && call.method === "PUT")?.body)
      .toEqual({ voice: "de-DE-Neural2-A" });
  });

  it("loads broadcaster status from the global session route", async () => {
    const { calls } = await setup();
    await screen.findByText("Autorisierung");
    await waitFor(() => expect(calls.some((call) => call.path === "/auth/me")).toBe(true));
    expect(calls.some((call) => call.path === "/api/c/1234/auth/me")).toBe(false);
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith("/subscriptions"))).toHaveLength(1));
    expect(calls.filter((call) => call.path === "/api/c/1234/status")).toHaveLength(1);
  });

  it("shows the EventSub result toast once and removes its query parameter", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 9, 15));
    const replaceState = vi.spyOn(window.history, "replaceState");
    const { calls } = await setup({ path: "/settings/1234?eventsub=partial&keep=1",
      subscriptions: { subscriptions: { ids: [] }, sync: { status: "partial", updatedAt: Date.now() } } });
    expect(await screen.findByText(/einige EventSub-Abos/)).toBeInTheDocument();
    expect(calls.filter((call) => call.path === "/api/c/1234/subscriptions")).toHaveLength(1);
    expect(calls.filter((call) => call.path === "/auth/me")).toHaveLength(1);
    expect(document.querySelector("[data-toast]")).toHaveAttribute("data-kind", "error");
    expect(document.querySelector("[data-toast]")).toHaveAttribute("aria-live", "assertive");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/1234?keep=1");
    expect(window.location.search).toBe("?keep=1");
  });

  it.each([
    { name: "stored status does not match", status: "partial", age: "current", oauth: "authorized" },
    { name: "stored status is older than ten minutes", status: "ok", age: "stale",
      oauth: "authorized" },
    { name: "channel is not authorized", status: "ok", age: "current", oauth: "not_authorized" }
  ])("silently drops an EventSub result when $name", async ({ status, age, oauth }) => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 9, 15));
    const updatedAt = age === "stale" ? Date.now() - 10 * 60 * 1000 - 1 : Date.now();
    const replaceState = vi.spyOn(window.history, "replaceState");
    await setup({ path: "/settings/1234?eventsub=ok&keep=1",
      subscriptions: { subscriptions: { ids: [] }, sync: { status, updatedAt } },
      me: { channels: [{ channel_id: "1234", oauth: { status: oauth } }] } });

    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/1234?keep=1");
    expect(window.location.search).toBe("?keep=1");
  });

  it("maps the reconcile failure result to the stored failed sync status", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 9, 15));
    await setup({ path: "/settings/1234?eventsub=reconcile_failed",
      subscriptions: { subscriptions: { ids: [] }, sync: { status: "failed", updatedAt: Date.now() } } });
    expect(await screen.findByText(/Abos konnten nicht abgeglichen werden/)).toBeInTheDocument();
  });

  it("ignores unknown EventSub result values", async () => {
    await setup({ path: "/settings/1234?eventsub=unknown" });
    await screen.findByRole("tab", { name: "Verbindung und Status" });
    expect(window.location.search).toBe("?eventsub=unknown");
    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
  });

  it("renders each manager role as a localized chip", async () => {
    await setup({ members: [
      { userId: "owner-id", login: "fixture_channel", role: "owner" },
      { userId: "manager-id", login: "helper", role: "manager" }
    ] });
    expect(await screen.findByText("@fixture_channel")).toBeInTheDocument();
    expect(screen.getByText("Besitzer")).toBeInTheDocument();
    expect(screen.getByText("@helper")).toBeInTheDocument();
    expect(screen.getAllByText("Manager")).toHaveLength(2);
  });

  it("reports EventSub reconciliation independently and leaves unknown overlay socket status unclaimed", async () => {
    await setup({ status: { configured: { chat: false }, unconfigured: ["chat"] },
      subscriptions: { subscriptions: { ids: [] }, sync: { status: "ok" } } });
    expect(await screen.findByText("Aktuell")).toBeInTheDocument();
    expect(await screen.findByText("Overlay-Status nicht verfügbar")).toHaveAttribute("data-state", "muted");
  });

  it("renders overlay socket count, queue size, and the latest alert type and time", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 12, 0));
    await setup({ status: { configured: {}, unconfigured: [], overlay_socket: { connected: true, count: 2 }, queue_size: 3,
      last_alert: { at: Date.UTC(2026, 10, 30, 9, 15), type: "channel.follow" } } });
    expect(await screen.findByText("Overlay verbunden · 2")).toBeInTheDocument();
    expect(await screen.findByText("3")).toBeInTheDocument();
    expect(screen.getByText(/Neuer Follower · 09:15/)).toBeInTheDocument();
  });

  it("shows Stage and Goal browser-source URLs alongside the overlay URL", async () => {
    const { calls } = await setup({ links: { links: {
      overlay: "https://alertwerk.test/overlay?signed=o", stage: "https://alertwerk.test/stage?signed=s",
      goal: "https://alertwerk.test/goal?signed=g"
    } } });
    const writeText = vi.fn(async () => undefined);
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    expect(await screen.findByLabelText("Stage-Browserquellen-URL")).toHaveValue("https://alertwerk.test/stage?signed=s");
    expect(screen.getByLabelText("Goal-Browserquellen-URL")).toHaveValue("https://alertwerk.test/goal?signed=g");
    expect(screen.getByLabelText("Overlay-Browserquellen-URL")).toHaveValue("https://alertwerk.test/overlay?signed=o");
    expect(document.querySelector("[data-copy-stage-url]")).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith("/links"))).toBe(true);
    fireEvent.click(document.querySelector("[data-copy-connection-overlay-url]")!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://alertwerk.test/overlay?signed=o"));
  });
});
