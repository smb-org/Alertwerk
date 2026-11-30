import { afterEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { compositionLayerIndexFromErrorPath, fitCanvasPreview, initCompositionEditor, uniqueAlertCopyName } from "../../src/composition-editor";
import { BoundedHistory, resizeGeometry, snapGeometry } from "../../src/editor";
import { COMPOSITION_PRESETS, STARTER_COMPOSITIONS } from "../../src/composition-presets";
import { renderRulesPage } from "../../src/settings";
import { resolveScene } from "../../src/shared/compose";
import { GOOGLE_TTS_VOICES } from "../../src/shared/voice";
import { overlayAnimationStyle, overlayTiming, renderScene } from "../../src/stage";
import type { AlertDocument } from "../../src/shared/types";

type AlertRow = { id: number; record_id: string; name: string; revision: number; doc: AlertDocument };

function query<T>(document: { querySelector(selector: string): unknown }, selector: string): T {
  return document.querySelector(selector) as T;
}

function keepTilePreviewsOffscreen(window: Window): void {
  const originalRect = window.HTMLElement.prototype.getBoundingClientRect;
  Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value(this: HTMLElement) {
    if ((this as unknown as { classList: DOMTokenList }).classList.contains("alert-preview")) {
      return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
    }
    return originalRect.call(this);
  } });
  Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).classList.contains("alert-preview") ? 360 : 0;
  } });
  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).classList.contains("alert-preview") ? 203 : 0;
  } });
}

afterEach(() => vi.unstubAllGlobals());

function fixtureAlert(): AlertRow {
  return {
    id: 1, record_id: "fixture-record", name: "Fixture alert", revision: 1,
    doc: {
      v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
      tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
      duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 },
      layers: [{ id: "clip", name: "Clip", type: "video", x: 10, y: 10, w: 40, h: 30, z: 1, opacity: 1,
        states: ["normal", "neutral"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "fade", delay_ms: 0, duration_ms: 500 }, media_id: 3, fit: "contain", audio: false, loop: false }]
    } as AlertDocument
  };
}

async function initializeEditor(respond: (path: string, method: string, body?: string) => Promise<Response> | Response = () => Response.json({}),
  configResponse?: (method: string) => Promise<Response> | Response, alerts: AlertRow[] = [fixtureAlert()],
  mediaResponse?: (request: number) => Promise<Response> | Response) {
  const window = new Window({ url: "https://alertwerk.test/settings/1234" });
  window.document.write(renderRulesPage("1234", "fixture_channel"));
  Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
  const rectangle = (width: number, height: number): DOMRect => ({
    x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height,
    toJSON: () => ({})
  }) as DOMRect;
  Object.defineProperty(window.document.querySelector(".canvas-frame"), "getBoundingClientRect", {
    value: () => rectangle(800, 450), configurable: true
  });
  Object.defineProperty(window.document.querySelector("[data-canvas-stage]"), "getBoundingClientRect", {
    value: () => rectangle(800, 450), configurable: true
  });
  Object.defineProperty(window.document.querySelector("[data-canvas]"), "getBoundingClientRect", {
    value: () => rectangle(800, 450), configurable: true
  });
  const stageArea = window.document.querySelector(".canvas-stage-area") as unknown as HTMLElement;
  Object.defineProperty(stageArea, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(stageArea, "clientHeight", { value: 498, configurable: true });
  const stage = window.document.querySelector("[data-canvas-stage]") as unknown as HTMLElement;
  Object.defineProperty(stage, "offsetHeight", { get: () => Number.parseFloat(stage.style.height) || 450, configurable: true });
  let mediaRequest = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    if (url.pathname.endsWith("/alerts") && method === "GET") return Response.json({ alerts });
    if (url.pathname.endsWith("/media") && method === "GET" && mediaResponse) return mediaResponse(++mediaRequest);
    if (url.pathname.endsWith("/media") && method === "GET") return Response.json({ media: [
      { id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000,
        url: "/media/clip", used_by: [] },
      { id: 4, kind: "audio", name: "Sound", mime: "audio/ogg", bytes: 1, duration_ms: 1_000,
        url: "/media/sound", used_by: [] }
    ] });
    if (url.pathname.endsWith("/config")) return configResponse ? configResponse(method) : Response.json({
      config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: ["baseline-term"], revision: 1
    });
    if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
    return respond(url.pathname, method, init.body ? String(init.body) : undefined);
  });
  vi.stubGlobal("fetch", fetcher);
  initCompositionEditor(window.document.querySelector("#composition-editor") as unknown as HTMLElement,
    { channelId: "1234", eventTypes: [], alertBox: { preset: "16:9", w: 1920, h: 1080 } }, renderScene,
    snapGeometry, resizeGeometry, BoundedHistory, overlayAnimationStyle, overlayTiming, resolveScene,
    COMPOSITION_PRESETS, STARTER_COMPOSITIONS, GOOGLE_TTS_VOICES);
  await vi.waitFor(() => expect(window.document.querySelector("[data-alert-open]")).not.toBeNull());
  query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
  await vi.waitFor(() => expect(window.document.querySelector('[data-layer-list] [data-layer-id="clip"]')).not.toBeNull());
  return { window };
}

describe("composition editor regression behavior", () => {
  it("fits portrait previews inside both tile dimensions and centers the full canvas", () => {
    const fit = fitCanvasPreview(1080, 1920, 360, 203);
    expect(fit.scale).toBeCloseTo(203 / 1920);
    expect(fit.left).toBeCloseTo((360 - 1080 * fit.scale) / 2);
    expect(fit.top).toBe(0);
  });

  it("chooses a unique alert copy name that fits the server limit", () => {
    const source = "A".repeat(80);
    const first = uniqueAlertCopyName(source, [source]);
    const second = uniqueAlertCopyName(source, [source, first]);
    expect(first).not.toBe(second);
    expect(first).toHaveLength(80);
    expect(second.length).toBeLessThanOrEqual(80);
    expect(first.endsWith(" Kopie")).toBe(true);
    expect(second.endsWith(" Kopie 2")).toBe(true);
  });

  it("parses bracketed and dotted server paths into their layer indexes", () => {
    expect(compositionLayerIndexFromErrorPath("layers[0].enter.duration_ms")).toBe(0);
    expect(compositionLayerIndexFromErrorPath("layers.2.exit.delay_ms")).toBe(2);
    expect(compositionLayerIndexFromErrorPath("duration.min_ms")).toBeNull();
  });

  it("mounts Alert-Box controls in the open editor without moving the workspace", async () => {
    const { window } = await initializeEditor();
    const slot = query<HTMLElement>(window.document, ".canvas-column [data-box-settings-slot]")!;
    expect(slot).not.toBeNull();
    expect(query<HTMLElement>(window.document, "[data-box-settings]")?.parentElement).toBe(slot);
    const details = query<HTMLDetailsElement>(window.document, ".box-settings-editor")!;
    expect(details.open).toBe(false);
    const width = query<HTMLElement>(window.document, ".editor-layout")!.getBoundingClientRect().width;
    details.open = true;
    expect(query<HTMLElement>(window.document, ".editor-layout")!.getBoundingClientRect().width).toBe(width);
    await window.happyDOM.abort();
  });

  it("keeps the clicked inspector target mounted when another property commits", async () => {
    const { window } = await initializeEditor();
    const x = query<HTMLInputElement>(window.document, '[data-properties] [data-property="x"]')!;
    const opacity = query<HTMLInputElement>(window.document, '[data-properties] [data-property="opacity"]')!;
    x.value = "11";
    x.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);

    expect(opacity.isConnected).toBe(true);
    expect(window.document.querySelector('[data-properties] [data-property="opacity"]')).toBe(opacity);
    await window.happyDOM.abort();
  });

  it("keeps a newly opened draft when an earlier alert deletion returns", async () => {
    let finishDelete!: () => void;
    let deleteStarted!: () => void;
    const gate = new Promise<void>((resolve) => { finishDelete = resolve; });
    const started = new Promise<void>((resolve) => { deleteStarted = resolve; });
    const { window } = await initializeEditor(async (_path, method) => {
      if (method === "DELETE") { deleteStarted(); await gate; return new Response(null, { status: 204 }); }
      return Response.json({});
    });
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-delete]")).not.toBeNull());
    query<HTMLButtonElement>(window.document, "[data-alert-delete]")!.click();
    await started;
    query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
    const name = query<HTMLInputElement>(window.document, "[data-alert-name]")!;
    name.value = "Draft B";
    finishDelete();
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("gelöscht"));

    expect(name.value).toBe("Draft B");
    await window.happyDOM.abort();
  });

  it("does not install a conflict reload response into a different selected alert", async () => {
    let finishReload!: (response: Response) => void;
    let reloadStarted!: () => void;
    let reloadReads = 0;
    const reloadGate = new Promise<Response>((resolve) => { finishReload = resolve; });
    const started = new Promise<void>((resolve) => { reloadStarted = resolve; });
    const first = fixtureAlert();
    const second = { ...fixtureAlert(), id: 2, record_id: "second-record", name: "Second alert" };
    const { window } = await initializeEditor(async (path, method) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) {
        return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      }
      if (method === "GET" && path.endsWith("/alerts/1")) { reloadReads++; reloadStarted(); return reloadGate; }
      return Response.json({});
    }, undefined, [first, second]);
    const name = query<HTMLInputElement>(window.document, "[data-alert-name]")!;
    name.value = "Unsaved conflict draft";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(window.document.querySelector("[data-editor-conflict] button")).not.toBeNull());
    const reload = query<HTMLButtonElement>(window.document, "[data-editor-conflict] button")!;
    reload.click();
    await started;
    expect(reload.disabled).toBe(true);
    reload.click();
    expect(reloadReads).toBe(1);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-alert-open="2"]')!.click();
    finishReload(Response.json({ ...first, name: "Stale reload" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query<HTMLInputElement>(window.document, "[data-alert-name]")!.value).toBe("Second alert");
    await window.happyDOM.abort();
  });

  it("prevents duplicate alert saves in flight while keeping the selected draft editable", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted!: () => void;
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    const started = new Promise<void>((resolve) => { saveStarted = resolve; });
    const writes: string[] = [];
    const alert = fixtureAlert();
    const { window } = await initializeEditor(async (path, method, body) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) { writes.push(body ?? ""); saveStarted(); return gate; }
      return Response.json({});
    }, undefined, [alert]);
    const name = query<HTMLInputElement>(window.document, "[data-alert-name]")!;
    name.value = "Saved once";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await started;
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    name.value = "Edited while saving";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    expect(writes).toHaveLength(1);
    expect(name.value).toBe("Edited while saving");
    finishSave(Response.json({ ...alert, name: "Saved once", revision: 2 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent)
      .toContain("Weitere Änderungen sind noch ungespeichert"));
    await window.happyDOM.abort();
  });

  it("uses video duration for the preview timeline and seeks media with the playhead", async () => {
    const { window } = await initializeEditor();
    const playhead = query<HTMLElement>(window.document, "[data-timeline-playhead]")!;
    expect(playhead.getAttribute("aria-valuemax")).toBe("10000");
    playhead.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }) as unknown as Event);
    const video = query<HTMLVideoElement>(window.document, '[data-canvas] video')!;
    expect(video.currentTime).toBe(0.05);
    await window.happyDOM.abort();
  });

  it("fits a portrait canvas to both frame dimensions", async () => {
    const { window } = await initializeEditor();
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    const stage = query<HTMLElement>(window.document, "[data-canvas-stage]")!;
    expect(stage.style.width).toBe("253.125px");
    expect(stage.style.height).toBe("450px");
    await window.happyDOM.abort();
  });

  it("keeps the same video element while animating its exit", async () => {
    const { window } = await initializeEditor();
    const durationMode = query<HTMLSelectElement>(window.document, '[data-property="duration.mode"]')!;
    durationMode.value = "fixed";
    durationMode.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    const minDuration = query<HTMLInputElement>(window.document, '[data-property="duration.min_ms"]')!;
    minDuration.value = "1000";
    minDuration.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    const originalVideo = query<HTMLVideoElement>(window.document, "[data-canvas] video")!;
    originalVideo.currentTime = 2;
    await new Promise((resolve) => window.setTimeout(resolve, 650));

    expect(window.document.querySelector("[data-canvas] video") as unknown).toBe(originalVideo as unknown);
    expect(originalVideo.currentTime).toBe(2);
    await window.happyDOM.abort();
  });

  it("pauses reused preview videos when Stoppen is clicked", async () => {
    const { window } = await initializeEditor();
    const video = query<HTMLVideoElement>(window.document, "[data-canvas] video")!;
    const pause = vi.fn();
    Object.defineProperty(video, "pause", { value: pause, configurable: true });
    Object.defineProperty(video, "play", { value: () => Promise.resolve(), configurable: true });
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(query<HTMLButtonElement>(window.document, "[data-editor-play]")!.textContent).toBe("Stoppen");
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(pause).toHaveBeenCalled();
    await window.happyDOM.abort();
  });

  it("pauses preview videos when leaving the editor", async () => {
    const { window } = await initializeEditor();
    const video = query<HTMLVideoElement>(window.document, "[data-canvas] video")!;
    const pause = vi.fn();
    Object.defineProperty(video, "pause", { value: pause, configurable: true });
    Object.defineProperty(video, "play", { value: () => Promise.resolve(), configurable: true });
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    expect(pause).toHaveBeenCalled();
    await window.happyDOM.abort();
  });

  it("cancelling a tile deletion never deletes the alert open in the editor", async () => {
    const first = fixtureAlert();
    const second = { ...fixtureAlert(), id: 2, record_id: "second-record", name: "Second alert" };
    const deletes: string[] = [];
    const { window } = await initializeEditor(async (path, method) => {
      if (method === "DELETE") deletes.push(path);
      return Response.json({});
    }, undefined, [first, second]);
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    Object.defineProperty(window, "confirm", { value: confirm, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-alert-delete="2"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(deletes).toEqual([]);
    await window.happyDOM.abort();
  });

  it("prevents repeated overview duplication while the first request is pending", async () => {
    let finishDuplicate!: (response: Response) => void;
    const pendingDuplicate = new Promise<Response>((resolve) => { finishDuplicate = resolve; });
    let duplicateRequests = 0;
    const { window } = await initializeEditor((path, method) => {
      if (method === "POST" && path.endsWith("/alerts")) { duplicateRequests++; return pendingDuplicate; }
      return Response.json({});
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const duplicate = query<HTMLButtonElement>(window.document, ".alert-tile [data-alert-duplicate]")!;
    duplicate.click();
    await vi.waitFor(() => expect(duplicate.disabled).toBe(true));
    duplicate.click();
    expect(duplicateRequests).toBe(1);
    finishDuplicate(Response.json({ ...fixtureAlert(), id: 2, record_id: "duplicate-record", name: "Fixture alert Kopie" }));
    await vi.waitFor(() => expect(window.document.querySelectorAll(".alert-tile")).toHaveLength(2));
    await window.happyDOM.abort();
  });

  it("restarts a looped preview at zero and stops the previous cycle audio", async () => {
    const alert = fixtureAlert();
    alert.doc.sound_media_id = 4;
    const { window } = await initializeEditor(() => Response.json({}), undefined, [alert]);
    const timers: Array<{ callback: TimerHandler; delay: number }> = [];
    Object.defineProperty(window, "setTimeout", { configurable: true, value: (callback: TimerHandler, delay = 0) => {
      timers.push({ callback, delay }); return timers.length;
    } });
    Object.defineProperty(window, "clearTimeout", { configurable: true, value: vi.fn() });
    const playAudio = vi.fn(() => Promise.resolve());
    const pauseAudio = vi.fn();
    Object.defineProperty(window.HTMLAudioElement.prototype, "play", { value: playAudio, configurable: true });
    Object.defineProperty(window.HTMLAudioElement.prototype, "pause", { value: pauseAudio, configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "play", { value: () => Promise.resolve(), configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "pause", { value: vi.fn(), configurable: true });
    query<HTMLElement>(window.document, "[data-timeline-playhead]")!.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "End", bubbles: true }) as unknown as Event);
    query<HTMLInputElement>(window.document, "[data-preview-loop]")!.checked = true;
    query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(playAudio).toHaveBeenCalledTimes(1);
    expect(timers[1]?.delay).toBeGreaterThan(0);
    expect(query<HTMLElement>(window.document, "[data-timeline-playhead]")!.getAttribute("aria-valuenow")).toBe("0");
    (timers[1]!.callback as () => void)();
    expect(playAudio).toHaveBeenCalledTimes(2);
    expect(pauseAudio).toHaveBeenCalledTimes(1);
    expect(query<HTMLElement>(window.document, "[data-timeline-playhead]")!.getAttribute("aria-valuenow")).toBe("0");
    await window.happyDOM.abort();
  });

  it("stops looped preview audio when switching to another settings section", async () => {
    const alert = fixtureAlert();
    alert.doc.sound_media_id = 4;
    const { window } = await initializeEditor(() => Response.json({}), undefined, [alert]);
    const pause = vi.fn();
    Object.defineProperty(window.HTMLAudioElement.prototype, "play", { value: () => Promise.resolve(), configurable: true });
    Object.defineProperty(window.HTMLAudioElement.prototype, "pause", { value: pause, configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "play", { value: () => Promise.resolve(), configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "pause", { value: vi.fn(), configurable: true });
    query<HTMLInputElement>(window.document, "[data-preview-loop]")!.checked = true;
    query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:section", { detail: { panel: "rules" } }));
    expect(pause).toHaveBeenCalled();
    expect(query<HTMLElement>(window.document, "[data-editor-workspace]")!.hidden).toBe(true);
    await window.happyDOM.abort();
  });

  it("keeps the newest rule references without rebuilding the overview tiles", async () => {
    let releaseOld!: (response: Response) => void;
    let releaseNew!: (response: Response) => void;
    const oldRules = new Promise<Response>((resolve) => { releaseOld = resolve; });
    const newRules = new Promise<Response>((resolve) => { releaseNew = resolve; });
    let ruleReads = 0;
    const { window } = await initializeEditor((path) => {
      if (path.endsWith("/rules")) {
        ruleReads++;
        if (ruleReads === 1) return Response.json({ rules: [] });
        return ruleReads === 2 ? oldRules : newRules;
      }
      return Response.json({});
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const tile = query<HTMLElement>(window.document, ".alert-tile")!;
    const usage = query<HTMLElement>(window.document, ".alert-used-by")!;
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:rules-changed"));
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:rules-changed"));
    releaseNew(Response.json({ rules: [{ name: "Neue Regel", always_actions: [{ type: "alert", alert_id: 1 }], choices: [] }] }));
    await vi.waitFor(() => expect(usage.textContent).toContain("Neue Regel"));
    releaseOld(Response.json({ rules: [{ name: "Veraltete Regel", always_actions: [{ type: "alert", alert_id: 1 }], choices: [] }] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query<HTMLElement>(window.document, ".alert-tile")).toBe(tile);
    expect(usage.textContent).toContain("Neue Regel");
    await window.happyDOM.abort();
  });

  it("ignores an older composition media refresh that finishes last", async () => {
    let finishOld!: (response: Response) => void;
    let finishNew!: (response: Response) => void;
    const oldMedia = new Promise<Response>((resolve) => { finishOld = resolve; });
    const newMedia = new Promise<Response>((resolve) => { finishNew = resolve; });
    const { window } = await initializeEditor(() => Response.json({}), undefined, [fixtureAlert()], (request) => {
      if (request === 1) return Response.json({ media: [
        { id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/clip", used_by: [] }
      ] });
      return request === 2 ? oldMedia : newMedia;
    });
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:media-changed"));
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:media-changed"));
    finishNew(Response.json({ media: [
      { id: 3, kind: "video", name: "Newest Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/new", used_by: [] }
    ] }));
    await vi.waitFor(() => expect(query<HTMLSelectElement>(window.document, '[data-property="media_id"]')?.selectedOptions[0]?.textContent)
      .toBe("Newest Clip"));
    finishOld(Response.json({ media: [
      { id: 3, kind: "video", name: "Old Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/old", used_by: [] }
    ] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query<HTMLSelectElement>(window.document, '[data-property="media_id"]')?.selectedOptions[0]?.textContent).toBe("Newest Clip");
    await window.happyDOM.abort();
  });

  it("re-renders visible alert tiles when the shared Alert-Box format changes", async () => {
    const { window } = await initializeEditor();
    Object.defineProperty(window, "innerWidth", { value: 360, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get() {
      return (this as HTMLElement).classList.contains("alert-preview") ? 360 : 0;
    } });
    Object.defineProperty(window.HTMLElement.prototype, "clientHeight", { configurable: true, get() {
      return (this as HTMLElement).classList.contains("alert-preview") ? 203 : 0;
    } });
    Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value() {
      return (this as HTMLElement).classList.contains("alert-preview")
        ? { x: 0, y: 0, left: 0, top: 0, right: 360, bottom: 203, width: 360, height: 203, toJSON: () => ({}) }
        : { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
    } });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const canvas = query<HTMLElement>(window.document, ".alert-tile .alert-preview-canvas")!;
    const initialTransform = canvas.style.transform;
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    expect(query<HTMLElement>(window.document, "[data-obs-size]")!.textContent).toBe("1080 × 1920 px");
    expect(query<HTMLElement>(window.document, ".alert-tile .alert-preview-canvas")).toBe(canvas);
    expect(canvas.style.width).toBe("1080px");
    expect(canvas.style.height).toBe("1920px");
    expect(canvas.style.transform).not.toBe(initialTransform);
    await window.happyDOM.abort();
  });

  it("shows configuration conflict recovery beside the Alert-Box when saving from the overview", async () => {
    const { window } = await initializeEditor(() => Response.json({}), (method) => method === "PUT"
      ? Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 })
      : Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 2 }));
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));
    expect(window.document.querySelector("[data-box-conflict-overview] button")?.textContent).toContain("Neu laden");
    await window.happyDOM.abort();
  });

  it("keeps an Alert-Box conflict beside the shared controls after opening an alert", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted = false;
    const pendingSave = new Promise<Response>((resolve) => { finishSave = resolve; });
    const { window } = await initializeEditor(() => Response.json({}), (method) => {
      if (method === "PUT") { saveStarted = true; return pendingSave; }
      return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 });
    });
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(saveStarted).toBe(true));
    query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
    expect(query<HTMLElement>(window.document, "[data-editor-workspace]")!.hidden).toBe(false);
    finishSave(Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 }));
    const conflict = query<HTMLElement>(window.document, "[data-box-conflict-overview]")!;
    await vi.waitFor(() => expect(conflict.hidden).toBe(false));
    expect(conflict.closest("[data-box-settings]")).not.toBeNull();
    expect(query<HTMLDetailsElement>(window.document, ".box-settings-editor")!.open).toBe(true);
    await window.happyDOM.abort();
  });

  it("does not apply a configuration reload after a newer canvas draft is made", async () => {
    let configGets = 0;
    let finishReload!: (response: Response) => void;
    const pendingReload = new Promise<Response>((resolve) => { finishReload = resolve; });
    const { window } = await initializeEditor(() => Response.json({}), (method) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      configGets++;
      return configGets === 1 ? Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 }) : pendingReload;
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(window.document.querySelector("[data-box-conflict-overview] button")).not.toBeNull());
    const reload = query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")!;
    reload.click();
    expect(reload.disabled).toBe(true);
    reload.click();
    expect(configGets).toBe(2);
    preset.value = "4:1";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    finishReload(Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(preset.value).toBe("4:1");
    expect(query<HTMLElement>(window.document, "[data-obs-size]")!.textContent).toBe("1600 × 400 px");
    await window.happyDOM.abort();
  });

  it("preserves avatar and circle dimensions when dragging to move them", async () => {
    const starter = STARTER_COMPOSITIONS[0]!.doc;
    for (const scenario of [
      { id: "drag-avatar", original: { x: 20, y: 20, w: 30, h: 12 }, layer: "avatar" },
      { id: "drag-circle", original: { x: 55, y: 30, w: 28, h: 14 }, layer: "circle" }
    ] as const) {
      const alert = fixtureAlert();
      const layer = structuredClone(starter.layers.find((candidate) => candidate.type ===
        (scenario.layer === "avatar" ? "avatar" : "shape"))!);
      Object.assign(layer, { id: scenario.id, ...scenario.original });
      if (layer.type === "shape") layer.shape = "circle";
      alert.doc.layers.push(layer);
      let savedDoc: AlertDocument | undefined;
      const { window } = await initializeEditor(async (_path, method, body) => {
        if (method === "PUT" && body) savedDoc = (JSON.parse(body) as { doc: AlertDocument }).doc;
        return Response.json({ ...alert, doc: savedDoc ?? alert.doc, revision: 2 });
      }, undefined, [alert]);
      const move = (target: HTMLElement, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number) => {
        const event = new window.Event(type, { bubbles: true }) as unknown as Event;
        Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y },
          shiftKey: { value: false }, altKey: { value: false } });
        target.dispatchEvent(event);
      };
      move(query<HTMLElement>(window.document, `[data-canvas] [data-layer-id="${scenario.id}"]`)!, "pointerdown", 100, 100);
      const stage = query<HTMLElement>(window.document, "[data-canvas-stage]")!;
      move(stage, "pointermove", 140, 120); move(stage, "pointerup", 140, 120);
      window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
      await vi.waitFor(() => expect(savedDoc).toBeDefined());
      const saved = savedDoc!.layers.find((candidate) => candidate.id === scenario.id)!;
      expect(saved.x).toBeCloseTo(scenario.original.x + 5, 2);
      expect(saved).toMatchObject({ w: scenario.original.w, h: scenario.original.h });
      await window.happyDOM.abort();
    }
  }, 15_000);

  it("loads a video preview frame only after its alert tile becomes visible", async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    let observedPreview: Element | undefined;
    vi.stubGlobal("IntersectionObserver", class {
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
      constructor(callback: IntersectionObserverCallback) { observerCallback = callback; }
      observe(target: Element): void { observedPreview = target; }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] { return []; }
    });
    const { window } = await initializeEditor();
    keepTilePreviewsOffscreen(window);
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    expect(observedPreview).toBeDefined();
    expect(window.document.querySelector(".alert-tile .alert-preview-canvas video")).toBeNull();
    observerCallback!([{ target: observedPreview!, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver);
    const video = query<HTMLVideoElement>(window.document, ".alert-tile .alert-preview-canvas video")!;
    expect(video.preload).toBe("metadata");
    Object.defineProperty(video, "duration", { value: 10, configurable: true });
    video.dispatchEvent(new window.Event("loadedmetadata") as unknown as Event);
    expect(video.currentTime).toBeCloseTo(0.05, 2);
    await window.happyDOM.abort();
  });

  it("re-enables both alert actions after a successful duplicate rebuilds the list", async () => {
    const alert = fixtureAlert();
    const { window } = await initializeEditor((path, method, body) => {
      if (path === "/api/c/1234/alerts" && method === "POST" && body) {
        const submitted = JSON.parse(body) as { name: string; doc: AlertDocument };
        return Response.json({ id: 2, record_id: "copy-record", revision: 1, ...submitted }, { status: 201 });
      }
      return Response.json({});
    }, undefined, [alert]);
    query<HTMLButtonElement>(window.document, '[data-alert-duplicate="1"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-alert-id="2"]')).not.toBeNull());
    expect(query<HTMLButtonElement>(window.document, '[data-alert-delete="1"]')!.disabled).toBe(false);
    expect(query<HTMLButtonElement>(window.document, '[data-alert-duplicate="1"]')!.disabled).toBe(false);
    await window.happyDOM.abort();
  });

  it("clears both alert action states after a failed delete request", async () => {
    let finishDelete!: (response: Response) => void;
    let deleteStarted = false;
    const pendingDelete = new Promise<Response>((resolve) => { finishDelete = resolve; });
    const { window } = await initializeEditor((path, method) => {
      if (path.endsWith("/alerts/1") && method === "DELETE") { deleteStarted = true; return pendingDelete; }
      return Response.json({});
    });
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, '[data-alert-delete="1"]')!.click();
    await vi.waitFor(() => expect(deleteStarted).toBe(true));
    const duplicate = query<HTMLButtonElement>(window.document, '[data-alert-duplicate="1"]')!;
    const remove = query<HTMLButtonElement>(window.document, '[data-alert-delete="1"]')!;
    expect(duplicate.disabled).toBe(true);
    expect(remove.disabled).toBe(true);
    finishDelete(Response.json({ error: "delete_failed" }, { status: 500 }));
    await vi.waitFor(() => expect(remove.disabled).toBe(false));
    expect(duplicate.disabled).toBe(false);
    await window.happyDOM.abort();
  });

  it("invalidates an offscreen tile preview and observes it again after a format change", async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    let observedPreview: Element | undefined;
    let observeCalls = 0;
    vi.stubGlobal("IntersectionObserver", class {
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
      constructor(callback: IntersectionObserverCallback) { observerCallback = callback; }
      observe(target: Element): void { observedPreview = target; observeCalls++; }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] { return []; }
    });
    const { window } = await initializeEditor();
    keepTilePreviewsOffscreen(window);
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const preview = observedPreview as HTMLElement;
    observerCallback!([{ target: preview, isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
    observerCallback!([{ target: observedPreview as HTMLElement, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver);
    const canvas = query<HTMLElement>(window.document, ".alert-tile .alert-preview-canvas")!;
    expect(canvas.style.width).toBe("1920px");
    const previousObservations = observeCalls;
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    expect(canvas.children).toHaveLength(0);
    expect(observeCalls).toBeGreaterThan(previousObservations);
    observerCallback!([{ target: observedPreview as HTMLElement, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver);
    expect(canvas.style.width).toBe("1080px");
    expect(canvas.style.height).toBe("1920px");
    await window.happyDOM.abort();
  });

  it("shows server validation paths and marks their layer", async () => {
    const { window } = await initializeEditor(async (path, method) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) return new Response(JSON.stringify({
        error: "validation_failed", fields: [{ field: "layers.0.exit.duration_ms", code: "range" }]
      }), { status: 400, headers: { "content-type": "application/json" } });
      return Response.json({});
    });
    const x = query<HTMLInputElement>(window.document, '[data-property="x"]')!;
    x.value = "12";
    x.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    expect(query<HTMLButtonElement>(window.document, "[data-page-save]")?.dataset.editorDirty).toBe("true");
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent)
      .toContain("markierte Ebene"));

    expect(window.document.querySelector('[data-canvas] [data-layer-id="clip"]')?.classList.contains("is-invalid"),
      window.document.querySelector("[data-toast]")?.textContent ?? "missing layer")
      .toBe(true);
    await window.happyDOM.abort();
  });

  it("marks the layer named by a bracketed server validation path", async () => {
    const { window } = await initializeEditor(async (path, method) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) return new Response(JSON.stringify({
        error: "validation_failed", fields: [{ field: "layers[0].enter.duration_ms", code: "range" }]
      }), { status: 400, headers: { "content-type": "application/json" } });
      return Response.json({});
    });
    const x = query<HTMLInputElement>(window.document, '[data-property="x"]')!;
    x.value = "12";
    x.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("duration_ms"));
    expect(window.document.querySelector('[data-canvas] [data-layer-id="clip"]')?.classList.contains("is-invalid")).toBe(true);
    await window.happyDOM.abort();
  });

  it("shows the server field and error when validation identifies no layer", async () => {
    const { window } = await initializeEditor(async (path, method) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) return new Response(JSON.stringify({
        error: "validation_failed", fields: [{ field: "duration.min_ms", code: "range" }]
      }), { status: 400, headers: { "content-type": "application/json" } });
      return Response.json({});
    });
    const x = query<HTMLInputElement>(window.document, '[data-property="x"]')!;
    x.value = "12";
    x.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("duration.min_ms"));
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("range");
    expect(window.document.querySelector("[data-canvas] .is-invalid")).toBeNull();
    await window.happyDOM.abort();
  });

  it("carries block terms with a reloaded settings revision", async () => {
    let reload = false;
    const { window } = await initializeEditor(() => Response.json({}), (method) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      if (reload) return Response.json({ config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } },
        block_terms: ["remote-term"], revision: 2 });
      return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } },
        block_terms: ["baseline-term"], revision: 1 });
    });
    let revisionDetail: { block_terms?: string[] } | null = null;
    window.document.addEventListener("alertwerk:config-revision", (event) => {
      revisionDetail = (event as unknown as CustomEvent<{ block_terms?: string[] }>).detail;
    });
    const preset = query<HTMLSelectElement>(window.document, "[data-box-preset]")!;
    preset.value = "9:16";
    preset.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-alerts"));
    await vi.waitFor(() => expect(window.document.querySelector("[data-box-conflict-overview] button")).not.toBeNull());
    reload = true;
    query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")!.click();
    await vi.waitFor(() => expect(revisionDetail?.block_terms).toEqual(["remote-term"]));
    await window.happyDOM.abort();
  });
});
