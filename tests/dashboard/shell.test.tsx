import { openView, openViewWhenReady, viewLink, channelMenuLink } from "./navigation";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { LoginScreen } from "../../src/dashboard/shell/LoginScreen";
import { NotFound } from "../../src/dashboard/shell/NotFound";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Aside } from "../../src/dashboard/sections/Aside";
import { registerDraft, useDraft } from "../../src/dashboard/shell/drafts";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { toast } from "../../src/dashboard/shell/toast";
import { renderDashboard, resizeTo, stubMatchMedia } from "./test-utils";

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

describe("settings shell", () => {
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

  it("keeps all nine panels mounted and changes the active tab", async () => {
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

    expect(await screen.findByRole("heading", { name: "Regeln" })).toBeInTheDocument();
    const rail = within(screen.getByRole("navigation", { name: "Einstellungsbereiche" }));
    expect(rail.getAllByRole("link").map((link) => link.textContent)).toEqual(["Live", "Regeln", "Alerts", "Material", "Kanal"]);
    expect(rail.getByRole("link", { name: "Regeln" })).toHaveAttribute("aria-current", "page");
    for (const [place, names] of [["Alerts", ["Galerie", "Szene"]], ["Material", ["Medien", "Zähler", "Listen", "Stimme"]],
      ["Kanal", ["Verbindung", "Topfi"]]] as const) {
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
    fireEvent.keyDown(rail.getByRole("link", { name: "Material" }), { key: "Escape" });
    vi.useRealTimers();
    for (const section of ["rules", "alerts", "scene", "lists", "counters", "media", "voice", "topfi", "connection", "event-log"]) {
      expect(document.querySelector(`[data-panel="${section}"]`)).toBeInTheDocument();
    }
    expect(document.querySelector('[data-panel="rules"]')).not.toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="alerts"]')).toHaveAttribute("hidden");
    expect(document.querySelector('[data-panel="scene"]')).toHaveAttribute("hidden");
    expect(channelMenuLink()).toHaveAttribute("href", "/channels");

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

    await openViewWhenReady("Szene");
    fireEvent.click(await screen.findByRole("button", { name: "Öffnen" }));

    await waitFor(() => expect(viewLink("Alerts")).toHaveAttribute("aria-current", "page"));
    await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));
    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
  }, 20_000);

  it("keeps Szene active when opening an alert is cancelled for unsaved scene changes", async () => {
    stubSettingsApiWithAlert();
    renderDashboard(<SettingsPage channelId="1234" />);

    await openViewWhenReady("Szene");
    await screen.findByLabelText("Raid X %");
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal("confirm", confirm);

    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);

    expect(confirm).toHaveBeenCalledWith("In der Szene gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?");
    expect(viewLink("Szene")).toHaveAttribute("aria-current", "page");
    expect(viewLink("Alerts")).not.toHaveAttribute("aria-current");
    expect(document.querySelector("[data-box-preset]")).toHaveValue("9:16");
    expect(document.body).not.toHaveAttribute("data-editor-open", "true");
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

    openView("Szene");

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
    expect(await screen.findByRole("heading", { name: "Regeln" })).toBeInTheDocument();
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

describe("settings column", () => {
  const column = () => document.querySelector<HTMLElement>("[data-settings-aside]")!;
  const details = () => column().querySelector("details")!;
  const summary = () => column().querySelector("summary")!;
  const slot = () => undefined;

  beforeEach(() => stubMatchMedia());

  function stubApi(): void {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      if (path.endsWith("/alerts")) return Response.json({ alerts: [] });
      if (path.endsWith("/media")) return Response.json({ media: [] });
      return Response.json({});
    }));
  }

  // Alle Plätze haben einen Abnehmer, also hat jeder Bereich aus der Tabelle seine Spalte.
  const aside = (section: string) => <Aside channelId="1234" activeSection={section}
    onRuleTestMount={slot} onTopfiMount={slot} onVoiceMount={slot} />;

  afterEach(() => resizeTo(1440));

  it("shows no column for lists, counters and media", async () => {
    stubApi();
    renderDashboard(<SettingsPage channelId="1234" />);
    for (const [section, shown] of [["rules", true], ["lists", false], ["counters", false], ["media", false],
      ["connection", true], ["alerts", false], ["scene", false], ["event-log", false]] as const) {
      await openViewWhenReady({ rules: "Regeln", lists: "Listen", counters: "Zähler",
        media: "Medien", connection: "Verbindung und Status", alerts: "Alerts", scene: "Szene", "event-log": "Ereignisse" }[section]);
      expect(column().hidden, section).toBe(!shown);
    }
  });

  it("shows no column for a section that does not fill its place", async () => {
    stubApi();
    renderDashboard(<Aside channelId="1234" activeSection="topfi" />);
    expect(column().hidden).toBe(true);
  });

  it("shows only the cards of the open section", () => {
    stubApi();
    const view = renderDashboard(aside("rules"));
    const cards = () => [...column().querySelectorAll("h2")].filter((heading) => !heading.closest("[hidden]"))
      .map((heading) => heading.textContent);
    expect(cards()).toEqual(["Vorschau", "Testen"]);
    view.rerender(aside("connection"));
    expect(cards()).toEqual(["OBS einrichten", "Testen", "Status"]);
    for (const section of ["topfi", "voice"]) {
      view.rerender(aside(section));
      expect(cards()).toEqual([]);
      expect(column().querySelector(`[data-aside-slot="${section}"]`)!.closest("[hidden]")).toBeNull();
    }
  });

  it("names the collapsed column per section", () => {
    stubApi();
    resizeTo(1024);
    const view = renderDashboard(aside("rules"));
    for (const [section, label, open] of [
      ["rules", "Vorschau und Test", false],
      ["topfi", "Vorschau, Verbindung und letzte Delegation", false],
      ["voice", "Vorhören", true],
      ["connection", "OBS-Hilfe, Test und Status", false]
    ] as const) {
      view.rerender(aside(section));
      expect(column().hidden).toBe(false);
      expect(summary().textContent).toBe(label);
      expect(details().open, section).toBe(open);
    }
  });

  it("keeps the column open while the window height changes", () => {
    stubApi();
    resizeTo(360, 740);
    renderDashboard(aside("rules"));
    fireEvent.click(summary());
    expect(details().open).toBe(true);
    resizeTo(360, 420);
    expect(details().open).toBe(true);
    resizeTo(800, 420);
    expect(details().open).toBe(true);
  });

  it("keeps the column open between 1279 and 1280 px", () => {
    stubApi();
    resizeTo(1279.5);
    renderDashboard(aside("rules"));
    expect(details().open).toBe(true);
  });

  it("restores the chosen state after crossing 1280 px", () => {
    stubApi();
    resizeTo(1279);
    const view = renderDashboard(aside("rules"));
    fireEvent.click(summary());
    view.rerender(aside("voice"));
    fireEvent.click(summary());
    expect(details().open).toBe(false);

    resizeTo(1280);
    for (const section of ["voice", "rules", "connection"]) {
      view.rerender(aside(section));
      expect(details().open, section).toBe(true);
    }

    resizeTo(1279);
    for (const [section, open] of [["connection", false], ["rules", true], ["voice", false]] as const) {
      view.rerender(aside(section));
      expect(details().open, section).toBe(open);
    }
  });

  it("hands over focus between 1279 and 1280 px", () => {
    stubApi();
    resizeTo(1280);
    const view = renderDashboard(aside("connection"));
    const select = column().querySelector<HTMLElement>("[data-test-type]")!;
    select.focus();
    resizeTo(1279);
    expect(details().open).toBe(false);
    expect(summary()).toHaveFocus();

    resizeTo(1280);
    expect(select).toHaveFocus();

    resizeTo(1279);
    fireEvent.click(summary());
    select.focus();
    resizeTo(1280);
    expect(select).toHaveFocus();
    resizeTo(1279);
    expect(details().open).toBe(true);
    expect(select).toHaveFocus();

    // Ohne bedienbares Element nimmt die Spalte selbst den Fokus.
    view.rerender(aside("topfi"));
    summary().focus();
    resizeTo(1280);
    expect(column().contains(document.activeElement)).toBe(true);
    expect(summary()).not.toHaveFocus();
  });

  it("finds the focus again when the browser drops it before the change event", () => {
    stubApi();
    resizeTo(1279);
    renderDashboard(aside("connection"));
    act(() => summary().focus());
    // Die Aufklappzeile ist ab 1280 px nicht mehr dargestellt, Chromium nimmt ihr den Fokus teils sofort.
    window.innerWidth = 1280;
    act(() => summary().blur());
    resizeTo(1280);
    expect(column().querySelector("[data-test-type]")).toHaveFocus();
  });

  it("does not take the focus back after the user left the summary", () => {
    stubApi();
    resizeTo(1279);
    renderDashboard(aside("connection"));
    act(() => summary().focus());
    act(() => summary().blur());
    resizeTo(1280);
    expect(column().contains(document.activeElement)).toBe(false);
  });

  it("leaves focus outside the column alone", () => {
    stubApi();
    resizeTo(1280);
    renderDashboard(<><button type="button">Außen</button>{aside("connection")}</>);
    screen.getByRole("button", { name: "Außen" }).focus();
    resizeTo(1279);
    resizeTo(1280);
    expect(screen.getByRole("button", { name: "Außen" })).toHaveFocus();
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

    expect(await screen.findByText(/einige EventSub-Abos/)).toHaveAttribute("data-kind", "error");
    expect(document.querySelector("[data-toast]")).toHaveAttribute("aria-live", "assertive");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/1234?keep=1");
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
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/1234?keep=1");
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
    const replaceState = vi.spyOn(window.history, "replaceState");
    replaceState.mockClear();
    vi.stubGlobal("fetch", settingsApi({ status: "ok", updatedAt: Date.now() }));

    renderDashboard(<SettingsPage channelId="1234" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Regeln" })).toBeInTheDocument());
    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
    expect(replaceState).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?eventsub=constructor");
  });
});
