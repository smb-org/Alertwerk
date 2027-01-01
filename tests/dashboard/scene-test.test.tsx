import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import type { AlertDocument } from "../../src/shared/types";
import { addHere, alertWith, contents, eye, holdQuestion, irl, openScene, pointer, removeAt, row, save, scene, server, startServer, target,
  type, widget } from "./scene-editor-utils";
import { resizeTo } from "./test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (original) => (await import("./live-ask-mock")).mockLiveAsk(await original()));

const SECOND = 42;
const ONLY_HERE = "Spielt nur hier, nicht in OBS.";
const NOWHERE = "In OBS spielt er nicht: Er ist in keiner gespeicherten Szene an.";

let frames: FrameRequestCallback[] = [];
let clock = 0;
let playing = new Set<HTMLMediaElement>();
let started: Array<string | null> = [];
let refuse: string | null = null;
let timers = 0;

beforeEach(() => {
  startServer();
  frames = []; clock = 0; playing = new Set(); started = []; refuse = null; timers = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); timers += 1; return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    const url = this.getAttribute("src");
    if (!url) return Promise.reject(new DOMException("", "AbortError"));
    if (refuse && !(this.tagName === "VIDEO" && this.muted)) return Promise.reject(new DOMException("", refuse));
    playing.add(this);
    started.push(url);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { playing.delete(this); });
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (this: HTMLMediaElement) { return !playing.has(this); });
  const base = server.alerts[0]!;
  server.media = [{ id: 9, kind: "audio", name: "Ton", mime: "audio/wav", bytes: 1, duration_ms: 4_000, url: "/m/9" }];
  server.alerts = [
    { ...base, name: "Raid-Banner", doc: silent(base.doc, { sound_media_id: 9 }) },
    alertWith({ w: 400, h: 400, x: 5, y: 6, sw: 10 }, [], { id: SECOND, record_id: "rec-zwei", name: "Follow-Leiste",
      doc: { ...silent(base.doc), frame: { w: 400, h: 400, x: 5, y: 6, sw: 10 } },
      places: [{ overlay: "main", on: false, place: null }] })
  ];
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function silent(doc: AlertDocument, patch: Partial<AlertDocument> = {}): AlertDocument {
  return { ...doc, tts: { ...doc.tts, enabled: false }, duration: { mode: "fixed", min_ms: 5_000, max_ms: 5_000 }, ...patch };
}

const openButton = () => screen.getByRole("button", { name: "Testen" });
const testWindow = () => screen.queryByRole("dialog", { name: "Alert testen" });
const inside = () => within(testWindow()!);
const list = () => inside().getByRole("listbox");
const option = (name: string) => inside().getByRole("option", { name: new RegExp(name, "u") });
const obs = () => inside().getByRole("checkbox", { name: "Auch in OBS abspielen" });
const sentence = () => testWindow()!.querySelector("[data-scene-test-text]")!.textContent;
const player = () => document.querySelector<HTMLElement>("[data-scene-player]");
const stageLine = () => document.querySelector("[data-scene-playing]")?.textContent;
const told = () => document.querySelector("[data-scene-announce]")!.textContent;
const tests = () => server.sent.filter(({ path }) => path === "/test").map(({ body }) => body);
const settle = () => act(async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); });
const openTest = () => fireEvent.click(openButton());
const press = async (name: string) => { fireEvent.click(inside().getByRole("button", { name })); await settle(); };
const play = () => press("Abspielen");
/** Lässt die Uhr um `ms` weiterlaufen. */
function run(ms: number): void {
  act(() => { for (const callback of frames.splice(0)) callback(clock); });
  clock += ms;
  act(() => { for (const callback of frames.splice(0)) callback(clock); });
}

describe("Fenster „Alert testen“", () => {
  it("nennt, was hier liegt, beginnt mit dem Gewählten, und die Pfeile wählen", async () => {
    await openScene("main");
    fireEvent.click(row(String(SECOND))!);
    openTest();
    expect(openButton()).toHaveAttribute("aria-expanded", "true");
    expect(inside().getAllByRole("option")).toHaveLength(2);
    expect(option("Follow-Leiste")).toHaveAttribute("aria-selected", "true");
    expect(option("Follow-Leiste")).toHaveTextContent("aus");
    expect(option("Raid-Banner")).not.toHaveTextContent("aus");
    expect(list()).toHaveFocus();
    fireEvent.keyDown(list(), { key: "ArrowUp" });
    expect(option("Raid-Banner")).toHaveAttribute("aria-selected", "true");
    expect(list()).toHaveAttribute("aria-activedescendant", option("Raid-Banner").id);
    fireEvent.keyDown(list(), { key: "ArrowUp" });
    expect(option("Raid-Banner")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(player()).not.toBeNull();
    // Die Auswahl der Szene bleibt dabei, wie sie ist.
    expect(row(String(SECOND))).toHaveAttribute("aria-current");
  });

  it("spielt mit einer gehaltenen Eingabetaste nichts ab und öffnet sich nach ✕ nicht wieder", async () => {
    await openScene("main");
    openTest();
    const held = (on: Element) => fireEvent.keyDown(on, { key: "Enter", repeat: true });
    held(list());
    expect(player()).toBeNull();
    expect(held(inside().getByRole("button", { name: "Abspielen" }))).toBe(false);
    expect(held(inside().getByRole("button", { name: "Schließen" }))).toBe(false);
    await press("Schließen");
    expect(held(openButton())).toBe(false);
  });

  describe("über den Einstellungen", () => {
    /** Die Felder liegen bei 150 bis 186, der Weg zum Alert-Editor bei 400 bis 436, das Fenster reicht bis `bottom`. */
    function measure(bottom: () => number): void {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const [top, height] = this.matches("[data-scene-field]") ? [150, 36] : this.matches("[data-scene-open]") ? [400, 36]
          : this.matches("[data-scene-test-window]") ? [0, bottom()] : this.matches("[data-scene-stage]") ? [0, 500] : [0, 0];
        return { x: 0, y: top, left: 0, top, right: 280, bottom: top + height, width: 280, height, toJSON: () => ({}) };
      });
    }
    const field = () => screen.getByLabelText("Raid-Banner X %");
    const toAlert = () => document.querySelector("[data-scene-settings] [data-scene-open]")!;
    const isReachable = (element: Element) => element.closest("[inert]") === null;

    it("nimmt nur das Verdeckte aus der Tab-Reihenfolge, und nur solange es offen ist", async () => {
      await openScene("main");
      measure(() => 300);
      fireEvent.click(row("41")!);
      expect(isReachable(field())).toBe(true);
      openTest();
      expect([isReachable(field()), isReachable(toAlert()), isReachable(row("41")!)]).toEqual([false, true, true]);
      // Auch, was erst jetzt dort steht.
      fireEvent.click(row(String(SECOND))!);
      expect(isReachable(screen.getByLabelText("Follow-Leiste X %"))).toBe(false);
      fireEvent.click(row("41")!);
      await press("Schließen");
      expect(document.querySelector("[data-scene-settings] [inert]")).toBeNull();
    });

    it("nimmt ein offenes Fenster über der Spalte aus: Bildauswahl und Farbwähler", async () => {
      const place = { x: 10, y: 20, sw: 20 };
      server.widgets = [widget([{ overlay: "main", place }], { kind: "text_image", name: "Banner", chat: "not_needed",
        settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } })];
      await openScene("main");
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        // Beide öffnen nach oben und stehen dann auf der Höhe des Fensters „Alert testen“.
        const [top, height] = this.closest(".image-window,[data-color-picker]") ? [50, 30] : this.matches("[data-scene-field]") ? [150, 36]
          : this.closest("[data-scene-content]") ? [400, 36] : this.matches("[data-scene-test-window]") ? [0, 300] : [0, 0];
        return { x: 0, y: top, left: 0, top, right: 280, bottom: top + height, width: 280, height, toJSON: () => ({}) };
      });
      fireEvent.click(row("widget:7")!);
      openTest();
      const covered = () => screen.getByLabelText("Banner X %");
      fireEvent.click(screen.getByRole("button", { name: "Bild wählen" }));
      await settle();
      expect(isReachable(screen.getByRole("option", { name: "Kein Bild" }))).toBe(true);
      expect(isReachable(covered())).toBe(false);
      fireEvent.keyDown(screen.getByRole("option", { name: "Kein Bild" }), { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: /^Schrift und Farben/u }));
      fireEvent.click(screen.getByRole("button", { name: "Farbe wählen" }));
      await settle();
      const picker = document.querySelector("[data-color-picker]")!;
      expect(picker.querySelectorAll("button,[tabindex='0']").length).toBeGreaterThan(0);
      expect(picker.querySelectorAll("[inert]")).toHaveLength(0);
      expect(isReachable(covered())).toBe(false);
    });

    it("lässt die Felder bedienbar, wo sie zu sehen sind: unter einem niedrigen Fenster und in einer Spalte", async () => {
      await openScene("main");
      let bottom = 100;
      measure(() => bottom);
      fireEvent.click(row("41")!);
      openTest();
      expect(isReachable(field())).toBe(true);
      bottom = 300;
      resizeTo(390, 844);
      expect(isReachable(field())).toBe(true);
      resizeTo(1440, 900);
      expect(isReachable(field())).toBe(false);
    });
  });

  it("zeigt Entferntes nicht und ohne Alert einen Satz", async () => {
    await openScene("main");
    openTest();
    fireEvent.click(removeAt(String(SECOND)));
    expect(inside().getAllByRole("option")).toHaveLength(1);
    fireEvent.click(removeAt("41"));
    expect(testWindow()).toHaveTextContent("In dieser Szene liegt kein Alert.");
    expect(inside().queryByRole("button", { name: "Abspielen" })).toBeNull();
  });

  it("schließt mit Escape und ✕, gibt den Fokus zurück und behält den Haken", async () => {
    await openScene("main");
    openTest();
    expect(obs()).not.toBeChecked();
    fireEvent.click(obs());
    fireEvent.keyDown(list(), { key: "Escape" });
    expect(testWindow()).toBeNull();
    expect(openButton()).toHaveFocus();
    openTest();
    expect(obs()).toBeChecked();
    fireEvent.click(inside().getByRole("button", { name: "Schließen" }));
    expect(openButton()).toHaveFocus();
    expect(openButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("vergisst Fenster und Haken mit der Szene", async () => {
    const view = await openScene("main");
    openTest();
    fireEvent.click(obs());
    view.show("irl");
    await settle();
    expect(testWindow()).toBeNull();
    view.show("main");
    await settle();
    openTest();
    expect(obs()).not.toBeChecked();
  });

  it("holt die eingeklappten Einstellungen dazu und geht mit ihnen", async () => {
    await openScene("main");
    const toggle = document.querySelector<HTMLButtonElement>("[data-scene-toggle=settings]")!;
    fireEvent.click(toggle);
    openTest();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(testWindow()).not.toBeNull();
    fireEvent.click(toggle);
    expect(testWindow()).toBeNull();
  });

  it.each([["loading", "Medien und Regeln werden noch geladen."],
    ["error", "Die Medien konnten nicht geladen werden. Lade die Seite neu."]] as const)(
    "sperrt „Abspielen“ ohne Medien (%s) und nennt den Grund", async (status, reason) => {
      server.mediaStatus = status;
      await openScene("main");
      openTest();
      expect(sentence()).toBe(reason);
      expect(inside().getByRole("button", { name: "Abspielen" })).toHaveAttribute("aria-disabled", "true");
      await play();
      expect(player()).toBeNull();
    });
});

describe("Abspielen im Szenenbild", () => {
  it("spielt einmal am Platz aus dem Entwurf, ohne Anfrage und ohne Rückfrage, und zeigt danach wieder alles", async () => {
    await openScene("main");
    await type("41", "Raid-Banner X %", "33");
    openTest();
    expect(sentence()).toBe(ONLY_HERE);
    vi.mocked(confirmLive).mockClear();
    await play();
    expect(player()!.style).toMatchObject({ left: "33%", top: "20%", width: "40%" });
    expect(player()!.querySelector("[data-canvas] .aw-layer")).not.toBeNull();
    expect(started).toEqual(["/m/9"]);
    expect(stageLine()).toBe("Raid-Banner spielt nur hier, nicht in OBS.");
    expect(told()).toBe("Raid-Banner spielt nur hier, nicht in OBS.");
    for (const gone of ["41", "topfi"]) expect(target(gone)).toBeNull();
    expect(document.querySelector("[data-scene-label]")).toBeNull();
    expect(target("widget:7")).not.toBeNull();
    run(2_500);
    expect(inside().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    run(2_600);
    expect(player()).toBeNull();
    expect(playing.size).toBe(0);
    expect(told()).toBe("Raid-Banner ist zu Ende.");
    expect(stageLine()).toBeUndefined();
    for (const back of ["41", "topfi"]) expect(target(back)).not.toBeNull();
    expect(inside().getByRole("button", { name: "Abspielen" })).toBeInTheDocument();
    expect(confirmLive).not.toHaveBeenCalled();
    expect(server.sent).toEqual([]);
  });

  it("spielt Ausgeschaltetes und nur im Entwurf Hinzugefügtes", async () => {
    server.alerts[1]!.places = [];
    await openScene("main");
    addHere(String(SECOND));
    await settle();
    fireEvent.click(eye(String(SECOND)));
    openTest();
    expect(option("Follow-Leiste")).toHaveAttribute("aria-selected", "true");
    expect(option("Follow-Leiste")).toHaveTextContent("aus");
    await play();
    expect(player()!.style.width).toBe("10%");
    expect(stageLine()).toContain("Follow-Leiste");
  });

  it("nimmt das Ereignis aus der Regel", async () => {
    server.rules = [{ event_type: "channel.cheer", always_actions: [{ type: "alert", alert_id: 41 }] }];
    await openScene("main");
    openTest();
    fireEvent.click(obs());
    await play();
    expect(tests()[0]).toMatchObject({ type: "channel.cheer" });
  });

  it("zählt einen Doppelklick einmal", async () => {
    await openScene("main");
    openTest();
    const button = inside().getByRole("button", { name: "Abspielen" });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    await settle();
    expect(player()).not.toBeNull();
    expect(started).toHaveLength(1);
  });

  it("lässt nichts ziehen und keine Pfeiltaste verschieben", async () => {
    await openScene("main");
    openTest();
    await play();
    const widget = target("widget:7")!;
    const before = widget.style.left;
    pointer("pointerdown", widget, 200, 200);
    pointer("pointermove", widget, 300, 200);
    pointer("pointerup", widget, 300, 200);
    fireEvent.keyDown(widget, { key: "ArrowRight" });
    expect(target("widget:7")!.style.left).toBe(before);
    expect(widget.querySelector("[data-scene-resize]")).toBeNull();
    expect(player()).not.toBeNull();
  });

  it("zeigt beim Abspielen keinen Umriss eines Ausgeschalteten", async () => {
    await openScene("main");
    openTest();
    act(() => row(String(SECOND))!.focus());
    expect(target(String(SECOND))).toHaveClass("is-ghost");
    await play();
    expect(target(String(SECOND))).toBeNull();
  });

  const stops: Array<[string, () => void | Promise<unknown>]> = [
    ["„Anhalten“", () => press("Anhalten")],
    ["Escape von überall", () => { fireEvent.keyDown(document.body, { key: "Escape" }); }],
    ["Verschieben über ein Zahlenfeld", () => type("41", "Raid-Banner X %", "12")],
    ["Entfernen", () => { fireEvent.click(removeAt("41")); }],
    ["die Größe der Szene", () => {
      // Das Format steht in den Einstellungen der Szene, also ohne Auswahl.
      fireEvent.change(screen.getByLabelText("Format"), { target: { value: "9:16" } });
    }],
    ["das Schließen des Fensters", () => press("Schließen")]
  ];
  it.each(stops)("hält an: %s", async (_name, act_) => {
    await openScene("main");
    openTest();
    await play();
    expect(playing.size).toBe(1);
    await act_();
    await settle();
    expect(player()).toBeNull();
    expect(playing.size).toBe(0);
    expect(frames).toHaveLength(0);
    expect(told()).toBe("Raid-Banner angehalten.");
  });

  it("hält bei „Gespeicherten Stand zeigen“ an, in beide Richtungen", async () => {
    await openScene("main");
    fireEvent.click(eye(String(SECOND)));
    openTest();
    for (let turn = 0; turn < 2; turn += 1) {
      await play();
      expect(player()).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
      expect(player()).toBeNull();
      expect(playing.size).toBe(0);
    }
  });

  it("läuft bei allem anderen weiter: Auswahl, Auge, Wahl im Fenster, Speichern", async () => {
    await openScene("main");
    openTest();
    await play();
    fireEvent.click(row(String(SECOND))!);
    fireEvent.click(eye("41"));
    fireEvent.click(option("Follow-Leiste"));
    await save();
    expect(contents()).toHaveLength(1);
    expect(player()).not.toBeNull();
    expect(stageLine()).toContain("Raid-Banner");
    expect(started).toHaveLength(1);
  });

  it("hält mit Escape erst nur an, dann schließt das Fenster", async () => {
    await openScene("main");
    openTest();
    await play();
    fireEvent.keyDown(list(), { key: "Escape" });
    expect(player()).toBeNull();
    expect(testWindow()).not.toBeNull();
    fireEvent.keyDown(list(), { key: "Escape" });
    expect(testWindow()).toBeNull();
  });

  it("hält den ersten Test an, wenn der zweite beginnt", async () => {
    await openScene("main");
    openTest();
    await play();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    fireEvent.keyDown(list(), { key: "Enter" });
    await settle();
    expect(playing.size).toBe(0);
    expect(document.querySelectorAll("[data-scene-player]")).toHaveLength(1);
    expect(stageLine()).toContain("Follow-Leiste");
  });

  it("hält an, wenn der Alert nebenan gelöscht wird", async () => {
    const view = await openScene("main");
    openTest();
    await play();
    server.alerts = server.alerts.slice(1);
    await act(async () => { await view.client.invalidateQueries(); });
    await waitFor(() => expect(player()).toBeNull());
    expect(playing.size).toBe(0);
  });

  it.each([["ein Szenenwechsel", (view: Awaited<ReturnType<typeof openScene>>) => view.show("irl")],
    ["das Verlassen", (view: Awaited<ReturnType<typeof openScene>>) => view.unmount()]])("%s räumt alles weg", async (_name, leave) => {
    const view = await openScene("main");
    openTest();
    await play();
    act(() => leave(view));
    await settle();
    expect(player()).toBeNull();
    expect(playing.size).toBe(0);
    expect(frames).toHaveLength(0);
    const before = timers;
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    expect(timers).toBe(before);
  });
});

describe("Auch in OBS", () => {
  const withObs = async () => {
    const view = await openScene("main");
    openTest();
    fireEvent.click(obs());
    return view;
  };

  it("sendet nach der Rückfrage genau einen Test und spielt auch hier", async () => {
    await withObs();
    expect(sentence()).toBe("Spielt hier und in OBS, dort in jeder Szene, in der er an ist. Zurzeit: Gaming.");
    const answer = holdQuestion();
    await play();
    expect(confirmLive).toHaveBeenCalledWith("test");
    expect(player()).toBeNull();
    expect(tests()).toEqual([]);
    await act(async () => { answer(true); });
    await settle();
    expect(tests()).toEqual([{ type: "channel.raid", force_alert_id: 41, force_alert_record_id: server.alerts[0]!.record_id }]);
    expect(confirmLive).toHaveBeenCalledTimes(1);
    expect(stageLine()).toBe("Raid-Banner spielt hier und in OBS.");
    expect(sentence()).toBe("In OBS läuft der Test zu Ende.");
    await press("Anhalten");
    expect(tests()).toHaveLength(1);
  });

  it("spielt nichts, wenn man verneint oder die Szene inzwischen verlässt", async () => {
    const view = await withObs();
    vi.mocked(confirmLive).mockReturnValueOnce(false);
    await play();
    expect(player()).toBeNull();
    const answer = holdQuestion();
    await play();
    view.show("irl");
    await act(async () => { answer(true); });
    await settle();
    expect(player()).toBeNull();
    expect(started).toEqual([]);
    expect(tests()).toEqual([]);
  });

  it("nennt Ungespeichertes und alle Szenen", async () => {
    server.scenes = [scene(), irl()];
    server.alerts[0]!.places = [{ overlay: "main", on: true, place: null }, { overlay: "irl", on: true, place: { x: 0, y: 0, sw: 50 } }];
    await withObs();
    fireEvent.click(eye(String(SECOND)));
    expect(sentence()).toBe("Spielt hier und in OBS, dort in jeder Szene, in der er an ist. Zurzeit: Gaming, IRL, ohne deine ungespeicherten Änderungen.");
  });

  it("spielt gespeichert nirgends Eingeschaltetes nur hier, auch wenn es der Entwurf einschaltet", async () => {
    await withObs();
    fireEvent.click(eye(String(SECOND)));
    fireEvent.click(option("Follow-Leiste"));
    expect(sentence()).toBe(NOWHERE);
    vi.mocked(confirmLive).mockClear();
    await play();
    expect(stageLine()).toBe("Follow-Leiste spielt nur hier, nicht in OBS.");
    expect(tests()).toEqual([]);
    expect(confirmLive).not.toHaveBeenCalled();
  });

  it("zeigt denselben Satz, wenn erst der Server es sagt, und die Bühne verspricht OBS nicht mehr", async () => {
    server.refuse = ({ path }) => path === "/test" ? Response.json({ error: "alert_not_in_scene" }, { status: 409 }) : null;
    await withObs();
    await play();
    await waitFor(() => expect(sentence()).toBe(NOWHERE));
    expect(stageLine()).toBe("Raid-Banner spielt nur hier, nicht in OBS.");
    expect(document.querySelector("[data-toast]")).not.toBeVisible();
  });

  it("meldet einen anderen Fehler wie der Alert-Editor und spielt hier weiter", async () => {
    server.refuse = ({ path }) => path === "/test" ? Response.json({ error: "rate_limited" }, { status: 429 }) : null;
    await withObs();
    await play();
    await waitFor(() => expect(document.querySelector("[data-toast]")).toHaveTextContent("Test konnte nicht gesendet werden"));
    expect(stageLine()).toBe("Raid-Banner spielt nur hier, nicht in OBS.");
  });
});

describe("Ton und Stimme", () => {
  it("lässt bei blockiertem Ton das Bild laufen und bietet „Noch einmal“, nur hier", async () => {
    refuse = "NotAllowedError";
    await openScene("main");
    openTest();
    fireEvent.click(obs());
    await play();
    expect(tests()).toHaveLength(1);
    expect(player()).not.toBeNull();
    const toast = document.querySelector<HTMLElement>("[data-toast]")!;
    expect(toast).toHaveTextContent("Der Browser hat den Ton blockiert. Noch einmal");
    run(1_000);
    expect(inside().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "20");
    refuse = null;
    fireEvent.click(within(toast).getByRole("button", { name: "Noch einmal" }));
    await settle();
    expect(started).toEqual(["/m/9"]);
    expect(inside().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect(stageLine()).toBe("Raid-Banner spielt nur hier, nicht in OBS.");
    expect(tests()).toHaveLength(1);
    expect(toast).not.toBeVisible();
  });

  it("nimmt „Noch einmal“ mit dem Fenster weg", async () => {
    refuse = "NotAllowedError";
    await openScene("main");
    openTest();
    await play();
    expect(screen.getByRole("button", { name: "Noch einmal" })).toBeVisible();
    fireEvent.click(inside().getByRole("button", { name: "Schließen" }));
    expect(screen.queryByRole("button", { name: "Noch einmal" })).toBeNull();
  });

  const speaking = (): void => {
    const doc = server.alerts[0]!.doc;
    server.alerts[0]!.doc = { ...doc, sound_media_id: null, tts: { ...doc.tts, enabled: true } };
  };
  const previews = () => server.sent.filter(({ path }) => path === "/voices/preview");

  it("holt die Stimme erst im Klick und spielt sie einmal", async () => {
    speaking();
    server.refuse = ({ path }) => path === "/voices/preview" ? Response.json({ url: "/tts/a", ms: 1_000, cache_hit: false }) : null;
    await openScene("main");
    openTest();
    await settle();
    expect(previews()).toEqual([]);
    await play();
    await waitFor(() => expect(started).toEqual(["/tts/a"]));
    expect(previews()).toHaveLength(1);
    expect(stageLine()).toBe("Raid-Banner spielt nur hier, nicht in OBS.");
  });

  it("spielt ohne Stimme, wenn der Server sie gerade nicht erzeugt", async () => {
    speaking();
    server.refuse = ({ path }) => path === "/voices/preview" ? Response.json({ error: "rate_limited" }, { status: 429 }) : null;
    await openScene("main");
    openTest();
    await play();
    await waitFor(() => expect(document.querySelector("[data-toast]"))
      .toHaveTextContent("Stimme fehlt in der Vorschau: Zu viele neue Texte in kurzer Zeit. Bitte warte eine Minute."));
    expect(player()).not.toBeNull();
    run(1_000);
    expect(Number(inside().getByRole("progressbar").getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    expect(started).toEqual([]);
  });

  it("sagt, dass die Stimme noch lädt", async () => {
    speaking();
    server.gate = new Promise(() => undefined);
    await openScene("main");
    openTest();
    await play();
    expect(stageLine()).toBe("Raid-Banner: Stimme wird geladen …");
    await press("Anhalten");
    expect(stageLine()).toBeUndefined();
  });
});
