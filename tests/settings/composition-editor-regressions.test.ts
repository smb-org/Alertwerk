import { afterEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { initCompositionEditor } from "../../src/composition-editor";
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
  configResponse?: (method: string) => Promise<Response> | Response) {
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
  const alert = fixtureAlert();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    if (url.pathname.endsWith("/alerts") && method === "GET") return Response.json({ alerts: [alert] });
    if (url.pathname.endsWith("/media") && method === "GET") return Response.json({ media: [
      { id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000,
        url: "/media/clip", used_by: [] }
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
  await vi.waitFor(() => expect(window.document.querySelector('[data-layer-list] [data-layer-id="clip"]'),
    window.document.querySelector("[data-editor-notice]")?.textContent).not.toBeNull());
  return { window };
}

describe("composition editor regression behavior", () => {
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
    query<HTMLButtonElement>(window.document, "[data-alert-delete]")!.click();
    await started;
    query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
    const name = query<HTMLInputElement>(window.document, "[data-alert-name]")!;
    name.value = "Draft B";
    finishDelete();
    await vi.waitFor(() => expect(window.document.querySelector("[data-editor-notice]")?.textContent).toContain("gelöscht"));

    expect(name.value).toBe("Draft B");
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

    expect(window.document.querySelector("[data-canvas] video")).toBe(originalVideo);
    expect(originalVideo.currentTime).toBe(2);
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
    await vi.waitFor(() => expect(window.document.querySelector("[data-editor-notice]")?.textContent)
      .toContain("layers.0.exit.duration_ms"));

    expect(window.document.querySelector('[data-canvas] [data-layer-id="clip"]')?.classList.contains("is-invalid"))
      .toBe(true);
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
    await vi.waitFor(() => expect(window.document.querySelector("[data-editor-conflict] button")).not.toBeNull());
    reload = true;
    query<HTMLButtonElement>(window.document, "[data-editor-conflict] button")!.click();
    await vi.waitFor(() => expect(revisionDetail?.block_terms).toEqual(["remote-term"]));
    await window.happyDOM.abort();
  });
});
