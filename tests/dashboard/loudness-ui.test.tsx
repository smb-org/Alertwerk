import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { measureVideo, MEASURE_MAX_MS, type Measurement, type MeasureSource } from "../../src/dashboard/loudness/measure-video";
import { cancelLoudness, queueLoudness, resetLoudnessQueue } from "../../src/dashboard/loudness/queue";
import { MediaSection } from "../../src/dashboard/sections/MediaSection";
import { VideoTrimDialog, type TrimDialogMedia } from "../../src/dashboard/sections/VideoTrimDialog";
import { getToastSnapshot } from "../../src/dashboard/shell/toast";
import type { MediaLoudness } from "../../src/shared/loudness";
import { renderDashboard, testClient } from "./test-utils";

interface Item extends TrimDialogMedia { kind: string; mime: string; bytes: number; used_by: []; file_missing?: boolean }

const ok = (lufs: number): MediaLoudness => ({ state: "ok", lufs });
const clip = (id: number, loudness: MediaLoudness | null = null, patch: Partial<Item> = {}): Item => ({ id,
  name: `Clip ${String(id)}`, kind: "video", mime: "video/webm", bytes: 10, duration_ms: 5_000, url: `/media/${String(id)}`,
  trim_start_ms: null, trim_end_ms: null, volume: null, loudness, used_by: [], ...patch });
/** Three quiet videos: the reference is -20. */
const quiet = () => [clip(1, ok(-20)), clip(2, ok(-20)), clip(3, ok(-20))];

/** The measurements the fake browser was asked for, answered by hand. */
let asked: Array<{ source: MeasureSource; signal: AbortSignal; answer: (result: Measurement) => void; fail: () => void }>;
let library: Item[];
let writes: Array<{ method: string; path: string; body: Record<string, unknown> }>;

beforeEach(() => {
  asked = [];
  writes = [];
  library = [];
  resetLoudnessQueue((source, signal) => new Promise((resolve, reject) => {
    asked.push({ source, signal, answer: resolve, fail: () => reject(new Error("media_not_loaded")) });
  }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace("/api/c/fixture", "");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (method !== "GET") writes.push({ method, path, body });
    const id = Number(path.split("/")[2]);
    if (method === "PUT") {
      const loudness = { state: body.state, lufs: body.lufs ?? null } as MediaLoudness;
      library = library.map((entry) => entry.id === id ? { ...entry, loudness } : entry);
      return Response.json({ id, loudness });
    }
    if (method === "PATCH") {
      const entry = { ...library.find((item) => item.id === id)!, ...body };
      library = library.map((item) => item.id === id ? { ...entry, loudness: null } : item);
      return Response.json({ ...entry, loudness: null });
    }
    return Response.json({ media: library });
  }));
});

afterEach(() => {
  cleanup();
  resetLoudnessQueue();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const line = () => document.querySelector<HTMLElement>("[data-loudness-line]")!;
const bar = () => document.querySelector<HTMLElement>("[data-loudness-bar]")!;
const puts = () => writes.filter((write) => write.method === "PUT");
const slider = () => screen.getByRole<HTMLInputElement>("slider", { name: "Lautstärke" });
const toastText = () => String(getToastSnapshot()?.content ?? "");
const answer = async (index: number, result: Measurement) => { await act(async () => { asked[index]!.answer(result); }); };

function dialog(media: Item, others: Item[] = quiet()): void {
  library = [...others, media];
  renderDashboard(<VideoTrimDialog channelId="fixture" media={media} library={library} onClose={() => undefined} />);
}

describe("Zeile im Dialog „Zuschnitt und Ton“", () => {
  it("nennt zu laut mit Vorschlag; „Übernehmen“ stellt nur den Regler und gibt ihm den Fokus", () => {
    dialog(clip(4, ok(-12)));
    expect(line()).toHaveTextContent("Deutlich lauter als die anderen Videos. Vorschlag: 40 %");
    fireEvent.click(screen.getByRole("button", { name: "Übernehmen" }));
    expect(slider()).toHaveValue("40");
    expect(slider()).toHaveFocus();
    expect(slider()).toHaveAccessibleDescription("Nicht lauter als die anderen Videos.");
    expect(writes).toEqual([]);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
    fireEvent.change(slider(), { target: { value: "0" } });
    expect(line()).toHaveTextContent("Das Video ist stumm.");
  });

  it("nennt zu laut ohne Vorschlag, wenn kein niedrigerer Wert möglich ist", () => {
    dialog(clip(4, ok(-10), { volume: 0.02 }), [clip(1, ok(-49)), clip(2, ok(-49)), clip(3, ok(-49))]);
    expect(line()).toHaveTextContent(/^Deutlich lauter als die anderen Videos\.$/u);
    expect(screen.queryByRole("button", { name: "Übernehmen" })).toBeNull();
  });

  it.each([
    ["ohne Ton", { state: "silent", lufs: null } as MediaLoudness, quiet(), "Das Video hat keinen Ton."],
    ["nicht lauter", ok(-19), quiet(), "Nicht lauter als die anderen Videos."],
    ["zu wenige gemessen", ok(-12), [clip(1, ok(-20))], "Für einen Vergleich müssen mindestens 3 Videos mit Ton gemessen sein."]
  ])("%s: ohne Knopf", (_name, loudness, others, text) => {
    dialog(clip(4, loudness), others);
    expect(line()).toHaveTextContent(new RegExp(`^${text.replace(".", "\\.")}$`, "u"));
    expect(line().querySelector("button")).toBeNull();
  });

  it.each([
    ["nie gemessen", null, "Noch nicht gemessen.", "Lautstärke messen"],
    ["nicht messbar", { state: "unreadable", lufs: null } as MediaLoudness,
      "Die Lautstärke lässt sich nicht messen. Der Regler geht trotzdem.", "Erneut messen"]
  ])("%s: misst auf Knopfdruck, ohne zu speichern", async (_name, loudness, text, label) => {
    dialog(clip(4, loudness));
    expect(line()).toHaveTextContent(text);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(line()).toHaveTextContent("Lautstärke wird gemessen …");
    expect(slider()).toHaveFocus();
    await answer(0, { state: "ok", lufs: -12 });
    await waitFor(() => expect(puts()).toEqual([{ method: "PUT", path: "/media/4/loudness",
      body: { state: "ok", lufs: -12, url: "/media/4", trim_start_ms: null, trim_end_ms: null } }]));
    expect(toastText()).toBe("");
  });

  it("misst nach dem Speichern eines geänderten Zuschnitts neu, nicht nach der Lautstärke allein", async () => {
    dialog(clip(4, ok(-12)));
    fireEvent.change(slider(), { target: { value: "50" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Start bei" }), { target: { value: "1" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Ende bei" }), { target: { value: "4" } });
    expect(line()).toHaveTextContent("Wird nach dem Speichern neu gemessen.");
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.source).toMatchObject({ url: "/media/4", trim_start_ms: 1_000, trim_end_ms: 4_000 });
  });

  it("die Lautstärke allein misst nicht", async () => {
    dialog(clip(4, ok(-12)));
    fireEvent.change(slider(), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(toastText()).toBe("Lautstärke gespeichert."));
    expect(asked).toEqual([]);
  });
});

async function section(items: Item[]): Promise<void> {
  library = items;
  renderDashboard(<MediaSection channelId="fixture" active />);
  await screen.findByRole("button", { name: new RegExp(`^${items[0]!.name}`, "u") });
}

describe("Mediathek", () => {
  it("misst die nie gemessenen nacheinander und meldet das Ergebnis", async () => {
    await section([clip(1), clip(2), clip(3), clip(4, ok(-20)), clip(5, null, { file_missing: true }),
      clip(6, null, { kind: "image", mime: "image/png" })]);
    expect(bar()).toHaveTextContent("3 Videos noch nicht gemessen");
    const button = screen.getByRole("button", { name: "Lautstärke messen" });
    button.focus();
    fireEvent.click(button);
    expect(bar()).toHaveTextContent("Lautstärke wird gemessen: 1 von 3");
    // One key keeps the focus: the same button now cancels.
    expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus();
    expect(screen.getByText("Lautstärke wird gemessen.")).toHaveAttribute("role", "status");
    expect(asked).toHaveLength(1);
    await answer(0, { state: "ok", lufs: -20 });
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(bar()).toHaveTextContent("2 von 3");
    await answer(1, { state: "unreadable" });
    await waitFor(() => expect(asked).toHaveLength(3));
    await act(async () => { asked[2]!.fail(); });
    await waitFor(() => expect(toastText()).toBe("1 Video gemessen, 1 nicht messbar. 1 Video konnte nicht geladen werden."));
    expect(puts()).toHaveLength(2);
    expect(bar()).toHaveTextContent("1 Video noch nicht gemessen");
  });

  it("„Abbrechen“ leert die Warteschlange, verwirft das laufende Video und lässt Fertiges stehen", async () => {
    await section([clip(1), clip(2), clip(3)]);
    fireEvent.click(screen.getByRole("button", { name: "Lautstärke messen" }));
    await answer(0, { state: "ok", lufs: -20 });
    await waitFor(() => expect(asked).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(asked[1]!.signal.aborted).toBe(true);
    expect(toastText()).toBe("Messung abgebrochen.");
    expect(bar()).toHaveTextContent("2 Videos noch nicht gemessen");
    // The running one cannot be stopped: the next starts only when it is over, and its result is dropped.
    fireEvent.click(screen.getByRole("button", { name: "Lautstärke messen" }));
    expect(asked).toHaveLength(2);
    await answer(1, { state: "ok", lufs: -5 });
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(puts()).toHaveLength(1);
  });

  it("markiert deutlich lautere Videos an Kachel und Karte und nennt sonst nur Auffälliges", async () => {
    await section([clip(4, ok(-10)), ...quiet(), clip(5, { state: "silent", lufs: null }),
      clip(6, { state: "unreadable", lufs: null })]);
    expect(document.querySelectorAll("[data-loudness-tile]")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Clip 4 deutlich lauter" })).toBeInTheDocument();
    const card = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`, "u") }));
      return document.querySelector<HTMLElement>(".media-card:not([hidden]) [data-loudness-label]");
    };
    expect(await card("Clip 4")).toHaveTextContent("Deutlich lauter als die anderen Videos");
    expect(await card("Clip 1")).toBeNull();
    expect(await card("Clip 5")).toHaveTextContent("Ohne Ton");
    expect(await card("Clip 6")).toHaveTextContent("Lautstärke nicht messbar");
    fireEvent.click(screen.getByRole("button", { name: "Clip 6: Lautstärke erneut messen" }));
    expect(asked[0]!.source.url).toBe("/media/6");
  });
});

describe("Hochladen", () => {
  function stubUpload(response: Record<string, unknown>): void {
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      onload: (() => void) | null = null;
      status = 201;
      responseText = JSON.stringify(response);
      open(): void {}
      setRequestHeader(): void {}
      send(): void { queueMicrotask(() => this.onload?.()); }
    });
    vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (this: HTMLMediaElement) {
      queueMicrotask(() => (this.onerror as (() => void) | null)?.());
    });
    URL.createObjectURL = vi.fn(() => "blob:fixture");
    URL.revokeObjectURL = vi.fn();
  }

  it("misst aus der Datei, sobald der Server sie bestätigt; ein Fehler ändert die Meldung nicht", async () => {
    stubUpload({ id: 7, kind: "video", url: "/media/7", trim_start_ms: null, trim_end_ms: null });
    await section([clip(1, ok(-20))]);
    const file = new File(["x"], "neu.webm", { type: "video/webm" });
    fireEvent.change(document.querySelector("[data-media-upload]")!, { target: { files: [file] } });
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.source).toMatchObject({ url: "/media/7", file });
    await waitFor(() => expect(toastText()).toBe("Medium hochgeladen."));
    await act(async () => { asked[0]!.fail(); });
    expect(toastText()).toBe("Medium hochgeladen.");
    expect(puts()).toEqual([]);
  });
});

describe("Warteschlange", () => {
  const job = (channelId: string, mediaId: number, url = `/media/${String(mediaId)}`) =>
    ({ channelId, mediaId, url, trim_start_ms: null, trim_end_ms: null });

  it("misst über die Kanäle nacheinander; „Abbrechen“ trifft nur den eigenen", async () => {
    const client = testClient();
    act(() => queueLoudness(client, [job("fixture", 1), job("anderer", 2), job("fixture", 3)]));
    expect(asked.map(({ source }) => source.url)).toEqual(["/media/1"]);
    act(() => cancelLoudness("fixture"));
    expect(asked[0]!.signal.aborted).toBe(true);
    await answer(0, { state: "silent" });
    await waitFor(() => expect(asked.map(({ source }) => source.url)).toEqual(["/media/1", "/media/2"]));
    expect(puts()).toEqual([]);
  });

  it("nimmt für ein wartendes Video die neueste Datei", async () => {
    const client = testClient();
    act(() => queueLoudness(client, [job("fixture", 1), job("fixture", 2), job("fixture", 2, "/media/neu")]));
    await answer(0, { state: "silent" });
    await waitFor(() => expect(asked.map(({ source }) => source.url)).toEqual(["/media/1", "/media/neu"]));
  });
});

describe("measureVideo", () => {
  function stubVideo(seconds: number): void {
    vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "duration", { configurable: true, get: () => seconds });
      queueMicrotask(() => (this.onloadedmetadata as (() => void) | null)?.());
    });
    URL.createObjectURL = vi.fn(() => "blob:fixture");
    URL.revokeObjectURL = vi.fn();
  }
  const samples = new Float32Array(48_000).map((_, i) => 0.1 * Math.sin(2 * Math.PI * 1_000 * i / 48_000));
  const stubDecoder = (decode: () => Promise<unknown>) => {
    vi.stubGlobal("OfflineAudioContext", class { decodeAudioData = decode; });
  };
  const decoded = async () => ({ length: samples.length, numberOfChannels: 2, getChannelData: () => samples });
  const source = (patch: Partial<MeasureSource> = {}): MeasureSource => ({ url: "/media/1",
    file: new Blob(["kein bekannter Aufbau"]), trim_start_ms: null, trim_end_ms: null, ...patch });
  const run = (patch: Partial<MeasureSource> = {}) => measureVideo(source(patch), new AbortController().signal);

  it("misst den Ausschnitt; was hinter dem Ton beginnt, hat keinen", async () => {
    stubVideo(2);
    stubDecoder(decoded);
    expect(await run()).toEqual({ state: "ok", lufs: -20 });
    expect(await run({ trim_start_ms: 1_500, trim_end_ms: 2_000 })).toEqual({ state: "silent" });
  });

  it("ist bei unbekannter oder zu großer Länge nicht messbar, ohne zu dekodieren", async () => {
    const decode = vi.fn(decoded);
    stubDecoder(decode);
    for (const seconds of [Infinity, MEASURE_MAX_MS / 1_000 + 1]) {
      stubVideo(seconds);
      expect(await run()).toEqual({ state: "unreadable" });
    }
    expect(decode).not.toHaveBeenCalled();
  });

  it("hält eine nicht sicher auswertbare Datei, die sich nicht dekodieren lässt, für nicht messbar", async () => {
    stubVideo(2);
    stubDecoder(async () => { throw new Error("EncodingError"); });
    expect(await run()).toEqual({ state: "unreadable" });
  });

  it("speichert nichts, wenn die Datei nicht geladen werden kann", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    await expect(run({ file: undefined })).rejects.toThrow();
  });
});
