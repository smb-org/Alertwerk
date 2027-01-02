import { openView, openViewWhenReady, viewLink, channelMenuLink, openSceneWhenReady } from "./navigation";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { readFileSync } from "node:fs";
import { LoginScreen } from "../../src/dashboard/shell/LoginScreen";
import { NotFound } from "../../src/dashboard/shell/NotFound";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { registerDraft, useDraft } from "../../src/dashboard/shell/drafts";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { toast } from "../../src/dashboard/shell/toast";
import { openFromScene, answerLeave, leaveQuestion } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const savedDraft = { value: "saved" };
const saveDraft = async (value: typeof savedDraft) => value;

function DraftPanel({ section }: { section: string }) {
  const { draft, setDraft } = useDraft(section, savedDraft, { save: saveDraft });
  return <label>{section}<input aria-label={section} value={draft.value}
    onChange={(event) => setDraft({ value: event.currentTarget.value })} /></label>;
}

function SaveBarHarness() {
  const [activeSection, setActiveSection] = useState("alerts");
  return <>
    <button type="button" onClick={() => setActiveSection("alerts")}>Alerts</button>
    <button type="button" onClick={() => setActiveSection("lists")}>Listen</button>
    <DraftPanel section="alerts" />
    <DraftPanel section="lists" />
    <SaveBar activeSection={activeSection} />
  </>;
}

/** Das Zeichen in diesem Ausschnitt muss denselben Pfad haben wie das Favicon. */
function expectLogo(root: Element | null): void {
  const path = readFileSync("assets/favicon.svg", "utf8").match(/ d="([^"]+)"/u)![1];
  expect(root?.querySelector("svg.logo[aria-hidden=true] path")?.getAttribute("d")).toBe(path);
}

describe("settings shell", () => {
  it("shows the same mark as the favicon on the sign-in and not-found screens", () => {
    for (const screenElement of [<LoginScreen />, <NotFound />]) {
      const { container, unmount } = renderDashboard(screenElement);
      expectLogo(container.querySelector(".global-brand"));
      unmount();
    }
  });

  function stubSettingsApiWithAlert(): void {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] });
      if (path.endsWith("/alerts")) return Response.json({ alerts: [{ id: 41, record_id: "scene-alert", name: "Raid", revision: 1,
        doc: { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
          tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
          duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, layers: [],
          frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 100 } } }] });
      if (path.endsWith("/media")) return Response.json({ media: [] });
      if (path.endsWith("/config")) return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } },
        block_terms: [], revision: 1 });
      if (path.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (path.endsWith("/links")) return Response.json({ links: {} });
      if (path.endsWith("/rules/counts")) return Response.json({ counts: {} });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      if (path.endsWith("/topfi/status")) return Response.json({ ready: false });
      if (path.endsWith("/topfi")) return Response.json({ enabled: false, embed: {}, scene_place: {
        scene: { w: 1920, h: 1080 }, x: 64, y: 28, sw: 27
      } });
      if (path.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [],
        overlay_socket: { connected: false, count: 0 }, queue_size: 0 });
      if (path.endsWith("/lists")) return Response.json({ lists: [] });
      if (path.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      return Response.json({});
    }));
  }

  it("keeps all ten panels mounted and changes the active tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] });
      if (path.endsWith("/rules/counts")) return Response.json({ counts: {} });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      if (path.endsWith("/alerts")) return Response.json({ alerts: [] });
      if (path.endsWith("/media")) return Response.json({ media: [] });
      if (path.endsWith("/config")) return Response.json({ config: {}, block_terms: [] });
      if (path.endsWith("/lists")) return Response.json({ lists: [] });
      if (path.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (path.endsWith("/topfi/status")) return Response.json({ ready: false });
      if (path.endsWith("/topfi")) return Response.json({ enabled: false, embed: {} });
      if (path.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [],
        overlay_socket: { connected: false, count: 0 }, queue_size: 0 });
      if (path.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      if (path.endsWith("/links")) return Response.json({ links: {} });
      if (path.endsWith("/members")) return Response.json({ members: [] });
      return Response.json({});
    }));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByRole("heading", { name: "Pult" })).toBeInTheDocument();
    expectLogo(screen.getByRole("navigation", { name: "Einstellungsbereiche" }).querySelector(".rail-brand"));
    const rail = within(screen.getByRole("navigation", { name: "Einstellungsbereiche" }));
    expect(rail.getAllByRole("link").map((link) => link.textContent)).toEqual(["Live", "Regeln", "Szenen", "Alerts", "Widgets", "Material", "Kanal", "Änderungen"]);
    expect(rail.getByRole("link", { name: "Live" })).toHaveAttribute("aria-current", "page");
    for (const [place, names] of [["Live", ["Pult", "Ereignisse"]], ["Material", ["Medien", "Zähler", "Listen", "Stimme"]],
      ["Kanal", ["Verbindung", "Topfi", "Team"]]] as const) {
      fireEvent.keyDown(rail.getByRole("link", { name: place }), { key: "ArrowRight" });
      const menu = within(within(screen.getByRole("navigation", { name: "Einstellungsbereiche" })).getByRole("group", { name: place }));
      expect(menu.getAllByRole("link").map((link) => link.textContent)).toEqual([...names]);
      fireEvent.keyDown(rail.getByRole("link", { name: place }), { key: "Escape" });
      expect(rail.queryByRole("group", { name: place })).not.toBeInTheDocument();
    }
    // Die Maus hat eben einen Ort verlassen: Sein laufendes Schließen darf das per Tastatur geöffnete Menü nicht wegnehmen.
    vi.useFakeTimers();
    fireEvent.pointerOut(rail.getByRole("link", { name: "Kanal" }).closest("li")!, { pointerType: "mouse", relatedTarget: document.body });
    fireEvent.keyDown(rail.getByRole("link", { name: "Material" }), { key: "ArrowRight" });
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(rail.getByRole("group", { name: "Material" })).toBeInTheDocument();
    // Safari: Drücken im Menü darf den Fokus nicht wegnehmen, sonst verschwindet das Menü vor dem Klick.
    expect(fireEvent.mouseDown(within(rail.getByRole("group", { name: "Material" })).getByRole("link", { name: "Zähler" }))).toBe(false);
    fireEvent.keyDown(rail.getByRole("link", { name: "Material" }), { key: "Escape" });
    vi.useRealTimers();
    for (const section of ["rules", "alerts", "scene", "lists", "counters", "media", "voice", "topfi", "connection", "team", "event-log", "desk"]) {
      expect(document.querySelector(`[data-panel="${section}"]`)).toBeInTheDocument();
    }
    expect(document.querySelector('[data-panel="desk"]')).not.toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="rules"]')).toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="alerts"]')).toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="scene"]')).toHaveAttribute("hidden");
    expect(channelMenuLink()).toHaveAttribute("href", "/channels");

    // Wahl im Menü mit der Tastatur: Der Fokus bleibt in der Leiste.
    fireEvent.keyDown(rail.getByRole("link", { name: "Live" }), { key: "ArrowRight" });
    const entry = within(rail.getByRole("group", { name: "Live" })).getByRole("link", { name: "Pult" });
    act(() => entry.focus());
    fireEvent.click(entry);
    expect(rail.getByRole("link", { name: "Live" })).toHaveFocus();

    openView("Ereignisse");

    expect(viewLink("Ereignisse")).toHaveAttribute("aria-current", "page");
    expect(document.querySelector('[data-panel="event-log"]')).not.toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="rules"]')).toHaveAttribute("hidden");
    expect(screen.getByText("Ereignisse", { selector: "[data-current-section]" })).toBeInTheDocument();

    openView("Alerts");
    expect(document.querySelector('[data-panel="alerts"]')).not.toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="scene"]')).toHaveAttribute("hidden");
    const topfiLink = await screen.findByRole("link", { name: "Einstellungen" });
    fireEvent.click(topfiLink);
    expect(viewLink("Topfi")).toHaveAttribute("aria-current", "page");
    expect(document.querySelector('[data-panel="topfi"]')).not.toHaveAttribute("hidden");
  });

  it("opens a scene alert in the Alerts tab with its full-height editor layout", async () => {
    stubSettingsApiWithAlert();
    renderDashboard(<SettingsPage channelId="1234" />);

    await openSceneWhenReady();
    await screen.findByLabelText("Raid in der Szene");
    openFromScene("41");

    await waitFor(() => expect(viewLink("Alerts")).toHaveAttribute("aria-current", "page"));
    await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));
    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
  }, 20_000);

  it("keeps Szenen active when opening an alert is cancelled for unsaved scene changes", async () => {
    stubSettingsApiWithAlert();
    renderDashboard(<SettingsPage channelId="1234" />);

    await openSceneWhenReady();
    await screen.findByLabelText("Raid in der Szene");
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    openFromScene("41");

    expect(leaveQuestion()).toBe("Die Szene hat ungespeicherte Änderungen");
    await answerLeave("Abbrechen");
    expect(viewLink("Szenen")).toHaveAttribute("aria-current", "page");
    expect(viewLink("Alerts")).not.toHaveAttribute("aria-current");
    expect(document.querySelector("[data-box-preset]")).toHaveValue("9:16");
    expect(document.body).not.toHaveAttribute("data-editor-open", "true");
  });

  it("asks before leaving an unsaved scene through the rule-error link", async () => {
    const savedAlert = { id: 41, record_id: "scene-alert", name: "Raid", revision: 1,
      doc: { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
        tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
        duration: { mode: "fixed", min_ms: 4000, max_ms: 4000 }, layers: [],
        frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 100 } }, places: [{ overlay: "main", on: true, place: null }] };
    const alerts = [savedAlert];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] });
      if (path.endsWith("/alerts") && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { name: string; doc: typeof savedAlert.doc };
        const created = { ...savedAlert, id: 42, record_id: "new-scene-alert", name: body.name, doc: body.doc, places: [] };
        alerts.push(created);
        return Response.json(created, { status: 201 });
      }
      if (path.endsWith("/alerts")) return Response.json({ alerts });
      if (path.endsWith("/overlays/main/content")) return Response.json({ error: "rule_limit", kind: "rule",
        record_id: "new-scene-rule" }, { status: 409 });
      if (path.endsWith("/overlays")) return Response.json({ overlays: [{ key: "main", record_id: null, revision: null, name: "Gaming",
        w: 1920, h: 1080, url: null, alerts: 1, widgets: 0, connected: 0, topfi: true }] });
      if (path.endsWith("/widgets")) return Response.json({ widgets: [] });
      if (path.endsWith("/media")) return Response.json({ media: [] });
      if (path.endsWith("/config")) return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 });
      if (path.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (path.endsWith("/links")) return Response.json({ links: {} });
      if (path.endsWith("/rules/counts")) return Response.json({ counts: {} });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      if (path.endsWith("/topfi/status")) return Response.json({ ready: false });
      if (path.endsWith("/topfi")) return Response.json({ enabled: false, embed: {}, scene_place: { x: 64, y: 28, sw: 27 } });
      if (path.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [],
        overlay_socket: { connected: false, count: 0 }, queue_size: 0 });
      if (path.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      return Response.json({});
    }));
    renderDashboard(<SettingsPage channelId="1234" />);

    await openSceneWhenReady();
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-scene-add]")!);
    fireEvent.click(screen.getByRole("button", { name: /Alert\s+Mit Vorlage und Auslöser/u }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Geburtstag" } });
    fireEvent.change(screen.getByLabelText("Ausgelöst durch"), { target: { value: "channel.raid" } });
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    const goRules = await screen.findByRole("button", { name: "Zu „Regeln“" });
    fireEvent.click(goRules);

    expect(leaveQuestion()).toBe("Gaming hat ungespeicherte Änderungen");
    await answerLeave("Abbrechen");
    expect(viewLink("Szenen")).toHaveAttribute("aria-current", "page");
    expect(viewLink("Regeln")).not.toHaveAttribute("aria-current");
    expect(document.querySelector(".scene-frame-name.is-selected")).toHaveTextContent("Geburtstag");
  });

  it("stops editor preview playback when leaving the Alerts tab", async () => {
    stubSettingsApiWithAlert();
    renderDashboard(<SettingsPage channelId="1234" />);
    await openViewWhenReady("Alerts");
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    const play = await screen.findByRole("button", { name: "Abspielen" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Schleife" }));
    fireEvent.click(play);
    expect(document.querySelector("[data-editor-play]")).toHaveTextContent("Stoppen");

    openView("Szenen");

    await waitFor(() => expect(document.querySelector("[data-editor-play]")).toHaveTextContent("Abspielen"));
    expect(document.body).not.toHaveAttribute("data-editor-open", "true");
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");
  });

  it("shows the login screen when the session API returns 401", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"unauthorized"}', { status: 401 })));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByRole("heading", { name: "Anmelden" })).toBeInTheDocument();
    expect(screen.getByText("Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Mit Twitch anmelden" })).toHaveAttribute("href", "/auth/login");
  });

  it("shows not found when the requested channel is absent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user_id: "42", channels: [] })));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByRole("heading", { name: "Kanal nicht gefunden" })).toBeInTheDocument();
  });

  it("shows a fixed not-authorized banner for a super-admin in an invited channel", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "invited", role: "admin" }
      ] });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      return Response.json({});
    }));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByText(
      "Noch nicht autorisiert: Twitch-Funktionen (Ereignisse, Chat, Abos) starten erst, wenn der Besitzer den Kanal autorisiert."))
      .toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Einstellungsbereiche" })).toBeInTheDocument();
  });

  it("shows the settings page with the banner for a manager in an invited channel", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "invited", role: "manager" }
      ] });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      return Response.json({});
    }));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByText(
      "Noch nicht autorisiert: Twitch-Funktionen (Ereignisse, Chat, Abos) starten erst, wenn der Besitzer den Kanal autorisiert."))
      .toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Kanal nicht gefunden" })).toBeNull();
  });

  it("shows a retryable error when the channel lookup fails", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":"temporary_failure"}', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] }));
    vi.stubGlobal("fetch", fetcher);

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByRole("heading", { name: "Kanäle konnten nicht geladen werden" }, { timeout: 1000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Erneut laden" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Kanal nicht gefunden" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Erneut laden" }));
    expect(await screen.findByRole("heading", { name: "Pult" })).toBeInTheDocument();
  });

  it("discards only the active section and recomputes the save bar when returning to Alerts", () => {
    renderDashboard(<SaveBarHarness />);

    expect(screen.getByRole("button", { name: "Speichern" })).toHaveAttribute("data-save-ready", "true");

    fireEvent.change(screen.getByRole("textbox", { name: "alerts" }), { target: { value: "alert draft" } });
    fireEvent.change(screen.getByRole("textbox", { name: "lists" }), { target: { value: "list draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Listen" }));
    expect(screen.getByRole("button", { name: "Verwerfen" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(screen.getByRole("textbox", { name: "lists" })).toHaveValue("saved");
    expect(screen.getByRole("textbox", { name: "alerts" })).toHaveValue("alert draft");

    fireEvent.click(screen.getByRole("button", { name: "Alerts" }));
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "alerts" })).toHaveValue("alert draft");
  });
});

describe("save bar texts", () => {
  const entry = (dirty: boolean, pending = false) => ({ dirty, pending, valid: true, save: async () => undefined, discard: () => undefined });
  const mount = (activeSection: string, drafts: Record<string, ReturnType<typeof entry>>) => {
    const stops = Object.entries(drafts).map(([section, draft]) => registerDraft(section, draft));
    const view = renderDashboard(<SaveBar activeSection={activeSection} />);
    return { ...view, stop: () => stops.forEach((stop) => stop()) };
  };
  const state = () => document.querySelector("[data-page-save-state]") as HTMLElement;
  const short = () => document.querySelector("[data-page-save-short]") as HTMLElement | null;

  it("pairs every save state with its short text", () => {
    const cases: Array<[string, Record<string, ReturnType<typeof entry>>, string, string]> = [
      ["lists", {}, "Alle Änderungen gespeichert", "Gespeichert"],
      ["lists", { lists: entry(true) }, "Ungespeicherte Änderungen", "Ungespeichert"],
      ["lists", { alerts: entry(true) }, "Ungespeicherte Änderungen in Alerts", "Ungespeichert"],
      ["lists", { counters: entry(true) }, "Ungespeicherte Änderungen in einem anderen Bereich", "Ungespeichert"],
      ["scene", { counters: entry(true) }, "Alle Änderungen gespeichert", "Gespeichert"]
    ];
    for (const [section, drafts, long, brief] of cases) {
      const view = mount(section, drafts);
      expect(state()).toHaveTextContent(new RegExp(`^${long}$`));
      expect(short()).toHaveTextContent(new RegExp(`^${brief}$`));
      view.stop();
      view.unmount();
    }
  });

  it("keeps the short text away from screen readers", () => {
    const view = mount("lists", { lists: entry(true) });
    expect(short()).toHaveAttribute("aria-hidden", "true");
    expect(state()).not.toHaveAttribute("aria-hidden");
    view.stop();
  });

  it("shows a single text while saving", () => {
    const view = mount("alerts", { alerts: entry(true, true) });
    expect(screen.getAllByText("Speichert …")).toHaveLength(1);
    expect(short()).toBeNull();
    view.stop();
  });

  it("marks unsaved changes of every other section", () => {
    const view = mount("counters", { lists: entry(true) });
    expect(document.querySelector("[data-page-save-state]")!.closest("[data-dirty]")).toHaveAttribute("data-dirty", "true");
    view.stop();
  });

  it("publishes the measured height and removes it on unmount", () => {
    let notify: ResizeObserverCallback = () => undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { notify = callback; }
      observe() { return undefined; }
      disconnect() { return undefined; }
      unobserve() { return undefined; }
    });
    const view = renderDashboard(<SaveBar activeSection="lists" />);
    const report = (height: number) => act(() => notify([{ borderBoxSize: [{ blockSize: height, inlineSize: 300 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver));
    const value = () => document.documentElement.style.getPropertyValue("--savebar-height");
    report(107);
    expect(value()).toBe("107px");
    report(56);
    expect(value()).toBe("56px");
    report(0);
    expect(value()).toBe("56px");
    view.unmount();
    expect(value()).toBe("");
  });
});

describe("login and not found screens", () => {
  it("links the login screen to Twitch OAuth", () => {
    renderDashboard(<LoginScreen />);
    expect(screen.getByText("Alertwerk")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Anmelden" })).toBeInTheDocument();
    expect(screen.getByText("Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Mit Twitch anmelden" })).toHaveAttribute("href", "/auth/login");
  });

  it("offers a channel picker link from the not found screen", () => {
    renderDashboard(<NotFound />);
    expect(screen.getByRole("link", { name: "Kanäle" })).toHaveAttribute("href", "/channels");
  });
});

describe("toasts", () => {
  it("shows only the latest toast, hides it after four seconds, and keeps sticky messages", () => {
    vi.useFakeTimers();
    renderDashboard(<Toasts />);

    act(() => toast("First message"));
    act(() => toast("Latest message", "error"));
    expect(screen.getByText("Latest message")).toBeInTheDocument();
    expect(screen.queryByText("First message")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(4_000));
    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");

    act(() => toast.sticky(<span>Conflict <button type="button">Neu laden</button></span>));
    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.getByRole("button", { name: "Neu laden" })).toBeInTheDocument();
    expect(document.querySelector("[data-toast]")).not.toHaveAttribute("hidden");
  });
});

describe("EventSub result toast", () => {
  const settingsApi = (sync: { status: string; updatedAt: number }, oauth = "authorized") => vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
    ] });
    if (path === "/auth/me") return Response.json({ channels: [
      { channel_id: "1234", oauth: { status: oauth } }
    ] });
    if (path === "/api/c/1234/subscriptions") return Response.json({ subscriptions: { ids: [] }, sync });
    throw new Error(`Unexpected request: ${path}`);
  });

  it("shows the EventSub result toast and removes its query parameter", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    window.history.replaceState(null, "", "/settings/1234?eventsub=partial&keep=1");
    vi.stubGlobal("fetch", settingsApi({ status: "partial", updatedAt: Date.now() }));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect((await screen.findByText(/einige EventSub-Abos/)).closest("[data-toast]")).toHaveAttribute("data-kind", "error");
    expect(document.querySelector("[data-toast]")).toHaveAttribute("aria-live", "assertive");
    expect(replaceState).toHaveBeenCalledWith({ view: 0 }, "", "/settings/1234?keep=1");
    expect(window.location.search).toBe("?keep=1");
  });

  it.each([
    { name: "stored status does not match", status: "partial", updatedAt: Date.now(), oauth: "authorized" },
    { name: "stored status is older than ten minutes", status: "ok", updatedAt: Date.now() - 10 * 60 * 1_000 - 1, oauth: "authorized" },
    { name: "channel is not authorized", status: "ok", updatedAt: Date.now(), oauth: "not_authorized" }
  ])("silently drops an EventSub result when $name", async ({ status, updatedAt, oauth }) => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    window.history.replaceState(null, "", "/settings/1234?eventsub=ok&keep=1");
    vi.stubGlobal("fetch", settingsApi({ status, updatedAt }, oauth));

    renderDashboard(<SettingsPage channelId="1234" />);

    await waitFor(() => expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden"));
    expect(replaceState).toHaveBeenCalledWith({ view: 0 }, "", "/settings/1234?keep=1");
    expect(window.location.search).toBe("?keep=1");
  });

  it("maps the reconcile failure result to the stored failed sync status", async () => {
    window.history.replaceState(null, "", "/settings/1234?eventsub=reconcile_failed");
    vi.stubGlobal("fetch", settingsApi({ status: "failed", updatedAt: Date.now() }));

    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByText(/Abos konnten nicht abgeglichen werden/)).toBeInTheDocument();
  });

  it("ignores unknown EventSub result values", async () => {
    window.history.replaceState(null, "", "/settings?eventsub=constructor");
    vi.stubGlobal("fetch", settingsApi({ status: "ok", updatedAt: Date.now() }));

    renderDashboard(<SettingsPage channelId="1234" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Pult" })).toBeInTheDocument());
    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
    expect(window.location.search).toBe("?eventsub=constructor");
  });
});
