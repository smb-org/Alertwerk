import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import { LayerList } from "../../src/dashboard/editor/LayerList";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { selectedMediaIds } from "../../src/dashboard/editor/media-selection";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { clearToast, getToastSnapshot } from "../../src/dashboard/shell/toast";
import type { AlertDocument, CompositionLayer, ImageLayer, VideoLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(() => { cleanup(); clearToast(); vi.unstubAllGlobals(); });

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;

function base(id: string, z: number) {
  return { id, name: `Ebene ${id}`, x: 0, y: 0, w: 50, h: 50, z, opacity: 1, enter: none, exit: none, states: ["normal", "neutral"] as ("normal" | "neutral")[] };
}
function video(id: string, mediaId: number, audio = true): VideoLayer {
  return { ...base(id, 1), type: "video", media_id: mediaId, audio, loop: false, fit: "cover" };
}
function image(id: string, mediaId: number): ImageLayer {
  return { ...base(id, 0), type: "image", media_id: mediaId, fit: "cover" };
}
function makeDoc(layers: CompositionLayer[], exact = false): AlertDocument {
  return {
    v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: exact ? { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true } : { mode: "media", min_ms: 4_000, max_ms: 15_000 },
    layers
  };
}
function item(id: number, kind: EditorMedia["kind"], name: string, durationMs: number | null = null, mime?: string): EditorMedia {
  return { id, kind, name, mime: mime ?? (kind === "video" ? "video/webm" : kind === "audio" ? "audio/ogg" : "image/png"),
    bytes: 1, duration_ms: durationMs, url: `/m/${String(id)}` };
}

// API order: newest first. Videos are listed before images regardless.
const library = [
  item(6, "image", "konfetti.gif", null, "image/gif"), item(5, "audio", "gong.ogg", 3_000), item(4, "video", "feuerwerk.mp4", 41_000),
  item(3, "video", "jubel.webm", 12_000), item(2, "image", "logo.png"), item(1, "video", "stumm.webm")
];

function setup(layers: CompositionLayer[], options: { exact?: boolean; selected?: string; media?: EditorMedia[]; extra?: (doc: AlertDocument) => void;
  mediaStatus?: "ready" | "loading" | "error" } = {}) {
  const doc = makeDoc(layers, options.exact);
  options.extra?.(doc);
  const store = createEditorStore({ doc });
  if (options.selected) store.actions.setSelectedLayer(options.selected);
  const media = options.media ?? library;
  const view = renderDashboard(<>
    <Toasts />
    <LayerList store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} onPreviewTypeChange={() => undefined} />
    <Inspector store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234"
      mediaStatus={options.mediaStatus} />
  </>);
  return { store, view };
}

const options = (): string[] => [...document.querySelectorAll<HTMLInputElement>("[data-media-option]")]
  .map((input) => input.closest("label")?.textContent ?? "");
const option = (id: number): HTMLInputElement => document.querySelector<HTMLInputElement>(`[data-media-option="${String(id)}"]`)!;
const tick = (id: number): void => { act(() => { fireEvent.click(option(id)); }); };
const layerOf = (store: ReturnType<typeof createEditorStore>, id: string) => store.getSnapshot().doc!.layers.find((layer) => layer.id === id)!;

describe("MediaChecklist", () => {
  it("uses native checkboxes, reports the count politely and makes one history step per tick", () => {
    const { store } = setup([video("a", 3)]);
    const count = document.querySelector<HTMLElement>("[data-media-count]")!;
    expect(count.getAttribute("aria-live")).toBe("polite");
    expect(count.textContent).toBe("1 gewählt");
    expect(option(3).type).toBe("checkbox");
    expect(option(3).checked).toBe(true);
    const before = JSON.stringify(store.getSnapshot().doc);
    tick(4);
    expect(count.textContent).toBe("2 gewählt");
    const layer = layerOf(store, "a") as VideoLayer;
    expect(layer.media_list).toEqual({ ids: [3, 4] });
    expect(store.getSnapshot().doc!.duration).toMatchObject({ exact: true, mode: "media" });
    expect(store.actions.undo()).toBe(true);
    expect(JSON.stringify(store.getSnapshot().doc)).toBe(before);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("sorts by name, date or the selection, without reordering while ticking", () => {
    setup([video("a", 2)]);
    const sort = (value: string) => act(() => {
      fireEvent.change(document.querySelector("[data-media-sort]")!, { target: { value } });
    });
    sort("name");
    expect(options()).toEqual(["feuerwerk.mp4", "jubel.webm", "konfetti.gif", "logo.png", "stumm.webm"]);
    sort("newest");
    expect(options()).toEqual(["konfetti.gif", "feuerwerk.mp4", "jubel.webm", "logo.png", "stumm.webm"]);
    sort("selected");
    const order = ["logo.png", "feuerwerk.mp4", "jubel.webm", "stumm.webm", "konfetti.gif"];
    expect(options()).toEqual(order);
    tick(1);
    expect(options()).toEqual(order);
  });

  it("lists videos first, newest first, without sounds, and keeps the order while ticking", () => {
    setup([video("a", 3)]);
    const order = ["feuerwerk.mp4", "jubel.webm", "stumm.webm", "konfetti.gif", "logo.png"];
    expect(options()).toEqual(order);
    tick(6);
    tick(2);
    expect(options()).toEqual(order);
    expect(document.querySelector('[data-media-option="5"]')).toBeNull();
    expect(document.querySelector("[data-media-checklist]")!.textContent).not.toContain("gong.ogg");
    expect(document.body.textContent).toContain("Video · 12 s");
    expect(document.body.textContent).toContain("GIF");
    expect(document.querySelector('[data-media-preview="2"]')!.parentElement!.textContent).toContain("Bild");
  });

  it("filters and searches without changing the selection", () => {
    const { store } = setup([video("a", 3)]);
    tick(2);
    const ids = selectedMediaIds(layerOf(store, "a"));
    act(() => { fireEvent.click(document.querySelector('[data-media-filter="image"]')!); });
    expect(options()).toEqual(["konfetti.gif", "logo.png"]);
    expect(document.querySelector('[data-media-filter="image"]')!.getAttribute("aria-pressed")).toBe("true");
    act(() => { fireEvent.click(document.querySelector('[data-media-filter="all"]')!); });
    act(() => { fireEvent.change(document.querySelector("[data-media-search]")!, { target: { value: "JUBEL" } }); });
    expect(options()).toEqual(["jubel.webm"]);
    act(() => { fireEvent.change(document.querySelector("[data-media-search]")!, { target: { value: "gibt es nicht" } }); });
    expect(options()).toEqual([]);
    expect(document.querySelector("[data-media-no-match]")).not.toBeNull();
    expect(selectedMediaIds(layerOf(store, "a"))).toEqual(ids);
    expect(document.querySelector("[data-media-count]")!.textContent).toBe("2 gewählt");
  });

  it("gives every preview button its own name and toggles the preview without touching history or dirty", () => {
    const { store } = setup([video("a", 3)]);
    const button = screen.getByRole("button", { name: "feuerwerk.mp4 in der Vorschau zeigen" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    act(() => { fireEvent.click(button); });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(store.getSnapshot().preview.media).toEqual({ layerId: "a", mediaId: 4 });
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.getSnapshot().canUndo).toBe(false);
    expect(option(4).checked).toBe(false);
    act(() => { fireEvent.click(button); });
    expect(store.getSnapshot().preview.media).toBeNull();
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("warns about long videos only where they would be cut and shows unknown lengths", () => {
    // not exact, no list yet: ticking would create the list and with it the exact duration
    setup([video("a", 3)]);
    expect(document.body.textContent).toContain("wird nach 30 s abgeschnitten");
    expect(document.body.textContent).toContain("Länge unbekannt, läuft 4 s");
    cleanup();
    // exact but "Feste Dauer": nothing is cut by length
    const { store } = setup([video("a", 3)], { exact: true });
    expect(document.body.textContent).toContain("wird nach 30 s abgeschnitten");
    expect(document.body.textContent).toContain("Länge unbekannt, läuft 6 s");
    act(() => { fireEvent.change(document.querySelector('[data-property="duration.mode"]')!, { target: { value: "fixed" } }); });
    expect(store.getSnapshot().doc!.duration).toMatchObject({ mode: "fixed", min_ms: 6_000, max_ms: 6_000, exact: true });
    expect(document.body.textContent).not.toContain("wird nach 30 s abgeschnitten");
  });

  it("replaces minimum and maximum by 'Bilder und GIFs zeigen' in exact media mode and stores milliseconds", () => {
    const { store } = setup([video("a", 3)], { exact: true });
    expect(document.querySelector('[data-property="duration.min_ms"]')).toBeNull();
    expect(document.querySelector('[data-property="duration.max_ms"]')).toBeNull();
    const field = document.querySelector<HTMLInputElement>('[data-property="duration.still_s"]')!;
    expect(field.value).toBe("6");
    expect(document.querySelectorAll('[data-property="duration.still_s"]')).toHaveLength(1);
    act(() => { fireEvent.input(field, { target: { value: "9" } }); fireEvent.change(field, { target: { value: "9" } }); });
    expect(store.getSnapshot().doc!.duration).toMatchObject({ min_ms: 9_000, max_ms: 30_000, exact: true });
    act(() => { fireEvent.change(document.querySelector('[data-property="duration.mode"]')!, { target: { value: "fixed" } }); });
    expect(document.querySelector('[data-property="duration.still_s"]')).toBeNull();
    expect(document.querySelector('[data-property="duration.min_ms"]')).not.toBeNull();
  });

  it("keeps every alert setting, also the display time of pictures, under „Alert“ only", () => {
    setup([video("a", 3)], { exact: true });
    for (const name of ["duration.still_s", "duration.mode", "volume", "sound_media_id", "tts.enabled", "ai.enabled"]) {
      const fields = document.querySelectorAll(`[data-property="${name}"]`);
      expect(fields).toHaveLength(1);
      expect(fields[0]!.closest("[data-editor-panel]")!.getAttribute("data-editor-panel")).toBe("alert");
    }
  });

  it("switches between the exact duration and minimum and maximum only by choice", () => {
    const { store } = setup([video("a", 3)]);
    const select = document.querySelector<HTMLElement>('[data-property="duration.mode"]')!;
    expect(select).toHaveValue("bounds");
    act(() => { fireEvent.change(select, { target: { value: "media" } }); });
    expect(store.getSnapshot().doc!.duration).toEqual({ mode: "media", min_ms: 4_000, max_ms: 30_000, exact: true });
    expect(document.querySelector('[data-property="duration.still_s"]')).not.toBeNull();
    act(() => { fireEvent.change(select, { target: { value: "bounds" } }); });
    expect(store.getSnapshot().doc!.duration).toEqual({ mode: "media", min_ms: 4_000, max_ms: 30_000 });
    expect(document.querySelector('[data-property="duration.max_ms"]')).not.toBeNull();
  });

  it("leaves the old duration fields alone for documents without exact", () => {
    setup([video("a", 3)]);
    expect(document.querySelector('[data-property="duration.still_s"]')).toBeNull();
    expect(document.querySelector('[data-property="duration.min_ms"]')).not.toBeNull();
  });

  it("shows the voice hint only while text-to-speech is on and a video is audible", () => {
    const { store } = setup([video("a", 3, true)]);
    expect(document.querySelector("[data-tts-video-hint]")).toBeNull();
    act(() => { fireEvent.click(document.querySelector('[data-property="tts.enabled"]')!); });
    expect(document.querySelector("[data-tts-video-hint]")?.textContent).toBe("Die Stimme spricht über den Ton des Videos.");
    act(() => { fireEvent.click(document.querySelector('[data-property="audio"]')!); });
    expect((layerOf(store, "a") as VideoLayer).audio).toBe(false);
    expect(document.querySelector("[data-tts-video-hint]")).toBeNull();
  });

  it("offers a single choice with a note when another layer already holds the list", () => {
    const first = video("a", 3);
    first.media_list = { ids: [3, 4] };
    const { store } = setup([first, image("b", 2)], { selected: "b" });
    const note = document.querySelector<HTMLElement>("[data-media-single-only]")!;
    expect(note.textContent).toContain("Ebene a");
    tick(6);
    tick(1);
    expect(selectedMediaIds(layerOf(store, "b"))).toEqual([1]);
    expect((layerOf(store, "b") as VideoLayer).media_list).toBeUndefined();
    expect(selectedMediaIds(layerOf(store, "a"))).toEqual([3, 4]);
  });

  it("marks nothing chosen and offers the library link", () => {
    const { store } = setup([video("a", 3)]);
    tick(3);
    expect(document.querySelector("[data-media-required]")?.textContent).toBe("Mindestens ein Medium wählen");
    expect(document.querySelector("[data-media-count]")!.textContent).toBe("0 gewählt");
    expect(selectedMediaIds(layerOf(store, "a"))).toEqual([]);
    const link = document.querySelector<HTMLAnchorElement>("[data-media-open]")!;
    expect(link.textContent).toContain("Neue Dateien in der Mediathek hochladen");
    expect(link.getAttribute("href")).toBe("/settings/1234");
  });
});

describe("neue Ebenen und Dokumente", () => {
  it("makes the first new video layer audible and the second one silent", () => {
    const { store } = setup([image("a", 2)], { selected: "a" });
    const add = (): void => {
      act(() => { fireEvent.click(document.querySelector('[data-add-layer="video"]')!); });
    };
    add();
    add();
    const videos = store.getSnapshot().doc!.layers.filter((layer): layer is VideoLayer => layer.type === "video");
    expect(videos.map((layer) => layer.audio)).toEqual([true, false]);
  });

  it("keeps the existing audible video when a layer is added", () => {
    const { store } = setup([video("a", 3, true)], { selected: "a" });
    act(() => { fireEvent.click(document.querySelector('[data-add-layer="video"]')!); });
    const videos = store.getSnapshot().doc!.layers.filter((layer): layer is VideoLayer => layer.type === "video");
    expect(videos.map((layer) => layer.audio)).toEqual([true, false]);
  });
});

describe("Nachbesserungen", () => {
  it("shows loading and error states instead of treating every entry as deleted", () => {
    const first = video("a", 3);
    first.media_list = { ids: [3, 9] };
    setup([first], { media: [], mediaStatus: "loading" });
    expect(document.querySelector("[data-media-loading]")?.textContent).toContain("geladen");
    expect(document.body.textContent).not.toContain("Medium fehlt");
    expect(document.querySelector("[data-media-count]")!.textContent).toBe("2 gewählt");
    expect(document.querySelector("[data-media-required]")).toBeNull();
    cleanup();
    setup([first], { media: [], mediaStatus: "error" });
    expect(document.querySelector("[data-media-load-error]")?.textContent).toContain("konnten nicht geladen werden");
    expect(document.body.textContent).not.toContain("Medium fehlt");
    expect(document.querySelectorAll("[data-media-option]")).toHaveLength(0);
  });

  it("blocks further ticks at the list limit and says why", () => {
    const many = Array.from({ length: 101 }, (_, index) => item(index + 1, "image", `bild-${String(index + 1)}.png`));
    const layer = image("a", 1);
    layer.media_list = { ids: Array.from({ length: 100 }, (_, index) => index + 1) };
    setup([layer], { media: many, exact: true });
    expect(document.querySelector("[data-media-count]")!.textContent).toBe("100 gewählt");
    expect(option(101).disabled).toBe(true);
    expect(option(1).disabled).toBe(false);
    expect(document.querySelector("[data-media-limit]")?.textContent).toBe("Höchstens 100 Medien pro Liste. Wähle erst eines ab.");
  });

  it("warns about cutting only where this tick would create a list or exact media mode applies", () => {
    // old alert, single video of 41 s: no warning on the only ticked entry
    const { store } = setup([video("a", 4)]);
    expect(document.querySelector('[data-media-option="4"]')!.closest("li")!.textContent).not.toContain("abgeschnitten");
    expect(selectedMediaIds(layerOf(store, "a"))).toEqual([4]);
    cleanup();
    // nothing ticked, not exact: a tick makes a single medium, no list, no warning
    setup([video("a", 0)]);
    expect(document.body.textContent).not.toContain("abgeschnitten");
  });

  it("connects hints to their checkbox and names missing entries apart", () => {
    const first = video("a", 3);
    first.media_list = { ids: [3, 4, 8, 9] };
    setup([first], { exact: true });
    const described = option(4).getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(described).toContain("41 s");
    expect(described).toContain("wird nach 30 s abgeschnitten");
    const rows = [...document.querySelectorAll("li.is-missing")].map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("Nr. 8");
    expect(rows[1]).toContain("Nr. 9");
    expect(rows[0]).not.toBe(rows[1]);
  });

  it("keeps focus on a ticked checkbox and hands it on when a missing entry is unticked", () => {
    const first = video("a", 3);
    first.media_list = { ids: [3, 8, 9] };
    setup([first], { exact: true });
    option(4).focus();
    tick(4);
    expect(document.activeElement).toBe(option(4));
    option(8).focus();
    tick(8);
    expect(document.querySelector('[data-media-option="8"]')).toBeNull();
    expect(document.activeElement).toBe(option(9));
    tick(9);
    expect(document.activeElement?.closest("[data-media-checklist]")).not.toBeNull();
  });

  it("names the field and its range when the display time is out of range", () => {
    setup([video("a", 3)], { exact: true });
    const field = document.querySelector<HTMLInputElement>('[data-property="duration.still_s"]')!;
    act(() => { fireEvent.input(field, { target: { value: "99" } }); fireEvent.change(field, { target: { value: "99" } }); });
    const toastText = document.querySelector("[data-toast]")?.textContent ?? "";
    expect(toastText).toContain("Bilder und GIFs zeigen muss zwischen 1 und 30 Sekunden liegen");
    expect(toastText).not.toContain("DURATION");
  });

  it("keeps the amber signal off the plain library link", () => {
    const css = readFileSync("src/dashboard/styles/editor.css", "utf8");
    const rule = /\.media-checklist-link\{[^}]*\}/u.exec(css)?.[0] ?? "";
    expect(rule).not.toBe("");
    expect(rule).not.toContain("--color-amber");
  });
});

describe("Zuschneiden aus der Medienliste", () => {
  const trimmed = (id: number, name: string, durationMs: number | null, start: number | null, end: number | null): EditorMedia =>
    ({ ...item(id, "video", name, durationMs), trim_start_ms: start, trim_end_ms: end });

  it("opens the trim dialog from a video row without touching the alert", async () => {
    const patches: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (init.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patches.push({ path: new URL(String(input), "https://alertwerk.test").pathname, body });
        return Response.json({ id: 4, name: "feuerwerk.mp4", kind: "video", bytes: 1, duration_ms: 41_000, ...body });
      }
      return Response.json({ media: library });
    }));
    const { store } = setup([video("a", 3)]);
    // An unsaved change with its own history step: the dialog must leave both alone.
    tick(4);
    const before = store.getSnapshot();
    const docBefore = JSON.stringify(before.doc);
    expect(before.dirty).toBe(true);
    expect(before.canUndo).toBe(true);

    const trigger = screen.getByRole("button", { name: "feuerwerk.mp4: Zuschnitt und Ton" });
    expect(trigger.getAttribute("title")).toBe("Zuschnitt und Ton");
    expect(trigger.closest("li")!.querySelector("[data-media-preview]")).not.toBeNull();
    // Image rows keep an empty cell, so the buttons stay in one column.
    const imageRow = option(2).closest("li")!;
    expect(imageRow.querySelector("[data-media-trim]")).toBeNull();
    expect(imageRow.querySelector("[data-media-trim-gap]")).not.toBeNull();
    expect(document.querySelectorAll("[data-media-trim]")).toHaveLength(3);

    act(() => { fireEvent.click(trigger); });
    const dialog = await screen.findByRole("dialog", { name: "Zuschnitt und Ton" });
    expect(dialog.textContent).toContain("feuerwerk.mp4");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Start bei" }), { target: { value: "2" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Ende bei" }), { target: { value: "8" } });
    // Ctrl+Z inside the dialog never reaches the editor's undo.
    fireEvent.keyDown(screen.getByRole("spinbutton", { name: "Start bei" }), { key: "z", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(patches).toEqual([{ path: "/api/c/1234/media/4", body: { trim_start_ms: 2_000, trim_end_ms: 8_000 } }]);
    expect(getToastSnapshot()?.content).toBe("Zuschnitt gespeichert.");
    expect(trigger).toHaveFocus();
    const after = store.getSnapshot();
    expect(JSON.stringify(after.doc)).toBe(docBefore);
    expect(after.dirty).toBe(true);
    expect(after.canUndo).toBe(true);
    expect(after.canRedo).toBe(false);
    expect(after.savedSnapshot).toBe(before.savedSnapshot);
    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("marks videos that are louder than the others of the channel", () => {
    const measured = (id: number, lufs: number) => ({ ...item(id, "video", `clip-${String(id)}.webm`, 5_000),
      loudness: { state: "ok" as const, lufs } });
    setup([video("a", 3)], { media: [measured(3, -10), measured(7, -20), measured(8, -20), measured(9, -20)] });
    const row = (id: number) => option(id).closest("li")!;
    expect(row(3).textContent).toContain("5 s · deutlich lauter als die anderen");
    expect(row(3).classList.contains("is-quiet")).toBe(true);
    expect(row(7).textContent).not.toContain("lauter");
  });

  it("marks quieter videos in their row", () => {
    setup([video("a", 3)], { media: [{ ...item(3, "video", "leise.webm", 5_000), volume: 0.5 },
      { ...trimmed(7, "beides.webm", 40_000, 5_000, 20_000), volume: 0 }, item(8, "video", "voll.webm", 5_000)] });
    const row = (id: number) => option(id).closest("li")!;
    expect(row(3).textContent).toContain("· 50 % Lautstärke");
    expect(row(3).classList.contains("is-quiet")).toBe(true);
    expect(row(7).textContent).toContain("zugeschnitten · stumm");
    expect(row(8).textContent).not.toContain("Lautstärke");
  });

  it("marks trimmed videos and warns by the clip length", () => {
    const media = [
      trimmed(7, "kurz.webm", 40_000, 5_000, 20_000),
      trimmed(8, "lang.webm", 60_000, 5_000, 45_000),
      trimmed(9, "spaet.webm", 60_000, 65_000, 75_000),
      trimmed(10, "ganz.webm", 60_000, null, null),
      trimmed(11, "offen.webm", 12_000, 2_500, null)
    ];
    setup([video("a", 7)], { exact: true, media });
    const row = (id: number) => option(id).closest("li")!;
    const meta = (id: number) => row(id).querySelector(".media-checklist-meta")!.textContent;
    const note = (id: number) => row(id).querySelector("[data-media-note]")?.textContent ?? null;
    expect(meta(7)).toBe("Video · 0:05–0:20 · zugeschnitten");
    expect(note(7)).toBeNull();
    expect(meta(8)).toBe("Video · 0:05–0:45 · zugeschnitten");
    expect(note(8)).toBe("wird nach 30 s abgeschnitten");
    expect(note(9)).toBeNull();
    expect(meta(10)).toBe("Video · 60 s");
    expect(note(10)).toBe("wird nach 30 s abgeschnitten");
    expect(meta(11)).toBe("Video · 0:02,5–Ende · zugeschnitten");
    // A trimmed row puts its range on a line of its own under the name.
    expect(row(7).classList.contains("is-trimmed")).toBe(true);
    expect(row(10).classList.contains("is-trimmed")).toBe(false);
  });

  it("names unknown clip lengths by the display time", () => {
    const media = [trimmed(12, "unbekannt.webm", null, null, null), trimmed(13, "geschnitten.webm", null, 1_000, 4_000)];
    setup([video("a", 12)], { exact: true, media });
    const note = (id: number) => option(id).closest("li")!.querySelector("[data-media-note]")?.textContent ?? null;
    expect(note(12)).toBe("Länge unbekannt, läuft 6 s");
    expect(note(13)).toBeNull();
  });
});

describe("Startbox neuer Video- und Bildebenen", () => {
  it("adds video and image layers as 16:9 boxes and other layers as before", () => {
    const { store } = setup([image("a", 2)], { selected: "a" });
    for (const type of ["video", "image", "text"]) act(() => { fireEvent.click(document.querySelector(`[data-add-layer="${type}"]`)!); });
    const added = store.getSnapshot().doc!.layers.slice(1);
    expect(added.map((layer) => [layer.type, layer.w, layer.h])).toEqual([["video", 40, 40], ["image", 40, 40], ["text", 40, 20]]);
  });
});

describe("Startbox mit Rahmen", () => {
  it("sizes the box by the alert frame when there is one", () => {
    const { store } = setup([image("a", 2)], { selected: "a", extra: (doc) => { doc.frame = { w: 800, h: 200, x: 0, y: 0, sw: 100 }; } });
    act(() => { fireEvent.click(document.querySelector('[data-add-layer="video"]')!); });
    const added = store.getSnapshot().doc!.layers[1]!;
    expect([added.w, added.h]).toEqual([40, 90]);
  });
});

describe("Größe im Rahmen", () => {
  it("starts new videos with contain, new images with contain and new avatars with cover", () => {
    const { store } = setup([image("a", 2)], { selected: "a" });
    for (const type of ["video", "image", "avatar"]) act(() => { fireEvent.click(document.querySelector(`[data-add-layer="${type}"]`)!); });
    const added = store.getSnapshot().doc!.layers.slice(1) as Array<CompositionLayer & { fit: string }>;
    expect(added.map((layer) => [layer.type, layer.fit])).toEqual([["video", "contain"], ["image", "contain"], ["avatar", "cover"]]);
  });

  it("labels the field and lists the whole-picture option first", () => {
    setup([video("a", 3)], { selected: "a" });
    const select = document.querySelector('[data-property="fit"]') as unknown as HTMLSelectElement;
    expect(select.closest("label")?.textContent).toContain("Größe im Rahmen");
    expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ["contain", "Ganz zeigen"], ["cover", "Rahmen füllen"]]);
  });
});
