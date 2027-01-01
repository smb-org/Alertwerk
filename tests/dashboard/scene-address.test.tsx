import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { OverlayInfo } from "../../src/shared/overlays";
import type { WidgetPlace, WidgetView } from "../../src/shared/widgets";
import { fakeHistory } from "./fake-history";
import { openView, openViewWhenReady, viewLink } from "./navigation";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const goneText = "Diese Szene gibt es nicht mehr.";
const question = "„Gaming“ hat ungespeicherte Änderungen. Verwerfen und wechseln?";
const main: OverlayInfo = { key: "main", record_id: null, revision: null, name: "Gaming", w: 1920, h: 1080,
  url: "https://x.test/o/main", alerts: 1, widgets: 1, topfi: true, connected: 0 };
const irl: OverlayInfo = { ...main, key: "irl", record_id: "rec-irl", revision: 1, name: "IRL", w: 1080, h: 1920,
  url: "https://x.test/o/irl", topfi: false };
const inScene = (overlay: string, place: WidgetPlace = { x: 10, y: 20, sw: 20 }) => ({ overlay, place });
const widget = (places: WidgetView["places"]): WidgetView => ({ id: 7, record_id: "record-a", revision: 3, kind: "hot_words",
  name: "Wortliste", settings: { ...defaultHotWordsSettings() }, place: { x: 10, y: 20, sw: 20 }, places,
  shown_in: places.some(({ overlay }) => overlay === "main") ? ["main"] : [], live: null,
  chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null });

/** Der Kanal, wie ihn der Server kennt. */
let scenes: OverlayInfo[];
let widgets: WidgetView[];
let isListFailing: boolean;
let listGate: Promise<void> | null;
let listReads: number;
let puts: string[];
/** Hält die Antwort auf einen Schreibzugriff auf. */
let writeGate: Promise<void> | null;

beforeEach(() => {
  scenes = [main, irl];
  widgets = [widget([inScene("main"), inScene("irl")])];
  isListFailing = false;
  listGate = null;
  listReads = 0;
  puts = [];
  writeGate = null;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    if ((init.method ?? "GET") !== "GET") {
      puts.push(path);
      await writeGate;
      return Response.json({ error: "internal" }, { status: 500 });
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }] });
      case "/overlays":
        listReads += 1;
        await listGate;
        return isListFailing ? Response.json({ error: "internal" }, { status: 503 }) : Response.json({ overlays: scenes });
      case "/widgets": return Response.json({ widgets });
      case "/alerts": return Response.json({ alerts: [{ ...sceneAlert(),
        places: [{ overlay: "main", on: true, place: null }, { overlay: "irl", on: true, place: null }] }] });
      case "/config": return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 });
      case "/topfi": return Response.json({ enabled: false, embed: { x: 0, foot: 0, size: 0, subtitles: true },
        scene_place: { x: 60, y: 30, sw: 20 } });
      case "/links": return Response.json({ links: { overlay: main.url } });
      case "/rules": return Response.json({ rules: [] });
      case "/media": return Response.json({ media: [] });
      default: return Response.json({});
    }
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const stage = () => document.querySelector<HTMLElement>("[data-scene-stage]");
const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`)!;
const sizeField = () => document.querySelector<HTMLElement>("[data-box-preset]");
const shows = (size: "1920 / 1080" | "1080 / 1920") => waitFor(() => {
  expect(stage()?.style.aspectRatio).toBe(size);
  expect(target("41")).toHaveAttribute("aria-disabled", "false");
});
const pause = (ms: number) => act(() => new Promise((done) => { setTimeout(done, ms); }));

function open(address: string) {
  const browser = fakeHistory(address);
  return { browser, ...renderDashboard(<SettingsPage channelId="1234" />) };
}

const chosen = () => document.querySelector('.scene-list-row[aria-current="true"]');

describe("Adresse einer Szene", () => {
  it("öffnet diese Szene in ihrer Größe, mit Zurück und Vorwärts", async () => {
    const { browser } = open("#szenen/irl");
    await shows("1080 / 1920");
    expect(screen.getByRole("heading", { name: "IRL", level: 1 })).toBeInTheDocument();
    expect(viewLink("Szenen")).toHaveAttribute("aria-current", "page");
    await browser.type("#szenen/main");
    await shows("1920 / 1080");
    await browser.go(-1);
    await shows("1080 / 1920");
    await browser.go(1);
    await shows("1920 / 1080");
  });

  it("zeigt Größe und Adresse bei jeder Szene, jede mit ihren Werten", async () => {
    const { browser } = open("#szenen/main");
    await shows("1920 / 1080");
    expect(sizeField()).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "URL kopieren" })).toBeInTheDocument();
    expect(sizeField()).toHaveValue("16:9");
    await browser.type("#szenen/irl");
    await shows("1080 / 1920");
    expect(sizeField()).toHaveValue("9:16");
    expect(screen.getByRole("button", { name: "URL kopieren" })).toBeInTheDocument();
  });

  it("beginnt jede Szene ohne Auswahl und ohne „Nur Gewähltes“ der vorigen", async () => {
    const { browser } = open("#szenen/main");
    await shows("1920 / 1080");
    fireEvent.click(row("widget:7"));
    fireEvent.click(screen.getByRole("button", { name: "Nur Gewähltes" }));
    expect(target("41")).toBeNull();
    await browser.type("#szenen/irl");
    await shows("1080 / 1920");
    expect(chosen()).toBeNull();
    expect(target("41")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nur Gewähltes" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("Eine Szene, die es nicht gibt", () => {
  it("heißt erst nach geladener Liste so und führt zurück", async () => {
    let finish!: () => void;
    listGate = new Promise((resolve) => { finish = resolve; });
    open("#szenen/weg");
    await screen.findByText("Szene wird geladen …");
    await pause(30);
    expect(screen.queryByText(goneText)).not.toBeInTheDocument();
    expect(stage()).toBeNull();
    await act(async () => { finish(); });
    await screen.findByText(goneText);
    expect(screen.getByRole("heading", { name: "Szenen" })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "Szenen" })).toHaveAccessibleDescription(goneText);
    expect(listReads).toBe(1);
    fireEvent.click(screen.getByRole("link", { name: "Zu den Szenen" }));
    expect(window.location.hash).toBe("#szenen");
    await screen.findByRole("list", { name: "Alle Szenen" });
    expect(stage()).toBeNull();
  });

  it("lädt nach, bevor sie eine Szene für verschwunden hält, die die Liste noch nicht kennt", async () => {
    scenes = [main];
    const { browser } = open("#szenen/main");
    await shows("1920 / 1080");
    await waitFor(() => expect(listReads).toBe(1));
    scenes = [main, irl];
    const seen: Array<string | null> = [];
    const watch = new MutationObserver(() => { seen.push(document.querySelector('[data-panel="scene"]')!.textContent); });
    watch.observe(document.body, { childList: true, subtree: true });
    await browser.type("#szenen/irl");
    await shows("1080 / 1920");
    watch.disconnect();
    expect(seen.join()).not.toContain(goneText);
    expect(listReads).toBe(2);
  });

  it("nennt bei einem Fehler den Grund statt des Endes und bietet beide Wege an", async () => {
    isListFailing = true;
    open("#szenen/irl");
    await screen.findByText("Die Szene konnte nicht geladen werden.");
    expect(screen.queryByText(goneText)).not.toBeInTheDocument();
    expect(screen.getByText("Bitte erneut laden.")).toBeInTheDocument();
    isListFailing = false;
    fireEvent.click(screen.getByRole("button", { name: "Neu laden" }));
    await shows("1080 / 1920");
  });

  it("lässt die erste Szene auch bei einem Fehler der Liste bearbeiten", async () => {
    isListFailing = true;
    open("#szenen/irl");
    fireEvent.click(await screen.findByRole("link", { name: "Erste Szene bearbeiten" }));
    expect(window.location.hash).toBe("#szenen/main");
    await shows("1920 / 1080");
    fireEvent.click(row("41"));
    fireEvent.keyDown(target("41")!, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(puts).toEqual(["/overlays/main/content"]));
  });

  it.each(["41", "widget:7"])("nimmt eine ungespeicherte Verschiebung von %s mit, wenn sie verschwindet", async (id) => {
    const { client } = open("#szenen/irl");
    await shows("1080 / 1920");
    await waitFor(() => expect(row(id)).toBeInTheDocument());
    fireEvent.click(row(id));
    fireEvent.keyDown(target(id)!, { key: "ArrowRight", shiftKey: true });
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
    scenes = [main];
    await act(async () => { await client.invalidateQueries({ queryKey: keys.overlays("1234") }); });
    await screen.findByText(goneText);
    expect(screen.getByRole("heading", { name: "Szenen" })).toHaveFocus();
    expect(puts).toEqual([]);
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
  });
});

describe("Ungespeicherte Größe der ersten Szene", () => {
  it("fragt beim Wechsel zu einer Szene oder zur Liste, und „Bleiben“ behält Szene und Adresse", async () => {
    const { browser } = open("#szenen");
    await screen.findByRole("list", { name: "Alle Szenen" });
    await browser.type("#szenen/irl");
    await browser.type("#szenen/main");
    await shows("1920 / 1080");
    fireEvent.change(sizeField()!, { target: { value: "9:16" } });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const stays = () => {
      expect(confirm).toHaveBeenLastCalledWith(question);
      expect(window.location.hash).toBe("#szenen/main");
      expect(sizeField()).toHaveValue("9:16");
    };
    await browser.go(-1);
    stays();
    await browser.go(-2);
    stays();
    await browser.type("#szenen/irl");
    stays();
    openView("Szenen");
    stays();
    expect(confirm).toHaveBeenCalledTimes(4);

    confirm.mockReturnValue(true);
    await browser.type("#szenen/irl");
    await shows("1080 / 1920");
    // Die bestätigte Rückfrage verwirft den Entwurf; der nächste Wechsel fragt nicht noch einmal.
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
    await browser.type("#szenen/main");
    await shows("1920 / 1080");
    expect(sizeField()).toHaveValue("16:9");
    expect(confirm).toHaveBeenCalledTimes(5);
  });
});

describe("Frage beim Verlassen", () => {
  it.each([["beim Öffnen eines Alerts", () => fireEvent.click(document.querySelector('[data-scene-open="41"]')!)],
    ["beim Wechsel an einen anderen Ort", () => openView("Regeln")]])("nennt die Szene %s", async (_name, leave) => {
    open("#szenen/main");
    await shows("1920 / 1080");
    fireEvent.click(row("41"));
    fireEvent.keyDown(target("41")!, { key: "ArrowRight" });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    leave();
    expect(confirm.mock.calls).toEqual([[question]]);
    expect(window.location.hash).toBe("#szenen/main");
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
  });
});

describe("Sprünge in die Szenen", () => {
  const place = async (name = "In der Szene platzieren") => { fireEvent.click(await screen.findByRole("button", { name })); };

  it.each([
    { where: "in der zweiten", places: [inScene("irl")], name: "IRL", hash: "#szenen/irl", size: "1080 / 1920" as const },
    { where: "in beiden", places: [inScene("main"), inScene("irl")], name: "IRL", hash: "#szenen/irl", size: "1080 / 1920" as const }
  ])("führt ein Widget $where in die gewählte Szene", async ({ places, name, hash, size }) => {
    widgets = [widget(places)];
    open("#widgets");
    await place(`In ${name} platzieren`);
    expect(window.location.hash).toBe(hash);
    await shows(size);
    await waitFor(() => expect(target("widget:7")).toHaveFocus());
  });

  it("führt ein Widget ohne Platz in die erste Szene auf seine Zeile", async () => {
    widgets = [widget([])];
    open("#live");
    fireEvent.click(await screen.findByRole("button", { name: "In einer Szene platzieren" }));
    expect(window.location.hash).toBe("#szenen/main");
    await shows("1920 / 1080");
    // Dort steht es unter „Nicht in dieser Szene“; auf der Zeile, nicht auf „Hinzufügen“.
    await waitFor(() => expect(document.querySelector('[data-away-id="widget:7"]')).toHaveFocus());
    expect(puts).toEqual([]);
  });

  it.each([
    { what: "auf seinen Rahmen", places: [inScene("irl")], from: "Widgets", name: "In IRL platzieren", at: '[data-scene-stage] [data-scene-id="widget:7"]' },
    { what: "auf seine Zeile", places: [], from: "Pult", name: "In einer Szene platzieren", at: '[data-away-id="widget:7"]' }
  ])("führt auch dann $what, wenn zuletzt die Liste der Szenen zu sehen war", async ({ places, from, name, at }) => {
    widgets = [widget(places)];
    open("#szenen");
    await screen.findByRole("link", { name: "IRL bearbeiten" });
    openView(from);
    const button = await screen.findByRole("button", { name });
    // Im Browser verliert der Knopf den Fokus, sobald seine Seite verschwindet.
    button.blur();
    fireEvent.click(button);
    await waitFor(() => expect(document.querySelector(at)).toHaveFocus());
    await pause(50);
    expect(document.querySelector(at)).toHaveFocus();
  });

  describe("„Hinzufügen zu“", () => {
    const add = async (name: string) => { fireEvent.click(await screen.findByRole("button", { name: `Zu ${name} hinzufügen` })); };
    const added = async () => {
      await shows("1080 / 1920");
      await waitFor(() => expect(target("widget:7")).toHaveFocus());
      expect(row("widget:7")).toHaveAttribute("aria-current", "true");
    };
    const isDirty = () => getDraftSnapshot().get("scene")?.dirty;

    it("legt das Widget im Entwurf in die Szene, wählt es und speichert nichts", async () => {
      widgets = [widget([inScene("main")])];
      open("#widgets");
      await add("IRL");
      expect(window.location.hash).toBe("#szenen/irl");
      await added();
      expect(isDirty()).toBe(true);
      expect(puts).toEqual([]);
    });

    it("tut das einmal je Klick: nicht nach „Verwerfen“ und nicht beim Zurückkommen", async () => {
      widgets = [widget([inScene("main")])];
      const { browser } = open("#widgets");
      await add("IRL");
      await added();
      act(() => getDraftSnapshot().get("scene")!.discard());
      await pause(30);
      expect(isDirty()).toBe(false);
      expect(target("widget:7")).toBeNull();
      await browser.type("#szenen/main");
      await browser.go(-1);
      await shows("1080 / 1920");
      await pause(30);
      expect(target("widget:7")).toBeNull();
      // Ein neuer Klick wirkt wieder.
      openView("Widgets");
      await add("IRL");
      await added();
      expect(isDirty()).toBe(true);
    });

    it("wartet, solange der Editor gesperrt ist", async () => {
      widgets = [widget([])];
      vi.stubGlobal("confirm", vi.fn(() => true));
      open("#widgets");
      await add("IRL");
      await added();
      let finish!: () => void;
      writeGate = new Promise((resolve) => { finish = resolve; });
      await act(async () => { fireEvent.click(document.querySelector("[data-page-save]")!); });
      await waitFor(() => expect(puts).toHaveLength(1));
      // Solange gespeichert wird, ist der Editor gesperrt; das Hinzufügen folgt danach.
      openView("Widgets");
      await add("Gaming");
      await pause(30);
      expect(target("widget:7")).toBeNull();
      await act(async () => { finish(); });
      await shows("1920 / 1080");
      await waitFor(() => expect(target("widget:7")).toHaveFocus());
      expect(isDirty()).toBe(true);
    });

    it.each([
      { what: "die Nummer ein anderes Widget meint", now: [{ ...widget([inScene("main"), inScene("irl")]), record_id: "record-b", name: "Banner" }] },
      { what: "es das Widget nicht mehr gibt", now: [] }
    ])("legt nichts hinein und wählt nichts, wenn $what", async ({ now }) => {
      widgets = [widget([])];
      vi.stubGlobal("confirm", vi.fn(() => true));
      const { client } = open("#widgets");
      await add("IRL");
      await added();
      let finish!: () => void;
      writeGate = new Promise((resolve) => { finish = resolve; });
      await act(async () => { fireEvent.click(document.querySelector("[data-page-save]")!); });
      await waitFor(() => expect(puts).toHaveLength(1));
      // Der Auftrag wartet am gesperrten Editor; bis dahin wird die Nummer neu vergeben.
      openView("Widgets");
      await add("Gaming");
      widgets = now;
      await act(() => client.invalidateQueries({ queryKey: keys.widgets("1234") }));
      await act(async () => { finish(); });
      await shows("1920 / 1080");
      expect(await screen.findByText("Das Widget gibt es nicht mehr.")).toBeInTheDocument();
      await pause(30);
      expect(chosen()).toBeNull();
      if (now.length > 0) expect(target("widget:7")).not.toHaveFocus();
    });

    it("wählt nur, wenn das Widget inzwischen doch dort liegt", async () => {
      widgets = [widget([inScene("main")])];
      open("#widgets");
      const button = await screen.findByRole("button", { name: "Zu IRL hinzufügen" });
      widgets = [widget([inScene("main"), inScene("irl")])];
      fireEvent.click(button);
      await added();
      await waitFor(() => expect(isDirty()).toBe(false));
    });
  });

  describe("aus der Szene zu den Einstellungen eines Widgets", () => {
    const second: WidgetView = { ...widget([]), id: 8, record_id: "record-b", name: "Banner", places: [] };
    const nameField = () => document.querySelector<HTMLInputElement>('[data-panel="widgets"] [data-widget-name]');
    const heading = () => document.querySelector('[data-panel="widgets"] .wg-widget h2');
    const pencil = (name: string) => screen.findByRole("button", { name: `${name} bearbeiten` });
    const frame = () => target("widget:7")!;
    async function openScene7() {
      widgets = [widget([inScene("main")]), second];
      const opened = open("#szenen/main");
      await shows("1920 / 1080");
      await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
      return opened;
    }

    it.each([["in dieser Szene", "Wortliste"], ["nicht in dieser Szene", "Banner"]])(
      "öffnet mit dem Stift eines Widgets %s seine Seite, und „Zurück“ führt in die Szene", async (_, name) => {
        const { browser } = await openScene7();
        const button = await pencil(name);
        expect(button).toHaveAttribute("title", `${name} bearbeiten`);
        fireEvent.click(button);
        expect(window.location.hash).toBe("#widgets");
        await waitFor(() => expect(heading()).toHaveTextContent(name));
        expect(nameField()).toHaveValue(name);
        await browser.go(-1);
        expect(window.location.hash).toBe("#szenen/main");
        await shows("1920 / 1080");
      });

    it("geht auch von rechts zu „Widgets“, mit ungespeichertem Entwurf nur nach der Rückfrage", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      await openScene7();
      fireEvent.click(row("widget:7"));
      fireEvent.keyDown(row("widget:7"), { key: "ArrowRight" });
      const way = () => screen.getByRole("button", { name: "Unter „Widgets“ einstellen" });
      fireEvent.click(way());
      expect(confirm.mock.calls).toEqual([[question]]);
      expect(window.location.hash).toBe("#szenen/main");
      confirm.mockReturnValue(true);
      fireEvent.click(way());
      expect(window.location.hash).toBe("#widgets");
      await waitFor(() => expect(nameField()).toHaveValue("Wortliste"));
    });

    it("öffnet bei Alt+Doppelklick nichts: Schnelles Alt+Klicken wechselt nur durch", async () => {
      await openScene7();
      fireEvent.doubleClick(frame(), { altKey: true });
      expect(window.location.hash).toBe("#szenen/main");
      fireEvent.doubleClick(target("41")!, { altKey: true });
      expect(window.location.hash).toBe("#szenen/main");
    });

    it("öffnet es mit Doppelklick auf der Bühne, nicht mit Umschalt", async () => {
      await openScene7();
      fireEvent.doubleClick(frame(), { shiftKey: true });
      expect(window.location.hash).toBe("#szenen/main");
      fireEvent.doubleClick(frame());
      expect(window.location.hash).toBe("#widgets");
      await waitFor(() => expect(nameField()).toHaveValue("Wortliste"));
    });

    it("bleibt stehen, wenn man die Rückfrage zum Entwurf der Szene abbricht", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      await openScene7();
      fireEvent.click(row("widget:7"));
      fireEvent.keyDown(row("widget:7"), { key: "ArrowRight" });
      fireEvent.click(await pencil("Wortliste"));
      expect(confirm.mock.calls).toEqual([[question]]);
      expect(window.location.hash).toBe("#szenen/main");
      expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
    });

    it("wechselt ein Formular mit ungespeicherter Eingabe nur nach Rückfrage", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      const { browser } = await openScene7();
      fireEvent.click(await pencil("Banner"));
      await waitFor(() => expect(nameField()).toHaveValue("Banner"));
      fireEvent.change(nameField()!, { target: { value: "Getippt" } });
      await browser.type("#szenen/main");
      fireEvent.click(await pencil("Wortliste"));
      await waitFor(() => expect(confirm.mock.calls).toEqual([["„Banner“ hat ungespeicherte Änderungen. Trotzdem das Widget wechseln?"]]));
      expect(window.location.hash).toBe("#widgets");
      expect(nameField()).toHaveValue("Getippt");
      // Dasselbe Widget: keine Frage, die Eingabe steht noch.
      await browser.type("#szenen/main");
      fireEvent.click(await pencil("Banner"));
      await pause(30);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(nameField()).toHaveValue("Getippt");
    });
  });

  it("führt Topfi in seine Szene, auch wenn die Liste erst noch lädt", async () => {
    scenes = [{ ...main, topfi: false }, { ...irl, topfi: true }];
    let finish!: () => void;
    listGate = new Promise((resolve) => { finish = resolve; });
    open("#kanal/topfi");
    await place();
    expect(window.location.hash).toBe("#kanal/topfi");
    await act(async () => { finish(); });
    await waitFor(() => expect(window.location.hash).toBe("#szenen/irl"));
    await shows("1080 / 1920");
    await waitFor(() => expect(target("topfi")).toHaveFocus());
  });

  it("folgt dem nicht mehr, wenn man inzwischen woanders ist", async () => {
    let finish!: () => void;
    listGate = new Promise((resolve) => { finish = resolve; });
    open("#kanal/topfi");
    await place();
    openView("Listen");
    await act(async () => { finish(); });
    await pause(20);
    expect(window.location.hash).toBe("#material/listen");
  });

  it("führt Topfi ohne Liste in die erste Szene", async () => {
    isListFailing = true;
    open("#kanal/topfi");
    await screen.findByRole("button", { name: "In der Szene platzieren" });
    await waitFor(() => expect(listReads).toBe(1));
    await pause(20);
    await place();
    await waitFor(() => expect(window.location.hash).toBe("#szenen/main"));
  });

  it("wählt das Ziel nicht noch einmal, wenn man später zurückkommt", async () => {
    const { browser } = open("#widgets");
    await place("In Gaming platzieren");
    await waitFor(() => expect(target("widget:7")).toHaveFocus());
    await browser.type("#szenen/irl");
    await shows("1080 / 1920");
    await browser.go(-1);
    await shows("1920 / 1080");
    expect(chosen()).toBeNull();
    expect(target("widget:7")).not.toHaveFocus();
  });

  it("führt aus der Galerie zu Topfi in dessen Szene und mit der Szenengröße in die erste", async () => {
    scenes = [{ ...main, topfi: false }, { ...irl, topfi: true }];
    open("#alerts");
    await waitFor(() => expect(listReads).toBe(1));
    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene platzieren" }));
    await waitFor(() => expect(window.location.hash).toBe("#szenen/irl"));
    openView("Alerts");
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.click(await screen.findByText("Größe ändern"));
    expect(window.location.hash).toBe("#szenen/main");
  });

  it("öffnet aus der Schnellsuche Liste und erste Szene", async () => {
    open("#live");
    await openViewWhenReady("Pult");
    const pick = async (query: string, name: RegExp) => {
      fireEvent.click(screen.getAllByRole("button", { name: "Schnellsuche öffnen" })[0]!);
      fireEvent.change(screen.getByRole("combobox", { name: /suchen/u }), { target: { value: query } });
      fireEvent.click(await screen.findByRole("option", { name }));
    };
    await pick("Szenengröße", /^Szenengröße/u);
    expect(window.location.hash).toBe("#szenen/main");
    openView("Pult");
    await pick("Szenen Seiten", /^Szenen$/u);
    expect(window.location.hash).toBe("#szenen");
  });
});
