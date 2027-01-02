import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestCheck, toastDeleted } from "../../src/dashboard/changes/restore";
import { keys } from "../../src/dashboard/data/keys";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { clearToast } from "../../src/dashboard/shell/toast";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { OverlayInfo, SceneContent } from "../../src/shared/overlays";
import type { WidgetView } from "../../src/shared/widgets";
import { fakeHistory } from "./fake-history";
import { openView, viewLink } from "./navigation";
import { applyContent, type SceneState } from "./scene-content-server";
import { openFromScene, pickFormat, sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const main: OverlayInfo = { key: "main", record_id: null, revision: null, name: "Gaming", w: 1920, h: 1080,
  url: "https://x.test/o/main", alerts: 2, widgets: 1, topfi: false, connected: 0 };
const irl: OverlayInfo = { ...main, key: "irl", record_id: "rec-irl", revision: 1, name: "IRL", w: 1080, h: 1920,
  url: "https://x.test/o/irl" };
const place = { x: 10, y: 20, sw: 20 };
const widget = (): WidgetView => ({ id: 7, record_id: "record-a", revision: 3, kind: "hot_words", name: "Wortliste",
  settings: { ...defaultHotWordsSettings() }, place, places: [{ overlay: "main", place }], shown_in: ["main"], live: null,
  chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null });
const alert = (id: number, name: string) => {
  const base = sceneAlert({ id, name, record_id: `record-${String(id)}` });
  return { ...base, doc: { ...base.doc, frame: { w: 800, h: 400, x: 10, y: 20, sw: 40 } },
    places: [{ overlay: "main", on: true, place: null }] };
};

/** Eine gelöschte Regel, deren Zurückholen man erst prüfen muss. */
const deletion = { seq: 5, at: Date.now(), expires_at: Date.now() + 86_400_000, actor: { kind: "user", id: "1", login: "beispiel_mod", role: "manager" },
  action: "delete", origin: null, reason: null, elements: [{ kind: "rule", key: "rec-regel", name: "Regel", summary: {} }], element_count: 1,
  restorable: true, state_lost: false };
const limitedPlan = { plan_id: "p1", elements: [{ kind: "rule", key: "rec-regel", name: "Regel", status: "limited", issues: [], source_seqs: [5] }],
  related: [], imported: [], counts: { full: 0, limited: 1, impossible: 0 }, needs_choice: false, applicable: true, needs_chat_slot: false };

let state: SceneState;
let sent: SceneContent[];
/** Womit der Server einen Schreibaufruf beantwortet. */
let outcome: "ok" | "conflict" | "error" | "lost";
let gate: Promise<void> | null;
/** Hält jeden Abruf der Alerts auf. */
let readGate: Promise<void> | null;
let liveSince: number | null;

beforeEach(() => {
  state = { scenes: [main, irl], alerts: [alert(41, "Raid"), alert(42, "Follow")] as SceneState["alerts"], widgets: [widget()],
    topfi: { x: 60, y: 30, sw: 20 }, mainSize: { w: 1920, h: 1080 } };
  sent = [];
  outcome = "ok";
  gate = null;
  readGate = null;
  liveSince = null;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const content = /^\/overlays\/([^/]+)\/content$/u.exec(path);
    if (content && init.method === "PUT") {
      const body = JSON.parse(String(init.body)) as SceneContent;
      sent.push(body);
      await gate;
      if (outcome === "error") return Response.json({ error: "internal" }, { status: 500 });
      if (outcome === "conflict") return Response.json({ error: "revision_conflict" }, { status: 409 });
      const result = applyContent(state, content[1]!, body);
      if (result instanceof Response) return result;
      state = result.state;
      // Geschrieben, aber die Antwort kommt nicht an.
      if (outcome === "lost") return Response.json({ error: "internal" }, { status: 502 });
      return result.answer;
    }
    if (path === "/alerts" && init.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string; doc: EditorAlert["doc"] };
      const id = Math.max(...state.alerts.map(({ id: alertId }) => alertId)) + 1;
      const created = { ...alert(id, body.name), record_id: `record-${String(id)}`, revision: 1, doc: body.doc, places: [] };
      state.alerts = [...state.alerts, created];
      return Response.json(created);
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }] });
      case "/status": return Response.json({ live_since: liveSince });
      case "/overlays": return Response.json({ overlays: state.scenes });
      case "/widgets": return Response.json({ widgets: state.widgets });
      case "/alerts": await readGate; return Response.json({ alerts: state.alerts });
      case "/config": return Response.json({ config: { alert_box: { preset: "16:9", ...state.mainSize } }, block_terms: [], revision: 1 });
      case "/topfi": return Response.json({ enabled: false, embed: { x: 0, foot: 0, size: 0, subtitles: true },
        scene_place: state.topfi });
      case "/links": return Response.json({ links: { overlay: main.url } });
      case "/changes": return Response.json({ entries: [deletion], next_cursor: null, deleted_count: 1 });
      case "/changes/5": return Response.json({ ...deletion, elements: [], remaining_elements: 0, next_cursor: null });
      case "/changes/restore/plan": return Response.json(limitedPlan);
      case "/rules": return Response.json({ rules: [] });
      case "/media": return Response.json({ media: [] });
      default: return Response.json({});
    }
  }));
  vi.stubGlobal("confirm", vi.fn(() => true));
});
afterEach(() => { requestCheck(null); clearToast(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`)!;
const pause = (ms = 30) => act(() => new Promise((done) => { setTimeout(done, ms); }));
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[data-leave-ask][open]");
const inDialog = (name: string) => within(dialog()!).getByRole("button", { name });
const answer = (name: "Abbrechen" | "Verwerfen" | "Speichern") => act(async () => {
  fireEvent.click(inDialog(name));
  await new Promise((done) => { setTimeout(done, 40); });
});
const isDirty = () => getDraftSnapshot().get("scene")?.dirty;
const hash = () => window.location.hash;

/** Von „Regeln“ über die Liste in die erste Szene, dort ein Alert um einen Schritt verschoben. */
async function dirtyScene() {
  const browser = fakeHistory("#regeln");
  const opened = renderDashboard(<SettingsPage channelId="1234" />);
  await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
  await browser.type("#szenen");
  await browser.type("#szenen/main");
  await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
  fireEvent.click(row("41"));
  fireEvent.keyDown(target("41")!, { key: "ArrowRight" });
  expect(isDirty()).toBe(true);
  return { browser, ...opened };
}

type Browser = ReturnType<typeof fakeHistory>;
const ways = [
  { way: "Klick in der Leiste", to: "#regeln", leave: async () => { act(() => openView("Regeln")); } },
  { way: "Zurück", to: "#szenen", leave: async (browser: Browser) => { await browser.go(-1); } }
] as const;

describe("Dialog beim Verlassen", () => {
  it("nennt Szene und Ziel, beginnt auf „Abbrechen“ und fragt nicht den Browser", async () => {
    await dirtyScene();
    act(() => openView("Regeln"));
    expect(dialog()).not.toBeNull();
    expect(within(dialog()!).getByRole("heading")).toHaveTextContent("Gaming hat ungespeicherte Änderungen");
    expect(dialog()).toHaveTextContent("Speichere oder verwirf sie, bevor du Regeln öffnest.");
    expect(dialog()).toHaveAccessibleName("Gaming hat ungespeicherte Änderungen");
    expect(inDialog("Abbrechen")).toHaveFocus();
    expect([...dialog()!.querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Abbrechen", "Verwerfen", "Speichern"]);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(hash()).toBe("#szenen/main");
  });

  it.each([
    { what: "„Abbrechen“", cancel: () => answer("Abbrechen") },
    { what: "Escape", cancel: async () => { act(() => { fireEvent(dialog()!, new Event("cancel", { cancelable: true })); }); } }
  ])("bleibt bei $what, mit Entwurf", async ({ cancel }) => {
    await dirtyScene();
    act(() => openView("Regeln"));
    await cancel();
    expect(dialog()).toBeNull();
    expect(hash()).toBe("#szenen/main");
    expect(isDirty()).toBe(true);
    expect(sent).toEqual([]);
  });

  it("nimmt „Zurück“ bei offenem Dialog als „Abbrechen“", async () => {
    const { browser } = await dirtyScene();
    act(() => openView("Regeln"));
    await browser.go(-1);
    expect(dialog()).toBeNull();
    expect(hash()).toBe("#szenen/main");
    expect(isDirty()).toBe(true);
    // Danach fragt der nächste Versuch wieder.
    act(() => openView("Regeln"));
    expect(dialog()).not.toBeNull();
  });

  it("fragt beim Weg zu Alerts aus einer Verwerfen-Meldung erneut nach, wenn die Szene danach geändert wurde", async () => {
    await dirtyScene();
    fireEvent.click(document.querySelector("[data-scene-add]")!);
    fireEvent.click(document.querySelector('[data-add-kind="alert"]')!);
    fireEvent.change(document.querySelector<HTMLInputElement>("[data-scene-new-alert] input")!,
      { target: { value: "Meldungsalert" } });
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(document.querySelector("[data-page-discard]")!);
    const goToAlerts = await screen.findByRole("button", { name: "Zu „Alerts“" });

    fireEvent.click(row("41")!.querySelector<HTMLButtonElement>("[aria-pressed]")!);
    expect(isDirty()).toBe(true);
    fireEvent.click(goToAlerts);

    expect(dialog()).not.toBeNull();
    expect(dialog()).toHaveTextContent("bevor du Alerts öffnest.");
    expect(hash()).toBe("#szenen/main");
  });

  it("schließt mit „Zurück“ nur das Fenster „Hinzufügen“, ohne zu fragen", async () => {
    const { browser } = await dirtyScene();
    fireEvent.click(document.querySelector("[data-scene-add]")!);
    await screen.findByRole("dialog");
    await browser.go(-1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(hash()).toBe("#szenen/main");
    expect(isDirty()).toBe(true);
  });

  describe.each(ways)("über $way", ({ leave, to }) => {
    it("wechselt mit „Verwerfen“ ohne zweite Frage und ohne Anfrage", async () => {
      const { browser } = await dirtyScene();
      await leave(browser);
      expect(hash()).toBe("#szenen/main");
      await answer("Verwerfen");
      await waitFor(() => expect(hash()).toBe(to));
      expect(dialog()).toBeNull();
      expect(isDirty()).toBe(false);
      expect(sent).toEqual([]);
    });

    it("speichert mit „Speichern“ und wechselt danach", async () => {
      const { browser } = await dirtyScene();
      await leave(browser);
      let release!: () => void;
      gate = new Promise((resolve) => { release = resolve; });
      await answer("Speichern");
      // Solange der Ausgang offen ist, wechselt nichts.
      expect(hash()).toBe("#szenen/main");
      expect(sent).toHaveLength(1);
      await act(async () => { release(); });
      await waitFor(() => expect(hash()).toBe(to));
      expect(dialog()).toBeNull();
      expect(sent).toHaveLength(1);
      expect(isDirty()).toBe(false);
    });

    it.each(["error", "conflict"] as const)("bleibt, wenn das Speichern scheitert (%s)", async (failure) => {
      const { browser } = await dirtyScene();
      await leave(browser);
      outcome = failure;
      await answer("Speichern");
      await pause(100);
      expect(sent).toHaveLength(1);
      expect(hash()).toBe("#szenen/main");
      expect(dialog()).toBeNull();
    });

    it("bleibt mit unverändertem Entwurf, wenn die Live-Rückfrage verneint wird", async () => {
      liveSince = Date.now() - 60_000;
      const { browser } = await dirtyScene();
      await leave(browser);
      await answer("Speichern");
      const live = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-live-ask][open]");
        expect(found).toHaveTextContent("Stream läuft gerade");
        return found!;
      });
      expect(dialog()).toBeNull();
      await act(async () => {
        fireEvent.click(live.querySelector("[data-live-cancel]")!);
        await new Promise((done) => { setTimeout(done, 40); });
      });
      expect(hash()).toBe("#szenen/main");
      expect(dialog()).toBeNull();
      expect(isDirty()).toBe(true);
      expect(sent).toEqual([]);
      expect(target("41")).toHaveStyle({ left: "10.5%" });
    });
  });

  it.each(["Verwerfen", "Speichern"] as const)("führt nach „Zurück“ und „%s“ mit dem nächsten „Zurück“ nicht wieder in die Szene", async (name) => {
    const { browser } = await dirtyScene();
    await browser.go(-1);
    await answer(name);
    await waitFor(() => expect(hash()).toBe("#szenen"));
    expect(browser.hashes()).toEqual(["#regeln", "#szenen", "#szenen/main"]);
    await browser.go(-1);
    expect(hash()).toBe("#regeln");
    expect(dialog()).toBeNull();
  });

  it("stellt bei zwei Wechseln kurz nacheinander eine Frage, und das letzte Ziel gilt", async () => {
    await dirtyScene();
    act(() => openView("Regeln"));
    let release!: () => void;
    gate = new Promise((resolve) => { release = resolve; });
    await answer("Speichern");
    act(() => openView("Widgets"));
    expect(dialog()).toBeNull();
    expect(hash()).toBe("#szenen/main");
    await act(async () => { release(); });
    await waitFor(() => expect(hash()).toBe("#widgets"));
    expect(sent).toHaveLength(1);
  });

  describe("nach dem Speichern, solange der neue Stand noch lädt", () => {
    async function loading() {
      const opened = await dirtyScene();
      act(() => openView("Regeln"));
      let release!: () => void;
      readGate = new Promise((resolve) => { release = resolve; });
      await answer("Speichern");
      expect(sent).toHaveLength(1);
      expect(isDirty()).toBe(false);
      expect(hash()).toBe("#szenen/main");
      return { ...opened, release: async () => { await act(async () => { release(); }); await pause(100); } };
    }

    it.each([["Widgets", "#widgets"], ["Szenen", "#szenen"]])("gilt ein neuer Wechsel zu „%s“ und wird nicht überholt", async (name, to) => {
      const { release } = await loading();
      act(() => openView(name));
      expect(hash()).toBe(to);
      await release();
      expect(hash()).toBe(to);
      expect(dialog()).toBeNull();
    });

    it("beendet „Zurück“ den ausstehenden Wechsel", async () => {
      const { browser, release } = await loading();
      await browser.go(-1);
      const there = hash();
      await release();
      expect(hash()).toBe(there);
    });
  });

  it("wechselt auch, wenn die Antwort verloren ging, aber alles gespeichert ist", async () => {
    await dirtyScene();
    act(() => openView("Regeln"));
    outcome = "lost";
    await answer("Speichern");
    await waitFor(() => expect(hash()).toBe("#regeln"));
    expect(sent).toHaveLength(1);
    expect(isDirty()).toBe(false);
  });

  it.each(["Verwerfen", "Speichern"] as const)("öffnet nach „Rückgängig“ und „%s“ die Prüfung", async (name) => {
    await dirtyScene();
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-regel" }));
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    await answer(name);
    await waitFor(() => expect(hash()).toBe("#changes"));
    expect(await screen.findByRole("complementary", { name: "Zurückholen prüfen" })).toBeInTheDocument();
  });

  it("öffnet nach „Rückgängig“ und „Abbrechen“ auch später keine Prüfung", async () => {
    await dirtyScene();
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-regel" }));
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    await answer("Abbrechen");
    fireEvent.click(document.querySelector("[data-page-discard]")!);
    act(() => openView("Regeln"));
    fireEvent.click(document.querySelector(".header-changes")!);
    expect(hash()).toBe("#changes");
    await pause();
    expect(screen.queryByRole("complementary", { name: "Zurückholen prüfen" })).toBeNull();
  });

  it("vergisst beim Wechsel in einen anderen Bereich, was ruht", async () => {
    state.alerts = state.alerts.map((item) => item.id === 42 ? { ...item, places: [] } : item);
    const browser = fakeHistory("#szenen/main");
    renderDashboard(<SettingsPage channelId="1234" />);
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    const add = async () => {
      fireEvent.click(document.querySelector("[data-scene-add]")!);
      fireEvent.click(document.querySelector('[data-add-target="42"]')!);
      await waitFor(() => expect(target("42")).not.toBeNull());
    };
    await add();
    fireEvent.keyDown(target("42")!, { key: "ArrowRight" });
    expect(target("42")).toHaveStyle({ left: "10.5%" });
    fireEvent.click(within(row("42")).getByRole("button", { name: "Entfernen: Follow" }));
    expect(isDirty()).toBe(false);
    act(() => openView("Regeln"));
    expect(dialog()).toBeNull();
    await browser.go(-1);
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    await add();
    expect(target("42")).toHaveStyle({ left: "10%" });
  });

  it("nimmt „Zurück“ während des Speicherns als „Abbrechen“", async () => {
    const { browser } = await dirtyScene();
    act(() => openView("Regeln"));
    let release!: () => void;
    gate = new Promise((resolve) => { release = resolve; });
    await answer("Speichern");
    await browser.go(-1);
    await act(async () => { release(); });
    await pause(100);
    expect(hash()).toBe("#szenen/main");
    expect(dialog()).toBeNull();
  });

  it("schließt sich und wechselt, wenn ein Abruf den Entwurf leert", async () => {
    const { client } = await dirtyScene();
    act(() => openView("Regeln"));
    // Nebenan liegt der Alert jetzt genau dort, wohin er hier verschoben ist.
    const frame = state.alerts[0]!.doc.frame!;
    state.alerts = state.alerts.map((item) => item.id === 41
      ? { ...item, revision: item.revision + 1, doc: { ...item.doc, frame: { ...frame, x: 10.5 } } } : item);
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(hash()).toBe("#regeln"));
    expect(dialog()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("sperrt „Speichern“ mit Grund, solange über nebenan Geändertes zu entscheiden ist", async () => {
    await dirtyScene();
    const frame = state.alerts[0]!.doc.frame!;
    state.alerts = state.alerts.map((item) => item.id === 41
      ? { ...item, revision: item.revision + 1, doc: { ...item.doc, frame: { ...frame, x: 40 } } } : item);
    // Erst das abgelehnte Speichern macht daraus eine offene Entscheidung.
    fireEvent.click(document.querySelector("[data-page-save]")!);
    await screen.findByRole("button", { name: "Meine Werte behalten" });
    sent = [];
    act(() => openView("Regeln"));
    const save = inDialog("Speichern");
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription("Entscheide erst, was bei den nebenan geänderten Werten gilt.");
    await answer("Speichern");
    expect(sent).toEqual([]);
    expect(dialog()).not.toBeNull();
    expect(hash()).toBe("#szenen/main");
  });

  describe("„Im Alert-Editor bearbeiten“", () => {
    it("zeigt den Szenennamen und kehrt aus dem Alert-Editor in die ganze Szene zurück", async () => {
      await dirtyScene();
      openFromScene("41");
      await answer("Speichern");
      await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));

      const back = screen.getByRole("button", { name: "Zurück zu Gaming" });
      fireEvent.click(back);
      await waitFor(() => expect(hash()).toBe("#szenen/main"));
      expect(document.body).not.toHaveAttribute("data-editor-open", "true");
      expect(row("41")).toHaveAttribute("aria-current", "true");
    });

    it("zeigt nach einem anderen Bereich beim nächsten Alert wieder „Galerie“", async () => {
      await dirtyScene();
      openFromScene("41");
      await answer("Verwerfen");
      await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));

      act(() => openView("Regeln"));
      await waitFor(() => expect(document.body).not.toHaveAttribute("data-editor-open", "true"));
      act(() => openView("Alerts"));
      fireEvent.click(screen.getByRole("button", { name: "Follow öffnen" }));
      await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));
      expect(screen.getByRole("button", { name: "Galerie" })).toBeInTheDocument();
    });

    it("verliert den Szenenweg nach einem Wechsel in einen anderen Bereich", async () => {
      await dirtyScene();
      openFromScene("41");
      await answer("Verwerfen");
      await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));

      fireEvent.change(document.querySelector<HTMLInputElement>("[data-alert-name]")!, { target: { value: "Raid geändert" } });
      fireEvent.click(viewLink("Szenen"));
      await waitFor(() => expect(document.body).not.toHaveAttribute("data-editor-open", "true"));
      act(() => openView("Alerts"));
      await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));
      expect(screen.getByRole("button", { name: "Galerie" })).toBeInTheDocument();
    });

    it.each(["Verwerfen", "Speichern"] as const)("öffnet nach „%s“ genau den angeklickten Alert", async (name) => {
      await dirtyScene();
      openFromScene("42");
      expect(dialog()).toHaveTextContent("bevor du Follow öffnest.");
      expect(document.body).not.toHaveAttribute("data-editor-open", "true");
      await answer(name);
      await waitFor(() => expect(document.body).toHaveAttribute("data-editor-open", "true"));
      expect(viewLink("Alerts")).toHaveAttribute("aria-current", "page");
      expect(document.querySelector<HTMLInputElement>("[data-alert-name]")).toHaveValue("Follow");
      expect(getDraftSnapshot().get("alerts")?.dirty).toBe(false);
    });

    it("öffnet auch den verschobenen Alert mit dem gespeicherten Stand", async () => {
      await dirtyScene();
      openFromScene("41");
      await answer("Speichern");
      await waitFor(() => expect(document.querySelector<HTMLInputElement>("[data-alert-name]")).toHaveValue("Raid"));
      expect(document.body).toHaveAttribute("data-editor-open", "true");
      expect(getDraftSnapshot().get("alerts")?.dirty).toBe(false);
    });

    it("öffnet nach „Abbrechen“ nichts", async () => {
      await dirtyScene();
      openFromScene("42");
      await answer("Abbrechen");
      expect(document.body).not.toHaveAttribute("data-editor-open", "true");
      expect(hash()).toBe("#szenen/main");
    });
  });

  it("wählt nach „Speichern“ das angeklickte Widget unter „Widgets“", async () => {
    state.widgets = [widget(), { ...widget(), id: 8, record_id: "record-b", name: "Banner" }];
    await dirtyScene();
    openFromScene("widget:8", "record-b");
    expect(dialog()).toHaveTextContent("bevor du Banner öffnest.");
    await answer("Speichern");
    await waitFor(() => expect(hash()).toBe("#widgets"));
    await waitFor(() => expect(document.querySelector('[data-panel="widgets"] .wg-widget h2')).toHaveTextContent("Banner"));
  });

  it("nennt eine andere Szene und die Liste beim Namen", async () => {
    const { browser } = await dirtyScene();
    await browser.type("#szenen/irl");
    expect(dialog()).toHaveTextContent("bevor du IRL öffnest.");
    await answer("Abbrechen");
    act(() => openView("Szenen"));
    expect(dialog()).toHaveTextContent("bevor du die Liste der Szenen öffnest.");
  });

  it("verwirft auch eine ungespeicherte Größe und fragt danach nicht noch einmal", async () => {
    await dirtyScene();
    pickFormat("9:16");
    act(() => openView("Regeln"));
    await answer("Verwerfen");
    await waitFor(() => expect(hash()).toBe("#regeln"));
    act(() => openView("Widgets"));
    expect(dialog()).toBeNull();
    expect(hash()).toBe("#widgets");
  });
});
