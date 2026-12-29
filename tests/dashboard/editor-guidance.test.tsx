import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, CompositionLayer, ImageLayer, TextLayer, VideoLayer, VoiceOrder } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

const RESUB = "channel.subscription.message";
const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const base = { x: 10, y: 10, w: 40, h: 20, z: 0, opacity: 1, enter: none, exit: none, states: ["normal"] as ("normal" | "neutral")[] };
const text = (patch: Partial<TextLayer> = {}): TextLayer => ({ ...base, id: "t", name: "Titel", type: "text", text: "{name} ist da", role: "main",
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle",
  max_lines: 2, bg: null, ...patch });
const video = (patch: Partial<VideoLayer> = {}): VideoLayer =>
  ({ ...base, id: "v", name: "Video", type: "video", media_id: 3, audio: false, loop: false, fit: "cover", ...patch });
const image = (patch: Partial<ImageLayer> = {}): ImageLayer => ({ ...base, id: "i", name: "Bild", type: "image", media_id: 7, fit: "cover", ...patch });
const file = (id: number, duration_ms: number | null, patch: Partial<EditorMedia> = {}): EditorMedia =>
  ({ id, kind: "video", name: `v${String(id)}`, mime: "video/webm", bytes: 1, duration_ms, url: `/m/${String(id)}`, ...patch });
const media: EditorMedia[] = [file(3, 7_000), file(4, 3_000), file(5, null), file(6, 60_000),
  file(7, null, { kind: "image", mime: "image/png" }), file(8, 9_000, { trim_start_ms: 1_000, trim_end_ms: 5_000 }),
  file(10, null, { trim_start_ms: 0, trim_end_ms: 4_000 })];

function makeDoc(layers: CompositionLayer[], order?: VoiceOrder, patch: Partial<AlertDocument> = {}, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true, ...tts, ...(order ? { order } : {}) },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true }, layers: structuredClone(layers), ...patch };
}

function setup(doc: AlertDocument, { id = 1, usedBy }: { id?: number | null; usedBy?: { name: string }[] } = {}): EditorStore {
  const store = createEditorStore();
  store.actions.setDocument(doc, "Alert", { id, recordId: "r", revision: 1 });
  store.actions.setPreview({ type: RESUB });
  store.actions.setEditorOpen(true);
  renderDashboard(<AlertEditor usedBy={usedBy} store={store} media={media} voices={[]} onClose={() => undefined} onOpenScene={() => undefined}
    onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined} onReloadConfig={() => undefined} alertReloading={false}
    configReloading={false} testSending={false} onSendTest={() => undefined} savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false}
    backgroundPending={false} onBackgroundChange={() => undefined} />);
  return store;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches(".timeline-track-column") ? new DOMRect(100, 0, 1_000, 100) : new DOMRect(0, 0, 0, 0);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const query = <T extends HTMLElement = HTMLElement>(selector: string): T | null => document.querySelector<T>(selector);
const field = (name: string): HTMLElement => query(`[data-property="${name}"]`)!;
const panel = (name: "layer" | "alert"): HTMLElement => query(`[data-editor-panel="${name}"]`)!;
const click = (element: Element): void => { act(() => { fireEvent.click(element); }); };
const after: VoiceOrder = { announcement: "after", message: "after" };

describe("Ein Ort für den Text", () => {
  it("zeigt den Haupttext unter „Alert“ nur und führt mit „Bearbeiten“ in sein Feld", () => {
    const store = setup(makeDoc([video(), text()]));
    act(() => { store.actions.setSelectedLayer("v"); store.actions.setPanelTab("alert"); });
    const group = within(panel("alert")).getByRole("region", { name: "Text" });
    expect(group.querySelector("textarea")).toBeNull();
    expect(group.querySelector(".placeholder-chips")).toBeNull();
    expect(query("[data-alert-text]")!.textContent).toBe("{name} ist da");
    expect(query("[data-alert-text-preview]")!.textContent).toContain("Beispiel: Mara ist da");
    click(within(group).getByRole("button", { name: "Haupttext bearbeiten" }));
    expect(store.getSnapshot()).toMatchObject({ selectedLayerId: "t", panelTab: "layer", dirty: false });
    expect(document.activeElement).toBe(field("text"));
    act(() => { fireEvent.change(field("text"), { target: { value: "Neu" } }); });
    expect(query("[data-alert-text]")!.textContent).toBe("Neu");
  });

  it("nennt den Text mit KI an beiden Orten Ersatztext", () => {
    const store = setup(makeDoc([text(), text({ id: "u", name: "Zweiter", role: null })], undefined, { ai: { enabled: true, prompt: "" } }));
    act(() => store.actions.setSelectedLayer("t"));
    const label = "Ersatztext (falls die KI nicht antwortet)";
    expect(panel("alert").textContent).toContain(label);
    expect(screen.getByRole("textbox", { name: label })).toBe(field("text"));
    act(() => store.actions.setSelectedLayer("u"));
    expect(screen.getByRole("textbox", { name: "Text" })).toBe(field("text"));
  });

  it("sagt am gesprochenen Text, dass er nur vorgelesen wird", () => {
    setup(makeDoc([text()]));
    expect(field("tts.text")).toHaveAccessibleDescription(
      "Wird nur vorgelesen, nicht eingeblendet. KI-Text und Regel-Text haben Vorrang.");
  });
});

describe("Hinweis am Schalter „Haupttext“", () => {
  const hint = (): string | null => query("[data-main-text-hint]")?.textContent ?? null;
  it.each([
    ["vorgelesen", {}, false, "Diesen Text liest die Stimme vor. KI und Regeln können ihn ersetzen."],
    ["Vorlesen aus", { enabled: false }, false, "Vorlesen ist aus. KI und Regeln können diesen Text ersetzen."],
    ["gesprochener Text", { text: "Hallo" }, false,
      "Die Stimme liest stattdessen den „Gesprochenen Text“ unter „Alert“. KI und Regeln können beide ersetzen."],
    ["leerer gesprochener Text", { text: "  " }, false, "Diesen Text liest die Stimme vor. KI und Regeln können ihn ersetzen."],
    ["KI", {}, true, "Diesen Text liest die Stimme vor, wenn die KI nicht antwortet. Regeln können ihn ersetzen."],
    ["KI, Vorlesen aus", { enabled: false }, true, "Vorlesen ist aus. Regeln können diesen Text ersetzen."],
    ["KI, gesprochener Text", { text: "Hallo" }, true,
      "Antwortet die KI nicht, liest die Stimme den „Gesprochenen Text“ unter „Alert“. Regeln können beide ersetzen."]
  ] as const)("%s", (_name, tts, ai, expected) => {
    const store = setup(makeDoc([text()], undefined, { ai: { enabled: ai, prompt: "" } }, tts));
    act(() => store.actions.setSelectedLayer("t"));
    expect(hint()).toBe(expected);
    expect(field("role-main")).toHaveAccessibleDescription(expected);
  });

  it("fehlt ohne gesetzten Schalter", () => {
    const store = setup(makeDoc([text({ role: null })]));
    act(() => store.actions.setSelectedLayer("t"));
    expect(hint()).toBeNull();
    expect(field("role-main").hasAttribute("aria-describedby")).toBe(false);
    click(field("role-main"));
    expect(hint()).not.toBeNull();
  });

  it("führt bei ausgeschaltetem Vorlesen zur Sprachausgabe", () => {
    const store = setup(makeDoc([text()], undefined, {}, { enabled: false }));
    act(() => store.actions.setSelectedLayer("t"));
    click(within(panel("layer")).getByRole("button", { name: "Sprachausgabe öffnen" }));
    expect(store.getSnapshot()).toMatchObject({ panelTab: "alert", selectedLayerId: "t", dirty: false });
    expect(document.activeElement).toBe(field("tts.enabled"));
    act(() => store.actions.mutate((doc) => { doc.tts.enabled = true; }));
    act(() => store.actions.setPanelTab("layer"));
    expect(within(panel("layer")).queryByRole("button", { name: "Sprachausgabe öffnen" })).toBeNull();
  });
});

describe("Videoende in der Zeitleiste", () => {
  const readout = (): number => Number(/sichtbar ([\d,]+) s/u.exec(query("[data-timeline-readout]")!.textContent!)![1]!.replace(",", "."));
  const at = (element: HTMLElement | null): number | null => element && Number.parseFloat(element.style.left) / 100 * readout();
  const lineS = (): number | null => at(query("[data-timeline-video-end]"));
  const rest = (id = "v"): [number, number] | null => {
    const element = query(`[data-timeline-track="${id}"] [data-timeline-still]`);
    return element && [at(element)!, at(element)! + Number.parseFloat(element.style.width) / 100 * readout()];
  };
  const near = (actual: number | null, expected: number): void => { expect(actual).not.toBeNull(); expect(actual!).toBeCloseTo(expected, 3); };

  it("steht im Startfall am Ende des Videos, danach zeigt der Balken das Standbild", () => {
    setup(makeDoc([video(), text()], after));
    expect(readout()).toBe(14);
    near(lineS(), 7);
    near(rest()![0], 7);
    near(rest()![1], 14);
    const still = query('[data-timeline-track="v"] [data-timeline-still]')!;
    const label = "Video: Das letzte Bild bleibt von 7,0 s bis 14,0 s stehen.";
    expect(screen.getByRole("img", { name: label })).toBe(still);
    expect(still.title).toBe(label);
    expect(rest("t")).toBeNull();
    // Beschriftet in der Zeile des Videos, „Sprachende“ in der Sprachspur: So überdecken sie sich nie.
    const words = [...document.querySelectorAll<HTMLElement>("[data-timeline-video-end-label]")];
    expect(words.map((item) => [item.textContent, item.closest<HTMLElement>("[data-timeline-track]")!.dataset.timelineTrack])).toEqual([["Videoende", "v"]]);
  });

  it("rückt mit der Ansage davor nach hinten", () => {
    setup(makeDoc([video(), text()], { announcement: "before", message: "after" }));
    near(lineS(), 9);
    near(rest()![0], 9);
  });

  it("fehlt, wenn das Video mit dem Alert endet", () => {
    setup(makeDoc([video(), text()], { announcement: "before", message: "with" }));
    expect(lineS()).toBeNull();
    expect(rest()).toBeNull();
  });

  it.each([
    ["ohne Ablauf", undefined, {}, 7],
    ["ohne Sprachausgabe", undefined, { enabled: false }, 7],
    ["ausgeschaltet mit Ablauf", after, { enabled: false }, 7]
  ] as const)("kommt %s aus der Länge des Videos", (_name, order, tts, expected) => {
    setup(makeDoc([video(), text()], order, { duration: { mode: "fixed", min_ms: 12_000, max_ms: 12_000 } }, tts));
    near(lineS(), expected);
    near(rest()![1], readout());
  });

  it("zählt bei „Nach der Sprachausgabe“ ab dem Start des Videos und nimmt den Ausschnitt", () => {
    setup(makeDoc([video({ media_id: 8, start: "after_voice" }), text()], undefined, { duration: { mode: "fixed", min_ms: 12_000, max_ms: 12_000 } }));
    near(lineS(), 9);
    cleanup();
    setup(makeDoc([video({ media_id: 8 }), text()], after));
    near(lineS(), 4);
  });

  it("endet an der Höchstdauer, wenn der Ablauf das Video dort anhält", () => {
    setup(makeDoc([video({ media_id: 6 }), text()], after, { duration: { mode: "media", min_ms: 1_000, max_ms: 10_000 } }));
    near(lineS(), 10);
  });

  it.each([
    ["Schleife", video({ loop: true })], ["unbekannte Länge", video({ media_id: 5 })],
    ["nur eine Obergrenze", video({ media_id: 10 })], ["fehlendes Medium", video({ media_id: 99 })],
    ["Bild", image()], ["im Zustand nicht sichtbar", video({ states: ["neutral"] })]
  ])("zeigt nichts: %s", (_name, layer) => {
    for (const order of [after, undefined]) {
      setup(makeDoc([layer, text()], order, { duration: { mode: "media", min_ms: 9_000, max_ms: 30_000 } }));
      expect(lineS()).toBeNull();
      expect(query("[data-timeline-still]")).toBeNull();
      cleanup();
    }
  });

  it("folgt in der Medienliste dem gezeigten Eintrag", () => {
    const store = setup(makeDoc([video({ media_list: { ids: [3, 7] } }), text()], after));
    near(lineS(), 7);
    act(() => store.actions.setPreview({ media: { layerId: "v", mediaId: 7 } }));
    expect(lineS()).toBeNull();
    expect(query("[data-timeline-still]")).toBeNull();
  });

  it("fehlt, wenn die Ebene vor dem Ende ihres Videos geht", () => {
    setup(makeDoc([video({ end: "with_voice" }), text()], undefined, { duration: { mode: "fixed", min_ms: 12_000, max_ms: 12_000 } }));
    expect(lineS()).toBeNull();
    expect(rest()).toBeNull();
  });

  it("steht bei mehreren Videos dort, wo das letzte zur Ruhe kommt", () => {
    const store = setup(makeDoc([video(), video({ id: "w", name: "Zweites", media_id: 4 }), text()], after));
    near(lineS(), 7);
    near(rest("v")![0], 7);
    near(rest("w")![0], 3);
    expect(document.querySelectorAll("[data-timeline-video-end-label]")).toHaveLength(1);
    // Eines läuft weiter: Es gibt kein gemeinsames Ende, das andere steht trotzdem.
    act(() => store.actions.mutate((doc) => { (doc.layers[0] as VideoLayer).loop = true; }));
    expect(lineS()).toBeNull();
    near(rest("w")![0], 3);
  });

  it("zählt ein Video mit, dessen Ebene vor dem Ende des Alerts geht", () => {
    // v ruht bei 3 s; w liefe 7 s, geht aber mit der Stimme bei 5 s.
    setup(makeDoc([video({ media_id: 4 }), video({ id: "w", name: "Zweites", end: "with_voice" }), text(), image({ start: "after_voice" })]));
    near(rest("v")![0], 3);
    expect(rest("w")).toBeNull();
    near(lineS(), 5);
    expect(document.querySelectorAll('[data-timeline-track="w"] [data-timeline-video-end-label]')).toHaveLength(1);
  });
});

describe("Wege zur Sprachausgabe", () => {
  it.each([["announcement", "Ansage"], ["message", "Nachricht"]] as const)("Zeile und Balken %s öffnen ihr Feld", (part, name) => {
    const store = setup(makeDoc([video(), text()], after));
    const button = screen.getByRole("button", { name: new RegExp(`^${name} · \\d,0 s, einstellen$`, "u") });
    const track = query(`[data-timeline-track="tts-${part}"]`)!;
    expect(track.title).toBe(`${name} einstellen`);
    for (const target of [button, track]) {
      act(() => { store.actions.setSelectedLayer("v"); button.focus(); });
      click(target);
      expect(store.getSnapshot()).toMatchObject({ panelTab: "alert", selectedLayerId: "v", dirty: false });
      expect(document.activeElement).toBe(field(`tts.order.${part}`));
    }
  });

  it("die Beispielstimme führt zu „Ansage“, ohne Video zum Schalter", () => {
    const store = setup(makeDoc([video(), text()]));
    const button = () => screen.getByRole("button", { name: "Beispielstimme · 5,0 s, einstellen" });
    click(button());
    expect(document.activeElement).toBe(field("tts.order.announcement"));
    act(() => store.actions.mutate((doc) => { doc.layers.shift(); }));
    click(button());
    expect(document.activeElement).toBe(field("tts.enabled"));
  });

  it.each([
    [after, "announcement"], [{ announcement: "with", message: "before" }, "message"],
    [{ announcement: "before", message: "after" }, "announcement"], [undefined, "announcement"]
  ] as const)("der gesperrte Start des Videos führt hin und verstellt nichts (%o)", (order, part) => {
    const store = setup(makeDoc([video(), text()], order));
    act(() => store.actions.setSelectedLayer("v"));
    const before = store.getSnapshot().doc;
    click(within(query("[data-layer-order]")!).getByRole("button", { name: "Sprachausgabe öffnen" }));
    expect(document.activeElement).toBe(field(`tts.order.${part}`));
    expect(store.getSnapshot().doc).toBe(before);
    act(() => store.actions.setSelectedLayer("t"));
    expect(query("[data-layer-order] button")).toBeNull();
  });

  it("springt nach dem Öffnen eines anderen Alerts nicht noch einmal", () => {
    const store = setup(makeDoc([video(), text()], after));
    click(query('[data-timeline-track="tts-message"]')!);
    act(() => store.actions.setDocument(makeDoc([video(), text()], after), "Zweiter", { id: 2, recordId: "s", revision: 1 }));
    expect(store.getSnapshot()).toMatchObject({ panelTab: "layer", reveal: null });
  });
});

describe("Zeile einer Ebene", () => {
  it("hat keine Klammern und Rauten und wählt die Ebene auch aus „Alert“ heraus", () => {
    const store = setup(makeDoc([image({ start: "after_voice" }), text({ end: "with_voice" })]));
    expect(document.querySelectorAll("[data-timeline-anchor], [data-timeline-symbol]")).toHaveLength(0);
    for (const target of ['[data-timeline-track="i"]', '.timeline-label-column [data-layer-id="i"]']) {
      act(() => { store.actions.setSelectedLayer("t"); store.actions.setPanelTab("alert"); });
      click(query(target)!);
      expect(store.getSnapshot()).toMatchObject({ selectedLayerId: "i", panelTab: "layer", dirty: false });
    }
  });
});

describe("„Ohne Namen“", () => {
  const HINT = "Ohne Namen: bei anonymen Cheers und gesperrten Namen.";
  const empty = (): string | null => query("[data-canvas-nameless]")?.textContent ?? null;

  it("heißt im Kopf und an der Ebene gleich und sagt, wann es gilt", () => {
    const store = setup(makeDoc([text()]));
    const button = screen.getByRole("button", { name: "Ohne Namen" });
    expect(button.dataset.previewState).toBe("neutral");
    expect(button.title).toBe(HINT);
    act(() => store.actions.setSelectedLayer("t"));
    expect(screen.getByRole("checkbox", { name: "Ohne Namen" })).toBe(field("state-neutral"));
    expect(screen.getByRole("group", { name: "Sichtbar in" })).toHaveAccessibleDescription(HINT);
    expect(document.body.textContent).not.toContain("Neutral");
  });

  it("erklärt die leere Bühne nur, wenn keine Ebene dafür eingeschaltet ist", () => {
    const store = setup(makeDoc([text(), video()]));
    expect(empty()).toBeNull();
    act(() => store.actions.setPreview({ state: "neutral" }));
    expect(empty()).toBe("Für „Ohne Namen“ ist keine Ebene sichtbar. Einschalten unter „Ebene“ → „Sichtbar in“.");
    act(() => store.actions.mutate((doc) => { doc.layers[1]!.states.push("neutral"); }));
    expect(empty()).toBeNull();
    // Eingeschaltet, aber ohne Medium: Dann liegt es nicht an der Sichtbarkeit.
    act(() => store.actions.mutate((doc) => { (doc.layers[1] as VideoLayer).media_id = 0; }));
    expect(empty()).toBeNull();
    act(() => store.actions.mutate((doc) => { doc.layers = []; }));
    expect(empty()).toBeNull();
  });
});

describe("Wofür der Alert gilt", () => {
  const used = (): HTMLElement => query("[data-alert-used-in]")!;

  it("nennt die Ereignis-Auswahl sichtbar eine Vorschau und stellt sie zu den Vorschau-Schaltern", () => {
    setup(makeDoc([text()]));
    const select = screen.getByRole("combobox", { name: "Vorschau mit:" });
    expect(select.dataset.previewType).toBeDefined();
    const label = select.closest("label")!;
    expect(label.title).toBe("Nur für Vorschau und „In OBS abspielen“. Wann der Alert kommt, legst du unter Regeln fest.");
    expect(within(label).getByText("Vorschau mit:")).not.toHaveClass("sr-only");
    expect(label.nextElementSibling).toBe(screen.getByRole("group", { name: "Zustand" }));
  });

  it("sagt, dass ein Alert ohne Regel nie kommt, und führt zu den Regeln", () => {
    const store = setup(makeDoc([text()]), { usedBy: [] });
    act(() => store.actions.setPanelTab("alert"));
    expect(used().textContent).toBe("In keiner Regel. So kommt der Alert im Stream nie. Zu den Regeln");
    expect(within(used()).getByRole("link", { name: "Zu den Regeln" })).toHaveAttribute("href", "#regeln");
  });

  it("behauptet nichts, solange die Regeln laden, sie ihn nutzen oder er nicht gespeichert ist", () => {
    setup(makeDoc([text()]));
    expect(used().textContent).toBe("—");
    cleanup();
    setup(makeDoc([text()]), { usedBy: [{ name: "Raid: Begrüßung" }] });
    expect(used().textContent).toBe("Raid: Begrüßung");
    cleanup();
    setup(makeDoc([text()]), { id: null, usedBy: [] });
    expect(used().textContent).toBe("Erst speichern, dann unter „Regeln“ festlegen, wann der Alert kommt.");
  });
});
