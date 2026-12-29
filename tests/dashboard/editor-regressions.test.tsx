import { afterEach, describe, expect, it, vi } from "vitest";
import { releasePendingAbortableGates, waitForAbortableGate } from "../abort-aware-gate";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { compositionLayerIndexFromErrorPath, fitCanvasPreview, uniqueAlertCopyName } from "../../src/composition-editor-utils";
import { STARTER_COMPOSITIONS } from "../../src/composition-presets";
import { AlertsSection } from "../../src/dashboard/editor/AlertsSection";
import baseStyles from "../../src/dashboard/styles/app.css?inline";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { clearToast } from "../../src/dashboard/shell/toast";
import { keys } from "../../src/dashboard/data/keys";
import { EFFECT_CATALOGUE } from "../../src/shared/effects";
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

afterEach(() => {
  cleanup();
  releasePendingAbortableGates();
  vi.unstubAllGlobals();
  clearToast();
});

function EditorRegressionShell({ active, initialSection = "alerts" }: { active: boolean; initialSection?: "alerts" | "scene" | "rules" }) {
  const [activeSection, setActiveSection] = useState<"alerts" | "scene" | "rules" | "media">(initialSection);
  const [mediaDetour, setMediaDetour] = useState(false);
  return <>
    <nav role="tablist" aria-label="Einstellungsbereiche">
      <button type="button" role="tab" data-section="alerts" aria-selected={activeSection === "alerts"}
        onClick={() => setActiveSection("alerts")}>Alerts</button>
      <button type="button" role="tab" data-section="scene" aria-selected={activeSection === "scene"}
        onClick={() => setActiveSection("scene")}>Szene</button>
      <button type="button" role="tab" data-section="rules" aria-selected={activeSection === "rules"}
        onClick={() => setActiveSection("rules")}>Regeln</button>
    </nav>
    <AlertsSection channelId="1234" active={active} editorActive={active && activeSection === "alerts"}
      activeSection={activeSection === "rules" || activeSection === "media" ? "inactive" : activeSection}
      onOpenScene={() => setActiveSection("scene")} onOpenAlerts={() => setActiveSection("alerts")}
      onOpenMedia={() => { setMediaDetour(true); setActiveSection("media"); }}
      resumeDraft={mediaDetour} onDraftResumed={() => setMediaDetour(false)} />
    <SaveBar activeSection={activeSection} />
  </>;
}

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

function followWaveAlert(): AlertRow {
  const alert = fixtureAlert();
  alert.name = "Follow-Welle";
  alert.doc.layers.push({
    id: "count", name: "Follower", type: "text", x: 10, y: 55, w: 80, h: 20, z: 2, opacity: 1,
    states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
    exit: { type: "none", delay_ms: 0, duration_ms: 0 }, text: "{count} neue Follower von {name}|{unknown}",
    role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff",
    stroke: null, shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null
  });
  return alert;
}

/** Bestätigt den Löschdialog, sobald die Verwendung geladen ist. */
async function confirmDelete(window: Window): Promise<void> {
  const button = () => window.document.querySelector("[data-alert-delete-confirm]") as unknown as HTMLButtonElement | null;
  await vi.waitFor(() => expect(button()?.disabled).toBe(false));
  button()!.click();
}

async function initializeEditor(respond: (path: string, method: string, body?: string,
  signal?: AbortSignal | null) => Promise<Response> | Response = () => Response.json({}),
  configResponse?: (method: string, body?: string, signal?: AbortSignal | null) => Promise<Response> | Response,
  alerts: AlertRow[] = [fixtureAlert()],
  mediaResponse?: (request: number, signal?: AbortSignal | null) => Promise<Response> | Response,
  options: { waitForRules?: boolean; skipInitialOpen?: boolean; initialSection?: "alerts" | "scene" | "rules" } = {}) {
  const window = new Window({ url: "https://alertwerk.test/settings/1234" });
  const style = window.document.createElement("style");
  style.textContent = baseStyles;
  window.document.head.append(style);
  window.document.body.dataset.activeSection = options.initialSection ?? "alerts";
  Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
  Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
  Object.defineProperty(window.HTMLElement.prototype, "click", { configurable: true, value(this: HTMLElement) {
    act(() => { fireEvent.click(this); });
  } });
  const originalDispatch = window.EventTarget.prototype.dispatchEvent;
  Object.defineProperty(window.EventTarget.prototype, "dispatchEvent", { configurable: true, value(this: EventTarget, event: Event) {
    let result = false;
    act(() => { result = originalDispatch.call(this, event as unknown as Parameters<typeof originalDispatch>[0]); });
    return result;
  } });
  const container = window.document.createElement("div");
  window.document.body.append(container);
  let mediaRequest = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    if (url.pathname.endsWith("/alerts") && method === "GET") return Response.json({ alerts });
    if (url.pathname.endsWith("/media") && method === "GET" && mediaResponse) return mediaResponse(++mediaRequest, init.signal);
    if (url.pathname.endsWith("/media") && method === "GET") return Response.json({ media: [
      { id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000,
        url: "/media/clip", used_by: [] },
      { id: 4, kind: "audio", name: "Sound", mime: "audio/ogg", bytes: 1, duration_ms: 1_000,
        url: "/media/sound", used_by: [] }
    ] });
    if (url.pathname.endsWith("/config")) return configResponse
      ? configResponse(method, init.body ? String(init.body) : undefined, init.signal) : Response.json({
      config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: ["baseline-term"], revision: 1
    });
    if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
    if (url.pathname.endsWith("/usage")) {
      const used = alerts.find((alert) => url.pathname.endsWith(`/alerts/${String(alert.id)}/usage`))!;
      return Response.json({ alert: { id: used.id, revision: used.revision, record_id: used.record_id }, rules: [], events: [] });
    }
    return respond(url.pathname, method, init.body ? String(init.body) : undefined, init.signal);
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  const tree = (active = true) => <QueryClientProvider client={client}>
    <Toasts />
    <EditorRegressionShell active={active} initialSection={options.initialSection} />
  </QueryClientProvider>;
  const rendered = render(tree(), { container: container as unknown as HTMLElement });
  const rectangle = (width: number, height: number): DOMRect => ({
    x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height,
    toJSON: () => ({})
  }) as DOMRect;
  for (const selector of [".canvas-frame", "[data-canvas-stage]", "[data-canvas]"]) {
    Object.defineProperty(window.document.querySelector(selector), "getBoundingClientRect", {
      value: () => rectangle(800, 450), configurable: true
    });
  }
  const stageArea = window.document.querySelector(".canvas-stage-area") as unknown as HTMLElement;
  Object.defineProperty(stageArea, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(stageArea, "clientHeight", { value: 498, configurable: true });
  stageArea.style.padding = "24px";
  const stage = window.document.querySelector("[data-canvas-stage]") as unknown as HTMLElement;
  Object.defineProperty(stage, "offsetHeight", { get: () => Number.parseFloat(stage.style.height) || 450, configurable: true });
  if (options.waitForRules) {
    await vi.waitFor(() => expect(client.getQueryData<{ rules?: unknown[] }>(keys.rules("1234"))?.rules).toBeDefined());
  }
  await vi.waitFor(() => expect(window.document.querySelector("[data-alert-open]")).not.toBeNull());
  if (!options.skipInitialOpen) query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
  await vi.waitFor(() => expect(window.document.querySelector('[data-layer-list] [data-layer-id="clip"]')).not.toBeNull());
  return { window, client, leaveEditor: () => rendered.rerender(tree(false)), returnToAlerts: () => rendered.rerender(tree()) };
}

function save(window: Window): void {
  const button = query<HTMLButtonElement>(window.document, "[data-page-save]");
  act(() => button?.click());
}

function changeValue<T extends HTMLInputElement | HTMLSelectElement>(window: Window, selector: string, value: string): T {
  const element = query<T>(window.document, selector)!;
  act(() => { fireEvent.input(element, { target: { value } }); fireEvent.change(element, { target: { value } }); });
  return element;
}

describe("composition editor regression behavior", () => {
  it("shows German effect names and direction options while preserving the English effect keys", async () => {
    expect(EFFECT_CATALOGUE.text.shiny.label).toBe("Glanz");
    expect(EFFECT_CATALOGUE.shape.aurora.label).toBe("Polarlicht");
    const { window } = await initializeEditor();
    query<HTMLElement>(window.document, ".layer-add-menu summary")!.click();
    query<HTMLButtonElement>(window.document, '[data-add-layer="text"]')!.click();
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, '[data-layer-list] .layer-row.is-selected')?.textContent).toContain("Text"));

    const textEffect = changeValue<HTMLSelectElement>(window, '[data-properties] [data-property="fx.type"]', "shiny");
    expect(textEffect.value).toBe("shiny");
    expect([...textEffect.options].map((option) => option.textContent?.trim())).toEqual([
      "Kein Effekt", "Glanz", "Buchstaben einblenden", "Entschlüsseln", "Welle"
    ]);
    const direction = query<HTMLSelectElement>(window.document, '[data-properties] [data-property="fx.direction"]')!;
    expect([...direction.options].map((option) => option.textContent?.trim())).toEqual(["Vorwärts", "Rückwärts"]);
    const preset = query<HTMLSelectElement>(window.document, "[data-editor-preset]")!;
    expect(preset.querySelector('[value="titelglanz"]')?.textContent?.trim()).toBe("Titelglanz");
    expect(preset.querySelector('[value="polarlicht"]')?.textContent?.trim()).toBe("Polarlicht");
    expect(preset.querySelector('[value="buchstabenfolge"]')?.textContent?.trim()).toBe("Buchstabenfolge");
    expect(preset.querySelector('[value="terminal"]')?.textContent?.trim()).toBe("Terminal");
    expect(preset.querySelector('[value="welle"]')?.textContent?.trim()).toBe("Welle");
    expect(preset.querySelector('[value="sternenstaub"]')?.textContent?.trim()).toBe("Sternenstaub");

    changeValue<HTMLSelectElement>(window, "[data-editor-preset]", "titelglanz");
    query<HTMLButtonElement>(window.document, "[data-preset-insert]")!.click();
    expect(window.document.querySelector("[data-toast]")?.textContent).toBe("Titelglanz auf „Text“ angewendet.");

    query<HTMLElement>(window.document, ".layer-add-menu summary")!.click();
    query<HTMLButtonElement>(window.document, '[data-add-layer="shape"]')!.click();
    const shapeEffect = changeValue<HTMLSelectElement>(window, '[data-properties] [data-property="fx.type"]', "aurora");
    expect(shapeEffect.value).toBe("aurora");
    expect([...shapeEffect.options].map((option) => option.textContent?.trim())).toEqual(["Kein Effekt", "Polarlicht", "Partikel"]);
    await window.happyDOM.abort();
  });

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

  it("shows example count and name values when a count layer previews as Resub", async () => {
    const { window } = await initializeEditor(() => Response.json({}), undefined, [followWaveAlert()]);
    changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.subscription.message");

    expect(query<HTMLElement>(window.document, '[data-canvas-stage] [data-layer-id="count"] span')?.textContent)
      .toBe("12 neue Follower von Mara|");
    await window.happyDOM.abort();
  });

  it("opens a Follow-Welle alert with Follow-Welle selected and event-specific chips", async () => {
    const { window } = await initializeEditor(() => Response.json({}), undefined, [followWaveAlert()]);
    const previewType = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;

    expect(previewType.value).toBe("alertwerk.follow_wave");
    expect(previewType.querySelector('option[value="alertwerk.follow_wave"]')?.textContent).toBe("Follow-Welle");
    query<HTMLButtonElement>(window.document, "[data-alert-text-edit]")!.click();
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, '[data-editor-panel="layer"] [data-placeholder]')).not.toBeNull());
    const chips = [...(query<HTMLElement>(window.document, '[data-editor-panel="layer"]')?.querySelectorAll<HTMLElement>("[data-placeholder]") ?? [])]
      .map((chip) => `{${chip.dataset.placeholder!}}`);
    expect(chips).toContain("{count}");
    expect(chips).not.toContain("{name}");
    await window.happyDOM.abort();
  });

  it("uses the first matching rule event type as the editor's initial preview", async () => {
    const rules = [
      { event_type: "channel.subscription.message", name: "Resub", always_actions: [{ type: "alert", alert_id: 1 }] },
      { event_type: "channel.follow", name: "Follow", always_actions: [{ type: "alert", alert_id: 1 }] }
    ];
    const { window } = await initializeEditor((path) => path.endsWith("/rules")
      ? Response.json({ rules }) : Response.json({}), undefined, [followWaveAlert()], undefined, { waitForRules: true });

    expect(query<HTMLSelectElement>(window.document, "[data-preview-type]")?.value).toBe("channel.subscription.message");
    await window.happyDOM.abort();
  });

  it("maps a combined Sub rule to a concrete composition preview and test event", async () => {
    const rules = [{ event_type: "alertwerk.sub", name: "Sub", always_actions: [{ type: "alert", alert_id: 1 }] }];
    const testEvents: string[] = [];
    const { window, client } = await initializeEditor((path, method, body) => {
      if (path.endsWith("/rules")) return Response.json({ rules });
      if (path.endsWith("/test") && method === "POST") {
        testEvents.push((JSON.parse(body ?? "{}") as { type: string }).type);
      }
      return Response.json({});
    }, undefined, [fixtureAlert()], undefined, { waitForRules: true, skipInitialOpen: true });

    expect(client.getQueryData<{ rules?: Array<{ event_type?: string }> }>(keys.rules("1234"))?.rules?.[0]?.event_type)
      .toBe("alertwerk.sub");
    query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
    const previewType = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;
    expect(previewType.value).toBe("channel.subscribe");
    query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
    await vi.waitFor(() => expect(testEvents).toEqual(["channel.subscribe"]));
    await window.happyDOM.abort();
  });

  it("maps a renewal-specific combined Sub rule to a renewal preview and test event", async () => {
    const rules = [{ event_type: "alertwerk.sub", name: "Sub",
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] },
      always_actions: [{ type: "alert", alert_id: 1 }] }];
    const testEvents: string[] = [];
    const { window } = await initializeEditor((path, method, body) => {
      if (path.endsWith("/rules")) return Response.json({ rules });
      if (path.endsWith("/test") && method === "POST") {
        testEvents.push((JSON.parse(body ?? "{}") as { type: string }).type);
      }
      return Response.json({});
    }, undefined, [fixtureAlert()], undefined, { waitForRules: true, skipInitialOpen: true });

    query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
    const previewType = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;
    expect(previewType.value).toBe("channel.subscription.message");
    query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
    await vi.waitFor(() => expect(testEvents).toEqual(["channel.subscription.message"]));
    await window.happyDOM.abort();
  });

  it("opens an alert immediately and updates its preview when rules load", async () => {
    const rules = [{ event_type: "channel.subscription.message", name: "Resub",
      always_actions: [{ type: "alert", alert_id: 1 }] }];
    let releaseRules: (() => void) | undefined;
    let rulesStarted: (() => void) | undefined;
    const rulesStartedPromise = new Promise<void>((resolve) => { rulesStarted = resolve; });
    const pendingRules = new Promise<Response>((resolve) => {
      releaseRules = () => resolve(Response.json({ rules }));
    });
    const { window } = await initializeEditor((path) => {
      if (path.endsWith("/rules")) { rulesStarted?.(); return pendingRules; }
      return Response.json({});
    }, undefined, [followWaveAlert()]);

    try {
      await rulesStartedPromise;
      const workspace = query<HTMLElement>(window.document, "[data-editor-workspace]")!;
      const previewType = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;
      expect(workspace.hidden).toBe(false);
      expect(previewType.value).toBe("alertwerk.follow_wave");
      releaseRules?.();
      await vi.waitFor(() => expect(previewType.value).toBe("channel.subscription.message"));
      expect(query<HTMLSelectElement>(window.document, "[data-preview-type]")).toBe(previewType);
    } finally {
      releaseRules?.();
      await window.happyDOM.abort();
    }
  });

  it("keeps the Sub starter preview selected when rules finish loading", async () => {
    let releaseRules: (() => void) | undefined;
    let rulesStarted: (() => void) | undefined;
    const rulesStartedPromise = new Promise<void>((resolve) => { rulesStarted = resolve; });
    const pendingRules = new Promise<Response>((resolve) => {
      releaseRules = () => resolve(Response.json({ rules: [{ event_type: "channel.subscription.message", name: "Resub",
        always_actions: [{ type: "alert", alert_id: 1 }] }] }));
    });
    const testEvents: string[] = [];
    const { window, client } = await initializeEditor((path, method, body) => {
      if (path.endsWith("/rules")) { rulesStarted?.(); return pendingRules; }
      if (path.endsWith("/test") && method === "POST") testEvents.push((JSON.parse(body ?? "{}") as { type: string }).type);
      return Response.json({});
    }, undefined, [followWaveAlert()]);

    try {
      await rulesStartedPromise;
      changeValue<HTMLSelectElement>(window, "[data-starter-composition]", "sub");
      query<HTMLButtonElement>(window.document, "[data-starter-import]")!.click();
      const previewType = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;
      expect(previewType.value).toBe("channel.subscribe");
      query<HTMLButtonElement>(window.document, "[data-alert-text-edit]")!.click();
      await vi.waitFor(() => expect(query<HTMLElement>(window.document, '[data-editor-panel="layer"] [data-placeholder]')).not.toBeNull());
      expect(query<HTMLButtonElement>(window.document, '[data-editor-panel="layer"] [data-placeholder="duration_months"]')).not.toBeNull();
      expect(query<HTMLButtonElement>(window.document, '[data-editor-panel="layer"] [data-placeholder="months"]')).not.toBeNull();
      expect(query<HTMLButtonElement>(window.document, '[data-editor-panel="layer"] [data-placeholder="streak"]')).toBeNull();

      releaseRules?.();
      await vi.waitFor(() => expect(client.getQueryData<{ rules?: Array<{ event_type?: string }> }>(keys.rules("1234"))?.rules?.[0]?.event_type)
        .toBe("channel.subscription.message"));
      await vi.waitFor(() => expect(previewType.value).toBe("channel.subscribe"));
      query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
      await vi.waitFor(() => expect(testEvents).toEqual(["channel.subscribe"]));
    } finally {
      releaseRules?.();
      await window.happyDOM.abort();
    }
  });

  it("opens a scene alert immediately while rules load", async () => {
    const rules = [{ event_type: "channel.subscription.message", name: "Resub",
      always_actions: [{ type: "alert", alert_id: 1 }] }];
    let releaseRules: (() => void) | undefined;
    let rulesStarted: (() => void) | undefined;
    const rulesStartedPromise = new Promise<void>((resolve) => { rulesStarted = resolve; });
    const pendingRules = new Promise<Response>((resolve) => {
      releaseRules = () => resolve(Response.json({ rules }));
    });
    const { window } = await initializeEditor((path) => {
      if (path.endsWith("/rules")) { rulesStarted?.(); return pendingRules; }
      return Response.json({});
    }, undefined, [followWaveAlert()], undefined, { skipInitialOpen: true, initialSection: "scene" });

    try {
      await rulesStartedPromise;
      query<HTMLButtonElement>(window.document, '[data-scene-open="1"]')!.click();
      expect(query<HTMLButtonElement>(window.document, '[data-section="alerts"]')?.getAttribute("aria-selected")).toBe("true");
      expect(query<HTMLElement>(window.document, "[data-editor-workspace]")?.hidden).toBe(false);
      expect(query<HTMLSelectElement>(window.document, "[data-preview-type]")?.value).toBe("alertwerk.follow_wave");
      releaseRules?.();
      await vi.waitFor(() => expect(query<HTMLSelectElement>(window.document, "[data-preview-type]")?.value)
        .toBe("channel.subscription.message"));
    } finally {
      releaseRules?.();
      await window.happyDOM.abort();
    }
  });

  it("keeps a manually selected preview type when refreshed rules arrive", async () => {
    let releaseRules: (() => void) | undefined;
    let rulesStarted: (() => void) | undefined;
    let rulesRequests = 0;
    const rulesStartedPromise = new Promise<void>((resolve) => { rulesStarted = resolve; });
    const pendingRules = new Promise<Response>((resolve) => {
      releaseRules = () => resolve(Response.json({ rules: [{ event_type: "channel.follow", name: "Follow",
        always_actions: [{ type: "alert", alert_id: 1 }] }] }));
    });
    const { window, client } = await initializeEditor((path) => {
      if (path.endsWith("/rules")) {
        rulesRequests += 1;
        if (rulesRequests === 1) return Response.json({ rules: [{ event_type: "channel.subscription.message", name: "Resub",
          always_actions: [{ type: "alert", alert_id: 1 }] }] });
        rulesStarted?.();
        return pendingRules;
      }
      return Response.json({});
    }, undefined, [followWaveAlert()], undefined, { waitForRules: true });

    try {
      const previewType = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;
      expect(previewType.value).toBe("channel.subscription.message");
      changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.raid");
      act(() => { void client.invalidateQueries({ queryKey: keys.rules("1234") }); });
      await rulesStartedPromise;
      releaseRules?.();
      await vi.waitFor(() => expect(client.getQueryData<{ rules?: Array<{ event_type?: string }> }>(keys.rules("1234"))?.rules?.[0]?.event_type)
        .toBe("channel.follow"));
      expect(previewType.value).toBe("channel.raid");
    } finally {
      releaseRules?.();
      await window.happyDOM.abort();
    }
  });

  it("keeps preview inference pending when discarding edits on the same open alert", async () => {
    let releaseRules: (() => void) | undefined;
    let rulesStarted: (() => void) | undefined;
    const rulesStartedPromise = new Promise<void>((resolve) => { rulesStarted = resolve; });
    const pendingRules = new Promise<Response>((resolve) => {
      releaseRules = () => resolve(Response.json({ rules: [{ event_type: "channel.subscription.message", name: "Resub",
        always_actions: [{ type: "alert", alert_id: 1 }] }] }));
    });
    const { window } = await initializeEditor((path) => {
      if (path.endsWith("/rules")) { rulesStarted?.(); return pendingRules; }
      return Response.json({});
    }, undefined, [followWaveAlert()]);

    try {
      await rulesStartedPromise;
      changeValue<HTMLInputElement>(window, "[data-alert-name]", "Unsaved name");
      const discardButton = query<HTMLButtonElement>(window.document, "[data-page-discard]")!;
      await vi.waitFor(() => expect(discardButton.disabled).toBe(false));
      discardButton.click();

      expect(query<HTMLElement>(window.document, "[data-editor-workspace]")?.hidden).toBe(false);
      expect(query<HTMLInputElement>(window.document, "[data-alert-name]")?.value).toBe("Follow-Welle");
      releaseRules?.();
      await vi.waitFor(() => expect(query<HTMLSelectElement>(window.document, "[data-preview-type]")?.value)
        .toBe("channel.subscription.message"));
    } finally {
      releaseRules?.();
      await window.happyDOM.abort();
    }
  });

  it("uses shared raid samples when the main text is excluded from the normal scene", async () => {
    const alert = followWaveAlert();
    const main = alert.doc.layers.find((layer) => layer.type === "text");
    if (main?.type !== "text") throw new Error("Fixture must contain a text layer.");
    main.states = ["neutral"];
    main.text = "{name} {event}";
    const { window } = await initializeEditor(() => Response.json({}), undefined, [alert]);

    expect(query<HTMLElement>(window.document, "[data-alert-text-preview] > span:first-child")?.textContent)
      .toBe("Beispiel: Raider42 raidet mit 5 Zuschauern");
    await window.happyDOM.abort();
  });

  it("parses bracketed and dotted server paths into their layer indexes", () => {
    expect(compositionLayerIndexFromErrorPath("layers[0].enter.duration_ms")).toBe(0);
    expect(compositionLayerIndexFromErrorPath("layers.2.exit.delay_ms")).toBe(2);
    expect(compositionLayerIndexFromErrorPath("duration.min_ms")).toBeNull();
  });

  it("rejects malformed effect data locally before the alert save request", async () => {
    const alert = fixtureAlert();
    alert.doc.layers.push({
      id: "title", name: "Titel", type: "text", x: 10, y: 10, w: 40, h: 12, z: 2, opacity: 1,
      states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, text: "Titel", role: null,
      font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "middle", max_lines: 1, bg: null,
      fx: { type: "shiny", color: "#e9a23b", period_ms: 999, direction: "forward" }
    } as AlertDocument["layers"][number]);
    const saveRequests: string[] = [];
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) saveRequests.push(path);
      return Response.json({ id: 1, record_id: "fixture-record", name: "Changed alert", revision: 2,
        doc: alert.doc } satisfies AlertRow);
    }, undefined, [alert]);

    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Changed alert").blur();
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent)
      .toContain("layers[1].fx.period_ms"));

    expect(saveRequests).toEqual([]);
    expect(query<HTMLElement>(window.document, "[data-composition-warning-inline]")?.textContent)
      .toBe("Bitte Tempo des Effekts prüfen.");
    await window.happyDOM.abort();
  });

  it("mounts Alert-Box controls in Szene and the open editor without moving the workspace", async () => {
    const { window } = await initializeEditor();
    expect(window.document.querySelectorAll("[data-box-settings]")).toHaveLength(0);
    expect(query<HTMLElement>(window.document, "[data-editor-box-summary]")?.textContent).toContain("1920 × 1080");
    expect(query<HTMLButtonElement>(window.document, "[data-open-scene-box]")?.textContent).toContain("In Szene ändern");
    const details = query<HTMLDetailsElement>(window.document, ".canvas-tools .box-settings-editor")!;
    expect(details.open).toBe(false);
    const width = query<HTMLElement>(window.document, ".editor-layout")!.getBoundingClientRect().width;
    details.open = true;
    expect(query<HTMLElement>(window.document, ".editor-layout")!.getBoundingClientRect().width).toBe(width);
    query<HTMLButtonElement>(window.document, "[data-open-scene-box]")!.click();
    expect(window.document.querySelectorAll("[data-box-settings]")).toHaveLength(1);
    expect(query<HTMLElement>(window.document, '[data-panel="scene"] [data-box-settings]')).not.toBeNull();
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="alerts"]')!.click();
    expect(window.document.querySelectorAll("[data-box-settings]")).toHaveLength(0);
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    expect(query<HTMLElement>(window.document, '[data-panel="scene"] [data-box-settings]')).not.toBeNull();
    await window.happyDOM.abort();
  });

  it("uses the alert frame dimensions for its composition canvas and drag geometry", async () => {
    const alert = fixtureAlert();
    alert.doc.frame = { w: 800, h: 200, x: 12, y: 8, sw: 42 };
    const circle = {
      id: "circle-frame", name: "Kreis", type: "shape" as const, x: 55, y: 10, w: 20, h: 80, z: 2, opacity: 1,
      states: ["normal" as const], enter: { type: "none" as const, delay_ms: 0, duration_ms: 0 },
      exit: { type: "none" as const, delay_ms: 0, duration_ms: 0 }, shape: "circle" as const,
      fill: { color: "#ffffff" }, border: null, glow: null
    };
    alert.doc.layers.push(circle);
    const { window } = await initializeEditor(() => Response.json({}), undefined, [alert]);

    const viewport = query<HTMLElement>(window.document, ".canvas-frame")!;
    const canvas = query<HTMLElement>(window.document, "[data-canvas-stage]")!;
    expect(viewport.style.aspectRatio).toBe("1920 / 1080");
    expect(viewport.style.width).toBe("752px");
    expect(viewport.style.height).toBe("423px");
    expect(canvas.style.aspectRatio).toBe("800 / 200");
    expect(canvas.style.width).toBe("752px");
    expect(canvas.style.height).toBe("188px");

    query<HTMLButtonElement>(window.document, '[data-layer-action="select"][data-layer-action-id="circle-frame"]')!.click();
    const event = (type: "pointerdown" | "pointermove" | "pointerup", target: HTMLElement, x: number, y: number) => {
      const pointer = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(pointer, { pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y },
        shiftKey: { value: true }, altKey: { value: true } });
      target.dispatchEvent(pointer);
    };
    const handle = query<HTMLElement>(window.document, '[data-selection-for="circle-frame"] [data-resize="e"]')!;
    const stage = query<HTMLElement>(window.document, "[data-canvas-stage]")!;
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true,
      value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 752, bottom: 188, width: 752, height: 188, toJSON: () => ({}) }) });
    event("pointerdown", handle, 100, 100);
    event("pointermove", stage, 137.6, 100);
    event("pointerup", stage, 137.6, 100);

    expect(query<HTMLInputElement>(window.document, '[data-properties] [data-property="h"]')?.value).toBe("100");
    await window.happyDOM.abort();
  });

  it("keeps portrait alert frames inside the stable scene viewport", async () => {
    const alert = fixtureAlert();
    alert.doc.frame = { w: 200, h: 800, x: 0, y: 0, sw: 100 };
    const { window } = await initializeEditor(() => Response.json({}), undefined, [alert]);

    const viewport = query<HTMLElement>(window.document, ".canvas-frame")!;
    const canvas = query<HTMLElement>(window.document, "[data-canvas-stage]")!;
    expect(viewport.style.aspectRatio).toBe("1920 / 1080");
    expect(viewport.style.width).toBe("752px");
    expect(viewport.style.height).toBe("423px");
    expect(canvas.style.aspectRatio).toBe("200 / 800");
    expect(Number.parseFloat(canvas.style.width)).toBeCloseTo(105.75);
    expect(canvas.style.height).toBe("423px");
    await window.happyDOM.abort();
  });

  it("sends editor test events to the overlay while Abspielen stays local", async () => {
    const calls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    const { window } = await initializeEditor((path, method, body) => {
      calls.push({ path, method, ...(body ? { body: JSON.parse(body) as Record<string, unknown> } : {}) });
      return Response.json({});
    });
    changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.follow");
    query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
    await vi.waitFor(() => expect(calls.some((call) => call.path === "/api/c/1234/test" && call.method === "POST")).toBe(true));
    expect(calls.find((call) => call.path === "/api/c/1234/test")?.body).toEqual({ type: "channel.follow", force_alert_id: 1, force_alert_record_id: "fixture-record" });
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Test gesendet.");
    expect(query<HTMLButtonElement>(window.document, "[data-editor-play]")!.textContent).toBe("Abspielen");

    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(query<HTMLButtonElement>(window.document, "[data-editor-play]")!.textContent).toBe("Stoppen");
    expect(calls.filter((call) => call.path === "/api/c/1234/test")).toHaveLength(1);
    await window.happyDOM.abort();
  });

  it("shows an error when sending an editor test event fails", async () => {
    const { window } = await initializeEditor((path, method) => path === "/api/c/1234/test" && method === "POST"
      ? Response.json({ error: "temporary_failure" }, { status: 503 }) : Response.json({}));
    query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.dataset.kind).toBe("error"));
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Test konnte nicht gesendet werden");
    await window.happyDOM.abort();
  });

  it("applies zoom to the canvas frame that owns the zoom styles", async () => {
    const { window } = await initializeEditor();
    changeValue<HTMLSelectElement>(window, "[data-canvas-zoom]", "25");
    expect(query<HTMLElement>(window.document, "[data-canvas-stage]")?.dataset.zoom).toBe("25");
    await window.happyDOM.abort();
  });

  it("moves layers in all four keyboard directions and respects their lock", async () => {
    const { window } = await initializeEditor();
    const layer = query<HTMLButtonElement>(window.document, '[data-layer-action="select"][data-layer-action-id="clip"]')!;
    const x = () => Number(query<HTMLInputElement>(window.document, '[data-property="x"]')!.value);
    const y = () => Number(query<HTMLInputElement>(window.document, '[data-property="y"]')!.value);
    fireEvent.keyDown(layer, { key: "ArrowLeft" });
    expect(x()).toBe(9.5);
    fireEvent.keyDown(layer, { key: "ArrowRight" });
    expect(x()).toBe(10);
    fireEvent.keyDown(layer, { key: "ArrowUp" });
    expect(y()).toBe(9.5);
    fireEvent.keyDown(layer, { key: "ArrowDown" });
    expect(y()).toBe(10);
    query<HTMLButtonElement>(window.document, '[data-layer-action="lock"][data-layer-action-id="clip"]')!.click();
    fireEvent.keyDown(layer, { key: "ArrowRight" });
    fireEvent.keyDown(layer, { key: "ArrowDown" });
    expect(x()).toBe(10);
    expect(y()).toBe(10);
    await window.happyDOM.abort();
  });

  it("supports editor undo and redo shortcuts outside text inputs", async () => {
    const { window } = await initializeEditor();
    const layer = query<HTMLButtonElement>(window.document, '[data-layer-action="select"][data-layer-action-id="clip"]')!;
    const x = () => Number(query<HTMLInputElement>(window.document, '[data-property="x"]')!.value);
    fireEvent.keyDown(layer, { key: "ArrowRight" });
    expect(x()).toBe(10.5);

    const name = query<HTMLInputElement>(window.document, "[data-alert-name]")!;
    const inputUndo = new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    name.dispatchEvent(inputUndo as unknown as Event);
    expect(inputUndo.defaultPrevented).toBe(false);
    expect(x()).toBe(10.5);

    const root = query<HTMLElement>(window.document, "[data-editor-workspace]");
    const undo = new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    root.dispatchEvent(undo as unknown as Event);
    expect(undo.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(x()).toBe(10));

    const redo = new window.KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
    root.dispatchEvent(redo as unknown as Event);
    expect(redo.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(x()).toBe(10.5));
    await window.happyDOM.abort();
  });

  it("keeps the open alert, its history and its unsaved state when a trim reloads media and alerts", async () => {
    let alertReads = 0;
    let mediaReads = 0;
    const trim = { trim_start_ms: null as number | null, trim_end_ms: null as number | null };
    const clip = () => ({ id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000,
      url: "/media/clip", used_by: [], ...trim });
    const alerts = [fixtureAlert()];
    const { window } = await initializeEditor((path, method, body) => {
      if (path === "/api/c/1234/media/3" && method === "PATCH") {
        Object.assign(trim, JSON.parse(body!) as typeof trim);
        // The reloaded list differs from the cached one, so every consumer of the alerts really sees new data.
        alerts.push({ ...fixtureAlert(), id: 2, record_id: "other-record", name: "Anderer Alert" });
        return Response.json(clip());
      }
      return Response.json({});
    }, undefined, alerts, () => { mediaReads += 1; return Response.json({ media: [clip()] }); });
    const alertsGet = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname === "/api/c/1234/alerts" && (init?.method ?? "GET") === "GET") alertReads += 1;
      return alertsGet(input, init);
    });

    query<HTMLButtonElement>(window.document, '[data-layer-action="select"][data-layer-action-id="clip"]')!.click();
    const x = () => Number(query<HTMLInputElement>(window.document, '[data-property="x"]')!.value);
    const layer = query<HTMLButtonElement>(window.document, '[data-layer-action="select"][data-layer-action-id="clip"]')!;
    fireEvent.keyDown(layer, { key: "ArrowRight" });
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Ungespeicherter Name");
    expect(x()).toBe(10.5);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-page-save-state]")?.textContent)
      .toBe("Ungespeicherte Änderungen"));

    const trigger = query<HTMLButtonElement>(window.document, '[data-media-trim="3"]')!;
    expect(trigger.getAttribute("aria-label")).toBe("Clip zuschneiden");
    trigger.click();
    // The dialog lives in a portal of the test document.
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector<HTMLDialogElement>("[data-video-trim-dialog]");
      expect(found).not.toBeNull();
      return found!;
    });
    const [start, end] = [...dialog.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    act(() => {
      fireEvent.change(start!, { target: { value: "2" } });
      fireEvent.change(end!, { target: { value: "8" } });
    });
    const readsBefore = { alerts: alertReads, media: mediaReads };
    act(() => { fireEvent.submit(dialog.querySelector("form")!); });
    await vi.waitFor(() => expect(document.querySelector("[data-video-trim-dialog]")).toBeNull());
    // Saving the trim reloads the media list and, as a dependent, the alerts.
    await vi.waitFor(() => expect(alertReads).toBeGreaterThan(readsBefore.alerts));
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-list]")?.textContent).toContain("Anderer Alert"));
    await vi.waitFor(() => expect(mediaReads).toBeGreaterThan(readsBefore.media));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, '[data-media-trim="3"]')?.closest("li")?.textContent)
      .toContain("0:02–0:08 · zugeschnitten"));

    expect(trim).toEqual({ trim_start_ms: 2_000, trim_end_ms: 8_000 });
    expect(query<HTMLInputElement>(window.document, "[data-alert-name]")!.value).toBe("Ungespeicherter Name");
    expect(x()).toBe(10.5);
    expect(query<HTMLElement>(window.document, "[data-page-save-state]")!.textContent).toBe("Ungespeicherte Änderungen");
    const root = query<HTMLElement>(window.document, "[data-editor-workspace]");
    const undo = new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    root.dispatchEvent(undo as unknown as Event);
    await vi.waitFor(() => expect(query<HTMLInputElement>(window.document, "[data-alert-name]")!.value).toBe("Fixture alert"));
    expect(x()).toBe(10.5);
    root.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }) as unknown as Event);
    await vi.waitFor(() => expect(x()).toBe(10));
    await window.happyDOM.abort();
  });

  it("forces alert conflict reloads to fetch the latest server version", async () => {
    let detailReads = 0;
    const { window, client } = await initializeEditor((path, method) => {
      if (path === "/api/c/1234/alerts/1" && method === "PUT") {
        return Response.json({ error: "revision_conflict" }, { status: 409 });
      }
      if (path === "/api/c/1234/alerts/1" && method === "GET") {
        detailReads += 1;
        return Response.json({ ...fixtureAlert(), name: "Latest server version", revision: 7 });
      }
      return Response.json({});
    });
    changeValue<HTMLInputElement>(window, '[data-alert-name]', "Local edit");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-editor-conflict]")?.hasAttribute("hidden")).toBe(false));
    client.setQueryDefaults(keys.alerts("1234", 1), { staleTime: 30_000 });
    client.setQueryData(keys.alerts("1234", 1), { ...fixtureAlert(), name: "Fresh cached version" });
    query<HTMLButtonElement>(window.document, "[data-editor-conflict] button")!.click();
    await vi.waitFor(() => expect(detailReads).toBe(1));
    await vi.waitFor(() => expect(query<HTMLInputElement>(window.document, "[data-alert-name]")?.value)
      .toBe("Latest server version"));
    await window.happyDOM.abort();
  });

  it("keeps alert conflict reload available in the overview after another toast replaces it", async () => {
    let detailReads = 0;
    const { window } = await initializeEditor((path, method) => {
      if (path === "/api/c/1234/alerts/1" && method === "PUT") {
        return Response.json({ error: "revision_conflict" }, { status: 409 });
      }
      if (path === "/api/c/1234/alerts/1" && method === "GET") {
        detailReads += 1;
        return Response.json({ ...fixtureAlert(), name: "Latest server version", revision: 7 });
      }
      return Response.json({});
    });
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Kept conflict draft");
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-editor-conflict]")?.hidden).toBe(false));

    query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Test gesendet."));
    query<HTMLButtonElement>(window.document, '[data-section="rules"]')!.click();
    query<HTMLButtonElement>(window.document, '[data-section="alerts"]')!.click();
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-alert-overview]")?.hidden).toBe(false));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-editor-conflict-overview]")?.hidden).toBe(false));
    expect(query<HTMLElement>(window.document, "[data-editor-conflict-overview]")?.textContent).toContain("Entwurf im Konflikt");

    query<HTMLButtonElement>(window.document, '[data-editor-conflict-overview] [aria-label="Entwurf neu laden"]')!.click();
    await vi.waitFor(() => expect(detailReads).toBe(1));
    await vi.waitFor(() => expect(window.document.querySelector("[data-editor-conflict-overview]")?.hasAttribute("hidden")).toBe(true));
    query<HTMLButtonElement>(window.document, '[data-alert-open="1"]')!.click();
    expect(query<HTMLInputElement>(window.document, "[data-alert-name]")?.value).toBe("Latest server version");
    await window.happyDOM.abort();
  });

  it("applies a reloaded alert although a field was set anew in the meantime", async () => {
    const alert = followWaveAlert();
    alert.doc.layers[1] = { start: "after_voice", ...alert.doc.layers[1]! } as AlertDocument["layers"][number];
    let finishReload!: (response: Response) => void;
    let reading = false;
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      if (method === "GET" && path.endsWith("/alerts/1")) {
        reading = true;
        return new Promise<Response>((resolve) => { finishReload = resolve; });
      }
      return Response.json({});
    }, undefined, [alert]);
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Local name").blur();
    save(window);
    const reload = () => [...window.document.querySelectorAll("button")]
      .find((button) => button.textContent === "Neu laden und vergleichen");
    await vi.waitFor(() => expect(reload()).toBeDefined());
    act(() => { fireEvent.click(reload() as unknown as Element); });
    await vi.waitFor(() => expect(reading).toBe(true));
    query<HTMLButtonElement>(window.document, '[data-layer-list] [data-layer-id="count"] .layer-select')!.click();
    changeValue<HTMLSelectElement>(window, '[data-properties] [data-property="start"]', "");
    changeValue<HTMLSelectElement>(window, '[data-properties] [data-property="start"]', "after_voice");
    finishReload(Response.json({ ...alert, name: "Server name", revision: 2 }));
    await vi.waitFor(() => expect(query<HTMLInputElement>(window.document, "[data-alert-name]")!.value).toBe("Server name"));
    await window.happyDOM.abort();
  });

  describe("Start des Videos beim Speichern", () => {
    const orderAlert = (patch: (doc: AlertDocument) => void): AlertRow => {
      const alert = fixtureAlert();
      alert.doc.tts.enabled = true;
      patch(alert.doc);
      return alert;
    };
    const stale = () => orderAlert((doc) => {
      doc.tts.order = { announcement: "after", message: "after" };
      doc.layers[0]!.start = "after_voice";
    });
    const open = async (alert: AlertRow) => {
      const sent: AlertRow[] = [];
      const { window } = await initializeEditor((_path, method, body) => {
        if (method !== "PUT") return Response.json({});
        const saved = { ...alert, ...JSON.parse(body!) as Pick<AlertRow, "name" | "doc">, revision: 2 };
        sent.push(saved);
        return Response.json(saved);
      }, undefined, [alert]);
      return { window, sent, dirty: () => query<HTMLElement>(window.document, "[data-page-save]")?.dataset.editorDirty };
    };

    it("öffnet einen alten Anker unverändert, zeigt den wirksamen Start und sendet ohne Änderung nichts", async () => {
      const { window, sent, dirty } = await open(stale());
      const start = query<HTMLSelectElement>(window.document, '[data-properties] [data-property="start"]');
      expect(start.selectedOptions[0]!.textContent).toBe("Sofort");
      expect(dirty()).not.toBe("true");
      save(window);
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(sent).toEqual([]);
      await window.happyDOM.abort();
    });

    it("sendet nach dem Umbenennen den abgeleiteten Start und ist danach gespeichert", async () => {
      const { window, sent, dirty } = await open(stale());
      changeValue<HTMLInputElement>(window, "[data-alert-name]", "Neuer Name");
      expect(dirty()).toBe("true");
      save(window);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.doc.tts.order).toEqual({ announcement: "after", message: "after" });
      expect(sent[0]!.doc.layers[0]).not.toHaveProperty("start");
      await vi.waitFor(() => expect(dirty()).toBe("false"));
      await window.happyDOM.abort();
    });

    it("lässt gemischte Starts beim Umbenennen und Speichern gleich", async () => {
      const mixed = orderAlert((doc) => {
        doc.layers.push({ ...structuredClone(doc.layers[0]!), id: "late", name: "Spät", start: "after_voice" } as AlertDocument["layers"][number]);
      });
      const { window, sent, dirty } = await open(mixed);
      changeValue<HTMLInputElement>(window, "[data-alert-name]", "Neuer Name");
      save(window);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.doc).toEqual(mixed.doc);
      await vi.waitFor(() => expect(dirty()).toBe("false"));
      await window.happyDOM.abort();
    });
  });

  it("forces Alert-Box conflict reloads to fetch the latest server version", async () => {
    let configReads = 0;
    const { window, client } = await initializeEditor(() => Response.json({}), (method) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict" }, { status: 409 });
      configReads += 1;
      return configReads === 1
        ? Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 })
        : Response.json({ config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, block_terms: [], revision: 2 });
    });
    query<HTMLButtonElement>(window.document, "[data-open-scene-box]")!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "4:1");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-box-conflict-overview]")?.hasAttribute("hidden")).toBe(false));
    client.setQueryDefaults(keys.config("1234"), { staleTime: 30_000 });
    query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")!.click();
    await vi.waitFor(() => expect(configReads).toBe(2));
    await vi.waitFor(() => expect(window.document.querySelector("[data-obs-size]")?.textContent).toContain("1080 × 1920"));
    expect(query<HTMLSelectElement>(window.document, "[data-box-preset]")?.value).toBe("9:16");
    expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(true);
    await window.happyDOM.abort();
  });

  it("adopts the trimmed alert name after saving without leaving the editor dirty", async () => {
    let savedName = "";
    const { window } = await initializeEditor((path, method, body) => {
      if (path === "/api/c/1234/alerts/1" && method === "PUT") {
        savedName = (JSON.parse(body ?? "{}") as { name?: string }).name ?? "";
        return Response.json({ ...fixtureAlert(), name: savedName, revision: 2 });
      }
      return Response.json({});
    });
    changeValue<HTMLInputElement>(window, '[data-alert-name]', "Raid ");
    save(window);
    await vi.waitFor(() => expect(savedName).toBe("Raid"));
    await vi.waitFor(() => expect(query<HTMLInputElement>(window.document, "[data-alert-name]")?.value).toBe("Raid"));
    expect(query<HTMLElement>(window.document, "[data-page-save]")?.dataset.editorDirty).toBe("false");
    await window.happyDOM.abort();
  });

  it("keeps the clicked inspector target mounted when another property commits", async () => {
    const { window } = await initializeEditor();
    const opacity = query<HTMLInputElement>(window.document, '[data-properties] [data-property="opacity"]')!;
    changeValue<HTMLInputElement>(window, '[data-properties] [data-property="x"]', "11");

    expect(opacity.isConnected).toBe(true);
    expect(window.document.querySelector('[data-properties] [data-property="opacity"]')).toBe(opacity);
    await window.happyDOM.abort();
  });

  it.each([
    ["change_history_full", 409, "Der Änderungsverlauf ist voll"],
    ["change_log_failed", 500, "nicht im Änderungsverlauf festhalten"]
  ])("says why an alert could not be deleted: %s", async (error, status, text) => {
    const { window } = await initializeEditor((_path, method) =>
      method === "DELETE" ? Response.json({ error }, { status }) : Response.json({}));
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, '[data-alert-delete="1"]')!.click();
    await confirmDelete(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-delete-dialog] [role=alert]")?.textContent).toContain(text));
    await window.happyDOM.abort();
  });

  it("keeps a newly opened draft when an earlier alert deletion returns", async () => {
    let finishDelete!: () => void;
    let deleteStarted!: () => void;
    const gate = new Promise<void>((resolve) => { finishDelete = resolve; });
    const started = new Promise<void>((resolve) => { deleteStarted = resolve; });
    const { window } = await initializeEditor(async (_path, method, _body, signal) => {
      if (method === "DELETE") {
        deleteStarted();
        await waitForAbortableGate(gate, signal);
        return new Response(null, { status: 204 });
      }
      return Response.json({});
    });
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-delete]")).not.toBeNull());
    query<HTMLButtonElement>(window.document, "[data-alert-delete]")!.click();
    await confirmDelete(window);
    await started;
    query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
    const name = changeValue<HTMLInputElement>(window, "[data-alert-name]", "Draft B");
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
    const { window } = await initializeEditor(async (path, method, _body, signal) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) {
        return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      }
      if (method === "GET" && path.endsWith("/alerts/1")) {
        reloadReads++;
        reloadStarted();
        return waitForAbortableGate(reloadGate, signal);
      }
      return Response.json({});
    }, undefined, [first, second]);
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Unsaved conflict draft");
    save(window);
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
    const { window } = await initializeEditor(async (path, method, body, signal) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) {
        writes.push(body ?? "");
        saveStarted();
        return waitForAbortableGate(gate, signal);
      }
      return Response.json({});
    }, undefined, [alert]);
    const name = changeValue<HTMLInputElement>(window, "[data-alert-name]", "Saved once");
    save(window);
    await started;
    save(window);
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Edited while saving");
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
    query<HTMLButtonElement>(window.document, "[data-open-scene-box]")!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    expect(query<HTMLElement>(window.document, "[data-obs-size]")!.textContent).toBe("1080 × 1920");
    query<HTMLButtonElement>(window.document, '[data-scene-open="1"]')!.click();
    const stage = query<HTMLElement>(window.document, "[data-canvas-stage]")!;
    expect(stage.style.width).toBe("752px");
    expect(stage.style.height).toBe("423px");
    const hint = query<HTMLElement>(window.document, "[data-scene-size-draft-hint]")!;
    expect(hint.textContent).toContain("Szenengröße noch nicht gespeichert");
    expect(hint.closest("[data-editor-notes]")).not.toBeNull();
    await window.happyDOM.abort();
  });

  it("keeps editor scene labels on the saved size while Szene shows the draft", async () => {
    const { window } = await initializeEditor();
    query<HTMLButtonElement>(window.document, "[data-open-scene-box]")!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    query<HTMLButtonElement>(window.document, '[data-scene-open="1"]')!.click();

    expect(query<HTMLElement>(window.document, "[data-canvas-dimensions]")!.textContent).toContain("Szene 1920 × 1080");
    expect(query<HTMLElement>(window.document, "[data-editor-box-summary]")!.textContent).toContain("1920 × 1080");
    expect(query<HTMLElement>(window.document, "[data-editor-box-summary]")!.textContent).not.toContain("1080 × 1920");
    await window.happyDOM.abort();
  });

  it("keeps the same video element while animating its exit", async () => {
    const { window } = await initializeEditor();
    changeValue<HTMLSelectElement>(window, '[data-property="duration.mode"]', "fixed");
    changeValue<HTMLInputElement>(window, '[data-property="duration.min_ms"]', "1000");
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
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-alert-delete="2"]')!.click();
    const cancel = () => [...window.document.querySelectorAll("[data-alert-delete-dialog] button")]
      .find((button) => button.textContent === "Abbrechen") as unknown as HTMLButtonElement | undefined;
    await vi.waitFor(() => expect(cancel()).toBeDefined());
    cancel()!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-delete-dialog]")).toBeNull());
    expect(deletes).toEqual([]);
    await window.happyDOM.abort();
  });

  it("keeps other alerts visible while a delete write is pending", async () => {
    let finishDelete!: (response: Response) => void;
    const pendingDelete = new Promise<Response>((resolve) => { finishDelete = resolve; });
    const first = fixtureAlert();
    const second = { ...fixtureAlert(), id: 2, record_id: "second-record", name: "Second alert" };
    const deletes: string[] = [];
    const { window } = await initializeEditor((path, method, _body, signal) => {
      if (method === "DELETE") { deletes.push(path); return waitForAbortableGate(pendingDelete, signal); }
      return Response.json({});
    }, undefined, [first, second]);
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();

    const firstDelete = query<HTMLButtonElement>(window.document, '[data-alert-delete="1"]')!;
    const secondDelete = query<HTMLButtonElement>(window.document, '[data-alert-delete="2"]')!;
    firstDelete.click();
    await confirmDelete(window);
    await vi.waitFor(() => expect(firstDelete.disabled).toBe(true));
    expect(secondDelete.disabled).toBe(true);
    secondDelete.click();

    await vi.waitFor(() => expect(deletes).toEqual(["/api/c/1234/alerts/1"]));
    expect(window.document.querySelector('[data-alert-id="2"]')).not.toBeNull();
    finishDelete(new Response(null, { status: 204 }));
    await window.happyDOM.abort();
  });

  it("prevents repeated overview duplication while the first request is pending", async () => {
    let finishDuplicate!: (response: Response) => void;
    const pendingDuplicate = new Promise<Response>((resolve) => { finishDuplicate = resolve; });
    let duplicateRequests = 0;
    const { window } = await initializeEditor((path, method, _body, signal) => {
      if (method === "POST" && path.endsWith("/alerts")) {
        duplicateRequests++;
        return waitForAbortableGate(pendingDuplicate, signal);
      }
      return Response.json({});
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const duplicate = query<HTMLButtonElement>(window.document, ".alert-tile [data-alert-duplicate]")!;
    duplicate.click();
    await vi.waitFor(() => expect(duplicate.disabled).toBe(true));
    duplicate.click();
    await vi.waitFor(() => expect(duplicateRequests).toBe(1));
    expect(duplicateRequests).toBe(1);
    finishDuplicate(Response.json({ ...fixtureAlert(), id: 2, record_id: "duplicate-record", name: "Fixture alert Kopie" }));
    await vi.waitFor(() => expect(window.document.querySelectorAll(".alert-tile")).toHaveLength(2));
    await window.happyDOM.abort();
  });

  it("opens an unrelated alert while another alert is duplicated and deleted", async () => {
    let finishDuplicate!: (response: Response) => void;
    let duplicateStarted!: () => void;
    const duplicateGate = new Promise<Response>((resolve) => { finishDuplicate = resolve; });
    const duplicateStartedPromise = new Promise<void>((resolve) => { duplicateStarted = resolve; });
    const first = fixtureAlert();
    const second = { ...fixtureAlert(), id: 2, record_id: "second-record", name: "Second alert" };
    const { window } = await initializeEditor(async (path, method, _body, signal) => {
      if (method === "POST" && path.endsWith("/alerts")) {
        duplicateStarted();
        return waitForAbortableGate(duplicateGate, signal);
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({});
    }, undefined, [first, second]);
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-alert-duplicate="1"]')!.click();
    await duplicateStartedPromise;
    const deleteSecond = query<HTMLButtonElement>(window.document, '[data-alert-delete="2"]')!;
    deleteSecond.click();
    await confirmDelete(window);
    await vi.waitFor(() => expect(deleteSecond.disabled).toBe(true));

    try {
      const openFirst = query<HTMLButtonElement>(window.document, '[data-alert-open="1"]')!;
      expect(openFirst.disabled).toBe(false);
      openFirst.click();
      expect(query<HTMLElement>(window.document, "[data-editor-workspace]")?.hidden).toBe(false);
      expect(query<HTMLInputElement>(window.document, "[data-alert-name]")?.value).toBe("Fixture alert");
    } finally {
      finishDuplicate(Response.json({ ...first, id: 3, record_id: "duplicate-record", name: "Fixture alert Kopie" }));
      await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("gelöscht"));
      await window.happyDOM.abort();
    }
  });

  it("shows the sound state in the timeline toggle icon", async () => {
    const { window } = await initializeEditor(() => Response.json({}), undefined, [fixtureAlert()]);
    const button = query<HTMLButtonElement>(window.document, "[data-preview-sound]")!;
    const icon = () => button.querySelector("svg")!;
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(icon().getAttribute("data-sound-icon")).toBe("off");
    expect(icon().querySelectorAll("path")).toHaveLength(2);
    act(() => { button.click(); });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(icon().getAttribute("data-sound-icon")).toBe("on");
    expect(icon().querySelector("path[d^='M16']")).not.toBeNull();
    act(() => { button.click(); });
    expect(icon().getAttribute("data-sound-icon")).toBe("off");
    expect(icon().querySelector("path[d^='M16']")).toBeNull();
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
    act(() => { query<HTMLInputElement>(window.document, "[data-preview-loop]")!.click(); });
    query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(playAudio).toHaveBeenCalledTimes(1);
    const cycleTimer = timers.find((timer) => timer.delay > 0);
    expect(cycleTimer?.delay).toBeGreaterThan(0);
    expect(query<HTMLElement>(window.document, "[data-timeline-playhead]")!.getAttribute("aria-valuenow")).toBe("0");
    (cycleTimer!.callback as () => void)();
    expect(playAudio).toHaveBeenCalledTimes(2);
    expect(pauseAudio).toHaveBeenCalledTimes(1);
    expect(query<HTMLElement>(window.document, "[data-timeline-playhead]")!.getAttribute("aria-valuenow")).toBe("0");
    await window.happyDOM.abort();
  });

  it("ends the fixed sound with the visible length under exact, in the first pass and in every loop", async () => {
    const alert = fixtureAlert();
    alert.doc.sound_media_id = 4;
    alert.doc.duration = { mode: "media", min_ms: 4_000, max_ms: 30_000, exact: true };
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
    act(() => { query<HTMLInputElement>(window.document, "[data-preview-loop]")!.click(); });
    query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(playAudio).toHaveBeenCalledTimes(1);
    // The clip is 10 s long and the sound 1 s: under exact the sound still runs until the visible end.
    // Order: the stop timer of the first pass, then the loop timer.
    expect(timers.slice(0, 2).map((timer) => timer.delay)).toEqual([10_000, 10_000]);
    const pausesBefore = pauseAudio.mock.calls.length;
    (timers[0]!.callback as () => void)();
    expect(pauseAudio.mock.calls.length).toBe(pausesBefore + 1);

    (timers[1]!.callback as () => void)();
    expect(playAudio).toHaveBeenCalledTimes(2);
    expect(timers.slice(2).map((timer) => timer.delay)).toContain(10_000);
    const pausesAtLoop = pauseAudio.mock.calls.length;
    (timers.slice(2).find((timer) => timer.delay === 10_000)!.callback as () => void)();
    expect(pauseAudio.mock.calls.length).toBe(pausesAtLoop + 1);
    await window.happyDOM.abort();
  });

  it("restarts preview videos at each loop boundary with sound disabled", async () => {
    const { window } = await initializeEditor();
    const timers: Array<{ callback: TimerHandler; delay: number }> = [];
    Object.defineProperty(window, "setTimeout", { configurable: true, value: (callback: TimerHandler, delay = 0) => {
      timers.push({ callback, delay }); return timers.length;
    } });
    Object.defineProperty(window, "clearTimeout", { configurable: true, value: vi.fn() });
    const play = vi.fn(() => Promise.resolve());
    Object.defineProperty(window.HTMLVideoElement.prototype, "play", { value: play, configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "pause", { value: vi.fn(), configurable: true });
    const video = query<HTMLVideoElement>(window.document, "[data-canvas] video")!;
    query<HTMLInputElement>(window.document, "[data-preview-loop]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    video.currentTime = 5;
    const cycleTimer = timers.find((timer) => timer.delay > 0);

    expect(cycleTimer).toBeDefined();
    (cycleTimer!.callback as () => void)();

    expect(video.currentTime).toBe(0);
    expect(play).toHaveBeenCalledTimes(2);
    await window.happyDOM.abort();
  });

  it("does not restart a video removed from the preview during looped playback", async () => {
    const alert = fixtureAlert();
    const videoLayer = alert.doc.layers[0];
    if (videoLayer?.type === "video") { videoLayer.audio = true; videoLayer.loop = true; }
    const { window } = await initializeEditor(() => Response.json({}), undefined, [alert]);
    const timers: Array<{ callback: TimerHandler; delay: number }> = [];
    Object.defineProperty(window, "setTimeout", { configurable: true, value: (callback: TimerHandler, delay = 0) => {
      timers.push({ callback, delay }); return timers.length;
    } });
    Object.defineProperty(window, "clearTimeout", { configurable: true, value: vi.fn() });
    const play = vi.fn(() => Promise.resolve());
    Object.defineProperty(window.HTMLVideoElement.prototype, "play", { value: play, configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "pause", { value: vi.fn(), configurable: true });
    const video = query<HTMLVideoElement>(window.document, "[data-canvas] video")!;
    query<HTMLInputElement>(window.document, "[data-preview-loop]")!.click();
    query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    expect(play).toHaveBeenCalledTimes(1);
    query<HTMLButtonElement>(window.document, '[data-layer-action="visibility"][data-layer-action-id="clip"]')!.click();
    expect(window.document.querySelector("[data-canvas] video")).toBeNull();
    const cycleTimer = timers.find((timer) => timer.delay > 0);

    expect(cycleTimer).toBeDefined();
    (cycleTimer!.callback as () => void)();

    expect(video.isConnected).toBe(false);
    expect(play).toHaveBeenCalledTimes(1);
    await window.happyDOM.abort();
  });

  it("stops looped preview audio when switching to another settings section", async () => {
    const alert = fixtureAlert();
    alert.doc.sound_media_id = 4;
    const { window, leaveEditor } = await initializeEditor(() => Response.json({}), undefined, [alert]);
    const pause = vi.fn();
    Object.defineProperty(window.HTMLAudioElement.prototype, "play", { value: () => Promise.resolve(), configurable: true });
    Object.defineProperty(window.HTMLAudioElement.prototype, "pause", { value: pause, configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "play", { value: () => Promise.resolve(), configurable: true });
    Object.defineProperty(window.HTMLVideoElement.prototype, "pause", { value: vi.fn(), configurable: true });
    act(() => { query<HTMLInputElement>(window.document, "[data-preview-loop]")!.click(); });
    query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
    query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
    leaveEditor();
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
    const { window, client } = await initializeEditor((path, _method, _body, signal) => {
      if (path.endsWith("/rules")) {
        ruleReads++;
        if (ruleReads === 1) return Response.json({ rules: [] });
        return waitForAbortableGate(ruleReads === 2 ? oldRules : newRules, signal);
      }
      return Response.json({});
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const tile = query<HTMLElement>(window.document, ".alert-tile")!;
    const usage = query<HTMLElement>(window.document, ".alert-used-by")!;
    await vi.waitFor(() => expect(ruleReads).toBe(1));
    const oldRefresh = client.refetchQueries({ queryKey: keys.rules("1234"), type: "active" });
    await vi.waitFor(() => expect(ruleReads).toBe(2));
    const newRefresh = client.refetchQueries({ queryKey: keys.rules("1234"), type: "active" }, { cancelRefetch: true });
    await vi.waitFor(() => expect(ruleReads).toBe(3));
    releaseNew(Response.json({ rules: [{ name: "Neue Regel", always_actions: [{ type: "alert", alert_id: 1 }], choices: [] }] }));
    await newRefresh;
    await vi.waitFor(() => expect(usage.textContent).toContain("Neue Regel"));
    releaseOld(Response.json({ rules: [{ name: "Veraltete Regel", always_actions: [{ type: "alert", alert_id: 1 }], choices: [] }] }));
    await oldRefresh;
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
    let mediaReads = 0;
    const { window, client } = await initializeEditor(() => Response.json({}), undefined, [fixtureAlert()], (request, signal) => {
      mediaReads = request;
      if (request === 1) return Response.json({ media: [
        { id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/clip", used_by: [] }
      ] });
      return waitForAbortableGate(request === 2 ? oldMedia : newMedia, signal);
    });
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, '[data-media-option="3"]')?.closest("label")?.textContent).toBe("Clip"));
    const oldRefresh = client.refetchQueries({ queryKey: keys.media("1234"), type: "active" });
    await vi.waitFor(() => expect(mediaReads).toBe(2));
    const newRefresh = client.refetchQueries({ queryKey: keys.media("1234"), type: "active" }, { cancelRefetch: true });
    finishNew(Response.json({ media: [
      { id: 3, kind: "video", name: "Newest Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/new", used_by: [] }
    ] }));
    await newRefresh;
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, '[data-media-option="3"]')?.closest("label")?.textContent)
      .toBe("Newest Clip"));
    finishOld(Response.json({ media: [
      { id: 3, kind: "video", name: "Old Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/old", used_by: [] }
    ] }));
    await oldRefresh;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query<HTMLElement>(window.document, '[data-media-option="3"]')?.closest("label")?.textContent).toBe("Newest Clip");
    await window.happyDOM.abort();
  });

  it("re-renders visible alert tiles when the shared Alert-Box format changes", async () => {
    let savedBox = { preset: "16:9", w: 1920, h: 1080 };
    let configRevision = 1;
    const { window } = await initializeEditor(() => Response.json({}), (method) => {
      if (method === "PUT") {
        savedBox = { preset: "9:16", w: 1080, h: 1920 };
        configRevision += 1;
      }
      return Response.json({ config: { alert_box: savedBox }, block_terms: ["baseline-term"], revision: configRevision });
    });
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
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    const canvas = query<HTMLElement>(window.document, ".alert-tile .alert-preview-canvas")!;
    const initialTransform = canvas.style.transform;
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    expect(query<HTMLElement>(window.document, "[data-obs-size]")!.textContent).toBe("1080 × 1920");
    expect(query<HTMLElement>(window.document, ".alert-tile .alert-preview-canvas")).toBe(canvas);
    expect(canvas.style.width).toBe("1920px");
    expect(canvas.style.height).toBe("1080px");
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-page-save]")).not.toBeDisabled());
    save(window);
    await vi.waitFor(() => expect(canvas.style.width).toBe("1080px"));
    expect(canvas.style.width).toBe("1080px");
    expect(canvas.style.height).toBe("1920px");
    expect(canvas.style.transform).not.toBe(initialTransform);
    await window.happyDOM.abort();
  });

  it("shows configuration conflict recovery beside the Alert-Box when saving from Szene", async () => {
    const { window } = await initializeEditor(() => Response.json({}), (method) => method === "PUT"
      ? Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 })
      : Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 2 }));
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));
    expect(window.document.querySelector("[data-box-conflict-overview] button")?.textContent).toContain("Neu laden");
    await window.happyDOM.abort();
  });

  it("keeps config reload available after discarding a conflicted scene-size draft", async () => {
    const { window, client } = await initializeEditor(() => Response.json({}), (method) => method === "PUT"
      ? Response.json({ error: "revision_conflict", revision: 4 }, { status: 409 })
      : Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 }));
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    client.setQueryData(keys.config("1234"), {
      config: { alert_box: { preset: "4:1", w: 1600, h: 400 } }, block_terms: ["cached-term"], revision: 2
    });
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));

    query<HTMLButtonElement>(window.document, "[data-page-discard]")!.click();
    expect(query<HTMLSelectElement>(window.document, "[data-box-preset]")?.value).toBe("4:1");
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));
    expect(query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")?.textContent).toContain("Neu laden");

    act(() => client.setQueryData(keys.config("1234"), {
      config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: ["newer-term"], revision: 3
    }));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));
    expect(query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")?.textContent).toContain("Neu laden");

    act(() => client.setQueryData(keys.config("1234"), {
      config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, block_terms: ["latest-term"], revision: 4
    }));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(true));
    await window.happyDOM.abort();
  });

  it("saves scene size after background autosave advances the config revision", async () => {
    const writes: Array<Record<string, unknown>> = [];
    let revision = 1;
    let alertBox = { preset: "16:9", w: 1920, h: 1080 };
    let sceneBackground = { kind: "checker" };
    const configResponse = (method: string, body?: string): Response => {
      if (method === "PUT" && body) {
        const submitted = JSON.parse(body) as Record<string, unknown> & { expected_revision: number };
        writes.push(submitted);
        if (submitted.expected_revision !== revision) {
          return Response.json({ error: "revision_conflict", revision }, { status: 409 });
        }
        if (submitted.alert_box) alertBox = submitted.alert_box as typeof alertBox;
        if (submitted.scene_bg) sceneBackground = submitted.scene_bg as typeof sceneBackground;
        revision += 1;
      }
      return Response.json({ config: { alert_box: alertBox, scene_bg: sceneBackground }, block_terms: [], revision });
    };
    const { window } = await initializeEditor(() => Response.json({}), configResponse);
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();

    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    changeValue<HTMLSelectElement>(window, "[data-scene-bg]", "black");
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-page-save]")?.disabled).toBe(false));
    save(window);
    await vi.waitFor(() => expect(writes).toHaveLength(2));

    expect(writes[1]?.expected_revision).toBe(2);
    expect(alertBox).toEqual({ preset: "9:16", w: 1080, h: 1920 });
    expect(sceneBackground).toEqual({ kind: "black" });
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(true));
    await window.happyDOM.abort();
  });

  it("disables the overview tile open action while scene placement saves", async () => {
    const alert = fixtureAlert();
    let finishPlacement!: (response: Response) => void;
    let placementStarted!: () => void;
    let answer: (() => Response) | undefined;
    const placementResponse = new Promise<Response>((resolve) => { finishPlacement = resolve; });
    const started = new Promise<void>((resolve) => { placementStarted = resolve; });
    const { window } = await initializeEditor(async (path, method, body, signal) => {
      if (path === "/api/c/1234/topfi" && method === "GET") return Response.json({ enabled: false,
        preview_media_id: null, embed: { subtitles: true }, scene_place: { x: 64, y: 28, sw: 26 } });
      if (path === "/api/c/1234/alerts/places" && method === "PUT" && body) {
        const [{ x, y, sw }] = (JSON.parse(body) as { alerts: [{ x: number; y: number; sw: number }] }).alerts;
        answer = () => Response.json({ alerts: [{ id: 1, record_id: alert.record_id, revision: 2, frame: { w: 1920, h: 1080, x, y, sw },
          places: [{ overlay: "main", on: true, place: { x, y, sw } }] }] });
        placementStarted();
        return waitForAbortableGate(placementResponse, signal);
      }
      return Response.json({});
    }, undefined, [alert]);

    try {
      query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
      query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
      const field = query<HTMLInputElement>(window.document, '[data-scene-field="x"][data-scene-id="1"]')!;
      changeValue<HTMLInputElement>(window, '[data-scene-field="x"][data-scene-id="1"]', "12");
      field.blur();
      await started;
      query<HTMLButtonElement>(window.document, '[data-section="alerts"]')!.click();

      const open = query<HTMLButtonElement>(window.document, '[data-alert-open="1"]')!;
      expect(open.disabled).toBe(true);
      finishPlacement(answer!());
      await vi.waitFor(() => expect(open.disabled).toBe(false));
    } finally {
      if (answer) finishPlacement(answer());
      await window.happyDOM.abort();
    }
  });

  it("keeps a scene-size conflict when the server alert box changed", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const { window, client } = await initializeEditor(() => Response.json({}), (method, body) => {
      if (method === "PUT" && body) writes.push(JSON.parse(body) as Record<string, unknown>);
      return method === "PUT" ? Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 }) :
        Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 });
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    act(() => client.setQueryData(keys.config("1234"), {
      config: { alert_box: { preset: "4:1", w: 1600, h: 400 } }, block_terms: [], revision: 2
    }));
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));

    expect(writes).toHaveLength(1);
    expect(writes[0]?.expected_revision).toBe(1);
    expect(query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")?.textContent).toContain("Neu laden");
    await window.happyDOM.abort();
  });

  it("forces an Alert-Box reload past an in-flight stale config read", async () => {
    let configReads = 0;
    let finishStaleRead!: (response: Response) => void;
    const { window, client } = await initializeEditor(() => Response.json({}), (method, _body, signal) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict", revision: 4 }, { status: 409 });
      configReads += 1;
      if (configReads === 1) return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 });
      if (configReads === 2) {
        const staleRead = new Promise<Response>((resolve) => { finishStaleRead = resolve; });
        return waitForAbortableGate(staleRead, signal);
      }
      return Response.json({ config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, revision: 4 });
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "4:1");
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(false));

    void client.invalidateQueries({ queryKey: keys.config("1234"), exact: true });
    await vi.waitFor(() => expect(configReads).toBe(2));
    query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")!.click();
    await vi.waitFor(() => expect(configReads).toBe(3));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(true));
    expect(query<HTMLSelectElement>(window.document, "[data-box-preset]")?.value).toBe("9:16");

    finishStaleRead(Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 3 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query<HTMLElement>(window.document, "[data-box-conflict-overview]")?.hidden).toBe(true);
    expect(query<HTMLSelectElement>(window.document, "[data-box-preset]")?.value).toBe("9:16");
    await window.happyDOM.abort();
  });

  it("keeps an Alert-Box conflict beside the shared controls after opening an alert", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted = false;
    const pendingSave = new Promise<Response>((resolve) => { finishSave = resolve; });
    const { window } = await initializeEditor(() => Response.json({}), (method, _body, signal) => {
      if (method === "PUT") { saveStarted = true; return waitForAbortableGate(pendingSave, signal); }
      return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 });
    });
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    save(window);
    await vi.waitFor(() => expect(saveStarted).toBe(true));
    query<HTMLButtonElement>(window.document, '[data-scene-open="1"]')!.click();
    expect(query<HTMLElement>(window.document, "[data-editor-workspace]")!.hidden).toBe(false);
    finishSave(Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 }));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-box-conflict-editor]")?.hidden).toBe(false));
    expect(query<HTMLDetailsElement>(window.document, ".box-settings-editor")!.open).toBe(true);
    await window.happyDOM.abort();
  });

  it("does not apply a configuration reload after a newer canvas draft is made", async () => {
    let configGets = 0;
    let finishReload!: (response: Response) => void;
    const pendingReload = new Promise<Response>((resolve) => { finishReload = resolve; });
    const { window } = await initializeEditor(() => Response.json({}), (method, _body, signal) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      configGets++;
      return configGets === 1 ? Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 1 })
        : waitForAbortableGate(pendingReload, signal);
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    const preset = changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-box-conflict-overview] button")).not.toBeNull());
    const reload = query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")!;
    reload.click();
    expect(reload.disabled).toBe(true);
    reload.click();
    await vi.waitFor(() => expect(configGets).toBe(2));
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "4:1");
    finishReload(Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, revision: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(preset.value).toBe("4:1");
    expect(query<HTMLElement>(window.document, "[data-obs-size]")!.textContent).toBe("1600 × 400");
    await window.happyDOM.abort();
  });

  it("preserves avatar and circle dimensions when dragging to move them", async () => {
    const starter = STARTER_COMPOSITIONS[0]!.doc;
    for (const scenario of [
      { id: "drag_avatar", original: { x: 20, y: 20, w: 30, h: 12 }, layer: "avatar" },
      { id: "drag_circle", original: { x: 55, y: 30, w: 28, h: 14 }, layer: "circle" }
    ] as const) {
      const alert = fixtureAlert();
      const layer = structuredClone(starter.layers.find((candidate) => candidate.type ===
        (scenario.layer === "avatar" ? "avatar" : "shape"))!);
      Object.assign(layer, { id: scenario.id, ...scenario.original });
      if (layer.type === "shape") { layer.shape = "circle"; delete layer.radius_pct; }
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
      await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-page-save]")?.dataset.editorDirty).toBe("true"));
      save(window);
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
    const { window } = await initializeEditor((path, method, _body, signal) => {
      if (path.endsWith("/alerts/1") && method === "DELETE") {
        deleteStarted = true;
        return waitForAbortableGate(pendingDelete, signal);
      }
      return Response.json({});
    });
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, '[data-alert-delete="1"]')!.click();
    await confirmDelete(window);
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
    const { window, client } = await initializeEditor();
    keepTilePreviewsOffscreen(window);
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    const preview = observedPreview as HTMLElement;
    observerCallback!([{ target: preview, isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    const canvas = query<HTMLElement>(window.document, ".alert-tile .alert-preview-canvas")!;
    expect(canvas.style.width).toBe("1920px");
    const previousObservations = observeCalls;
    act(() => client.setQueryData(keys.config("1234"), {
      config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, block_terms: ["baseline-term"], revision: 2
    }));
    await vi.waitFor(() => expect(canvas.children).toHaveLength(0));
    await vi.waitFor(() => expect(observeCalls).toBeGreaterThan(previousObservations));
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
    changeValue<HTMLInputElement>(window, '[data-property="x"]', "12");
    expect(query<HTMLButtonElement>(window.document, "[data-page-save]")?.dataset.editorDirty).toBe("true");
    save(window);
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
    changeValue<HTMLInputElement>(window, '[data-property="x"]', "12");
    save(window);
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
    changeValue<HTMLInputElement>(window, '[data-property="x"]', "12");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("duration.min_ms"));
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("range");
    expect(window.document.querySelector("[data-canvas] .is-invalid")).toBeNull();
    await window.happyDOM.abort();
  });

  const activeTab = (window: Window): string | null | undefined =>
    window.document.querySelector('[data-editor-tab][aria-selected="true"]')?.textContent;
  const openTab = (window: Window, name: "layer" | "alert"): void => {
    query<HTMLButtonElement>(window.document, `[data-editor-tab="${name}"]`)!.click();
  };
  const rejectSave = (field: string) => (path: string, method: string) => method === "PUT" && path.endsWith("/alerts/1")
    ? Response.json({ error: "validation_failed", fields: [{ field, code: "range" }] }, { status: 400 }) : Response.json({});

  it("opens the layer tab with the layer a server validation error names", async () => {
    const { window } = await initializeEditor(rejectSave("layers.1.size_pct"), undefined, [followWaveAlert()]);
    changeValue<HTMLInputElement>(window, '[data-property="x"]', "12");
    openTab(window, "alert");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("markierte Ebene"));
    expect(activeTab(window)).toBe("Ebene");
    expect(query<HTMLElement>(window.document, "[data-layer-list] .layer-row.is-selected")?.dataset.layerId).toBe("count");
    await window.happyDOM.abort();
  });

  it("opens the alert tab for a server validation error without a layer", async () => {
    const { window } = await initializeEditor(rejectSave("duration.min_ms"));
    changeValue<HTMLInputElement>(window, '[data-property="x"]', "12");
    expect(activeTab(window)).toBe("Ebene");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("duration.min_ms"));
    expect(activeTab(window)).toBe("Alert");
    await window.happyDOM.abort();
  });

  const saveWithName = async (alert: AlertRow, name: string, toast: string) => {
    const { window } = await initializeEditor(undefined, undefined, [alert]);
    changeValue<HTMLInputElement>(window, "[data-alert-name]", name).blur();
    openTab(window, name.trim() ? "alert" : "layer");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain(toast));
    return window;
  };
  const selectedRow = (window: Window): string | undefined =>
    query<HTMLElement>(window.document, "[data-layer-list] .layer-row.is-selected")?.dataset.layerId;

  it("opens the alert tab for a local error without a layer", async () => {
    const missingName = await saveWithName(fixtureAlert(), " ", "Namen eingeben");
    expect(activeTab(missingName)).toBe("Alert");
    await missingName.happyDOM.abort();
    const alert = fixtureAlert();
    alert.doc.sound_media_id = 99;
    const { window } = await initializeEditor(undefined, undefined, [alert]);
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Anders").blur();
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("verfügbaren Sound"));
    expect(activeTab(window)).toBe("Alert");
    await window.happyDOM.abort();
  });

  it("chooses the layer of a local error and opens the layer tab", async () => {
    const missingMedium = followWaveAlert();
    (missingMedium.doc.layers[0] as { media_id: number }).media_id = 99;
    missingMedium.doc.layers.reverse();
    const first = await saveWithName(missingMedium, "Anders", "Medium fehlt");
    expect(activeTab(first)).toBe("Ebene");
    expect(selectedRow(first)).toBe("clip");
    await first.happyDOM.abort();

    const twoMain = followWaveAlert();
    twoMain.doc.layers.push({ ...structuredClone(twoMain.doc.layers[1]!), id: "second", name: "Zweiter Text", z: 3 });
    const second = await saveWithName(twoMain, "Anders", "Nur eine Textebene");
    expect(activeTab(second)).toBe("Ebene");
    expect(selectedRow(second)).toBe("second");
    await second.happyDOM.abort();
  });

  it("returns to the layer tab on a click on the canvas, also on the chosen layer", async () => {
    const { window } = await initializeEditor();
    expect(selectedRow(window)).toBe("clip");
    openTab(window, "alert");
    const outside = query<HTMLButtonElement>(window.document, "[data-alert-back]")!;
    outside.focus();
    expect(window.document.activeElement).toBe(outside);
    const layer = query<HTMLElement>(window.document, '[data-canvas] [data-layer-id="clip"]')!;
    act(() => { fireEvent.pointerDown(layer, { pointerId: 1, button: 0 }); });
    expect(activeTab(window)).toBe("Ebene");
    expect(window.document.activeElement).toBe(outside);
    // Ein Feld wird verlassen: Danach gelten Entf und Strg+Z der Ebene, nicht seinem Text.
    query<HTMLInputElement>(window.document, "[data-alert-name]")!.focus();
    act(() => { fireEvent.pointerDown(query<HTMLElement>(window.document, '[data-canvas] [data-layer-id="clip"]')!, { pointerId: 1, button: 0 }); });
    expect(window.document.activeElement).toBe(window.document.body);
    await window.happyDOM.abort();
  });

  it("asks for the connection status again after a save", async () => {
    const { window, client } = await initializeEditor((path, method, body) => {
      if (method !== "PUT") return Response.json({});
      const sent = JSON.parse(body ?? "{}") as { name: string; doc: AlertDocument };
      return Response.json({ id: 1, record_id: "fixture-record", revision: 2, ...sent });
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    changeValue<HTMLInputElement>(window, '[data-property="x"]', "12");
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: keys.status("1234") });
    save(window);
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.status("1234") }));
    await window.happyDOM.abort();
  });

  it("asks for the connection status after a save even if another alert is open by then", async () => {
    let finishSave!: (response: Response) => void;
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    let started = false;
    const alert = fixtureAlert();
    const second = { ...fixtureAlert(), id: 2, record_id: "second-record", name: "Second alert" };
    const { window, client } = await initializeEditor(async (path, method, _body, signal) => {
      if (method === "PUT" && path.endsWith("/alerts/1")) { started = true; return waitForAbortableGate(gate, signal); }
      return Response.json({});
    }, undefined, [alert, second]);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Saved later");
    save(window);
    await vi.waitFor(() => expect(started).toBe(true));
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    query<HTMLButtonElement>(window.document, '[data-alert-open="2"]')!.click();
    await vi.waitFor(() => expect(query<HTMLInputElement>(window.document, "[data-alert-name]")!.value).toBe("Second alert"));
    const invalidate = vi.spyOn(client, "invalidateQueries");
    finishSave(Response.json({ ...alert, name: "Saved later", revision: 2 }));
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.status("1234") }));
    await window.happyDOM.abort();
  });

  it("keeps the tab on the first save of a new alert, on network errors and on conflicts", async () => {
    let answer = 0;
    const { window } = await initializeEditor((path, method, body) => {
      if (method === "POST" && path.endsWith("/alerts")) {
        const sent = JSON.parse(body ?? "{}") as { name: string; doc: AlertDocument };
        return Response.json({ id: 9, record_id: "new", revision: 1, ...sent });
      }
      if (method === "PUT") {
        answer += 1;
        return answer === 1 ? Response.json({ error: "server_error" }, { status: 500 })
          : Response.json({ error: "revision_conflict" }, { status: 409 });
      }
      return Response.json({});
    });
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-create]")).not.toBeNull());
    query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
    await vi.waitFor(() => expect(activeTab(window)).toBe("Alert"));
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Frisch");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("gespeichert"));
    expect(activeTab(window)).toBe("Alert");
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Frisch 2");
    save(window);
    await vi.waitFor(() => expect(answer).toBe(1));
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-page-save]")?.disabled).toBe(false));
    expect(activeTab(window)).toBe("Alert");
    openTab(window, "layer");
    save(window);
    await vi.waitFor(() => expect(answer).toBe(2));
    expect(activeTab(window)).toBe("Ebene");
    await window.happyDOM.abort();
  });

  it("carries block terms with a reloaded settings revision", async () => {
    let reload = false;
    const { window, client } = await initializeEditor(() => Response.json({}), (method) => {
      if (method === "PUT") return Response.json({ error: "revision_conflict", revision: 2 }, { status: 409 });
      if (reload) return Response.json({ config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } },
        block_terms: ["remote-term"], revision: 2 });
      return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } },
        block_terms: ["baseline-term"], revision: 1 });
    });
    query<HTMLButtonElement>(window.document, "[data-open-scene-box]")!.click();
    changeValue<HTMLSelectElement>(window, "[data-box-preset]", "9:16");
    save(window);
    await vi.waitFor(() => expect(window.document.querySelector("[data-box-conflict-overview] button")).not.toBeNull());
    reload = true;
    query<HTMLButtonElement>(window.document, "[data-box-conflict-overview] button")!.click();
    await vi.waitFor(() => expect(client.getQueryData<{ block_terms?: string[] }>(keys.config("1234"))?.block_terms).toEqual(["remote-term"]));
    await window.happyDOM.abort();
  });

  it("copies the overlay URL from shared link data without showing it as a field", async () => {
    const { window } = await initializeEditor((path) => path.endsWith("/links")
      ? Response.json({ links: { overlay: "https://overlay.example/o/demo" } }) : Response.json({}));
    const copied: string[] = [];
    vi.stubGlobal("navigator", window.navigator);
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => { copied.push(value); }
    } });
    query<HTMLButtonElement>(window.document, '[data-section="scene"]')!.click();
    const copy = query<HTMLButtonElement>(window.document, "[data-copy-overlay-url]")!;
    await vi.waitFor(() => expect(copy.disabled).toBe(false), { timeout: 500 });
    expect(window.document.querySelector('[data-panel="scene"] [data-overlay-url]')).toBeNull();
    copy.click();
    await vi.waitFor(() => expect(copied).toEqual(["https://overlay.example/o/demo"]), { timeout: 500 });
    await window.happyDOM.abort();
  });

  it("blocks saving a layer without a medium and names the problem", async () => {
    const saveRequests: string[] = [];
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT") saveRequests.push(path);
      return Response.json({});
    });
    await vi.waitFor(() => expect(window.document.querySelector('[data-media-option="3"]')).not.toBeNull());
    expect(query<HTMLInputElement>(window.document, '[data-media-option="3"]')!.checked).toBe(true);
    act(() => { fireEvent.click(query<HTMLInputElement>(window.document, '[data-media-option="3"]')!); });
    expect(query<HTMLElement>(window.document, "[data-media-required]")?.textContent).toBe("Mindestens ein Medium wählen");
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent).toContain("Mindestens ein Medium wählen"));
    expect(saveRequests).toEqual([]);
    expect(query<HTMLElement>(window.document, '.layer-row[data-layer-id="clip"]')).not.toBeNull();
    await window.happyDOM.abort();
  });

  it("keeps a deleted list entry as 'Medium fehlt', blocks saving and lets it be unticked", async () => {
    const alert = fixtureAlert();
    const layer = alert.doc.layers[0] as AlertDocument["layers"][number] & { media_list?: { ids: number[] } };
    layer.media_list = { ids: [3, 9] };
    const saveRequests: string[] = [];
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT") saveRequests.push(path);
      return Response.json({});
    }, undefined, [alert]);
    await vi.waitFor(() => expect(window.document.querySelector('[data-media-option="9"]')).not.toBeNull());
    expect(query<HTMLElement>(window.document, '[data-media-option="9"]')!.closest("li")?.textContent).toContain("Medium fehlt");
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Anders").blur();
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent).toContain("Medium fehlt"));
    expect(saveRequests).toEqual([]);
    act(() => { fireEvent.click(query<HTMLInputElement>(window.document, '[data-media-option="9"]')!); });
    expect(window.document.querySelector('[data-media-option="9"]')).toBeNull();
    expect(query<HTMLElement>(window.document, "[data-media-count]")?.textContent).toBe("1 gewählt");
    await window.happyDOM.abort();
  });

  it("starts new alerts with an exact duration and leaves an existing alert's duration alone", async () => {
    const { window } = await initializeEditor();
    expect(query<HTMLInputElement>(window.document, '[data-property="duration.min_ms"]')!.value).toBe("4000");
    expect(window.document.querySelector('[data-property="duration.still_s"]')).toBeNull();
    query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-create]")).not.toBeNull());
    query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-alert-name]")).not.toBeNull());
    const mode = query<HTMLSelectElement>(window.document, '[data-property="duration.mode"]')!;
    expect(mode.value).toBe("media");
    expect(window.document.querySelector('[data-property="duration.min_ms"]')).toBeNull();
    expect(query<HTMLInputElement>(window.document, '[data-property="duration.still_s"]')!.value).toBe("6");
    await window.happyDOM.abort();
  });
  describe("Test senden mit Alert und Medium", () => {
    const twoVideos = (request: number) => Response.json({ media: [
      { id: 3, kind: "video", name: "Clip", mime: "video/mp4", bytes: 1, duration_ms: 10_000, url: "/media/clip", used_by: [] },
      { id: 5, kind: "video", name: "Zweiter", mime: "video/mp4", bytes: 1, duration_ms: 5_000, url: "/media/zweiter", used_by: [] }
    ], request });
    const listAlert = () => {
      const alert = fixtureAlert();
      (alert.doc.layers[0] as { media_list?: { ids: number[] } }).media_list = { ids: [3, 9] };
      return alert;
    };
    const testBodies = () => {
      const bodies: Array<Record<string, unknown>> = [];
      const respond = (path: string, method: string, body?: string) => {
        if (path === "/api/c/1234/test" && method === "POST") bodies.push(JSON.parse(body ?? "{}") as Record<string, unknown>);
        return Response.json({});
      };
      return { bodies, respond };
    };

    it("sends the alert and the chosen medium", async () => {
      const { bodies, respond } = testBodies();
      const { window } = await initializeEditor(respond, undefined, [listAlert()], twoVideos);
      await vi.waitFor(() => expect(window.document.querySelector('[data-media-preview="3"]')).not.toBeNull());
      query<HTMLButtonElement>(window.document, '[data-media-preview="3"]')!.click();
      query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({ type: expect.any(String), force_alert_id: 1, force_alert_record_id: "fixture-record", force_media_id: 3 });
      await window.happyDOM.abort();
    });

    it("shows, speaks and sends the same own test values, without extreme ones, until the alert is closed", async () => {
      const alert = followWaveAlert();
      const title = alert.doc.layers.at(-1) as { text: string };
      title.text = "{name} ist da!";
      alert.doc.tts.enabled = true;
      const bodies: Array<Record<string, unknown>> = [];
      const spoken: unknown[] = [];
      const { window } = await initializeEditor((path, method, body) => {
        if (path === "/api/c/1234/test" && method === "POST") bodies.push(JSON.parse(body ?? "{}") as Record<string, unknown>);
        if (path === "/api/c/1234/voices/preview") {
          spoken.push((JSON.parse(body ?? "{}") as { text: string }).text);
          return Response.json({ url: "/tts/a", ms: 1_000 });
        }
        return Response.json({});
      }, undefined, [alert]);
      const stage = () => query<HTMLElement>(window.document, "[data-canvas]")!.textContent;
      const tune = '.editor-toolbar [aria-label="Testwerte einstellen"]';
      const send = () => { query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click(); };
      changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.follow");
      query<HTMLButtonElement>(window.document, tune)!.click();
      // Das Fenster hängt am Dokument der Testumgebung, nicht an dem des Editors.
      fireEvent.change(document.querySelector(".lv-values input[type=text]")!, { target: { value: "Kim" } });
      fireEvent.submit(document.querySelector(".lv-values form")!);
      // Ohne Warten: Der Test gleich nach „Fertig“ hat die neuen Werte.
      send();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      const own = { type: "channel.follow", force_alert_id: 1, force_alert_record_id: "fixture-record", fields: { user_name: "Kim" } };
      expect(bodies[0]).toEqual(own);
      expect(stage()).toContain("Kim ist da!");
      if (query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.getAttribute("aria-pressed") !== "true") {
        query<HTMLButtonElement>(window.document, "[data-preview-sound]")!.click();
      }
      query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();
      await vi.waitFor(() => expect(spoken).toEqual(["Kim ist da!"]));
      query<HTMLButtonElement>(window.document, "[data-editor-play]")!.click();

      query<HTMLInputElement>(window.document, "[data-preview-extreme]")!.click();
      expect(stage()).toContain("Superlanger_Anzeigename_X");
      await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.disabled).toBe(false));
      send();
      await vi.waitFor(() => expect(bodies).toHaveLength(2));
      expect(bodies[1]).toEqual(own);

      query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
      query<HTMLButtonElement>(window.document, "[data-alert-open]")!.click();
      changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.follow");
      query<HTMLInputElement>(window.document, "[data-preview-extreme]")!.click();
      expect(stage()).toContain("Mara ist da!");
      await window.happyDOM.abort();
    });

    const setOwnName = (window: Window, value: string) => {
      query<HTMLButtonElement>(window.document, '.editor-toolbar [aria-label="Testwerte einstellen"]')!.click();
      fireEvent.change(document.querySelector(".lv-values input[type=text]")!, { target: { value } });
      fireEvent.submit(document.querySelector(".lv-values form")!);
    };

    it("keeps the event type its test values were entered for when the rules arrive later", async () => {
      let releaseRules: (response: Response) => void = () => undefined;
      const rules = new Promise<Response>((resolve) => { releaseRules = resolve; });
      const { window, client } = await initializeEditor((path) => path.endsWith("/rules") ? rules : Response.json({}),
        undefined, [followWaveAlert()]);
      const type = query<HTMLSelectElement>(window.document, "[data-preview-type]")!;
      expect(type.value).toBe("alertwerk.follow_wave");
      query<HTMLButtonElement>(window.document, '.editor-toolbar [aria-label="Testwerte einstellen"]')!.click();
      releaseRules(Response.json({ rules: [{ event_type: "channel.raid", name: "Raid", always_actions: [{ type: "alert", alert_id: 1 }] }] }));
      await vi.waitFor(() => expect(client.getQueryData(keys.rules("1234"))).toBeDefined());
      await act(async () => { await Promise.resolve(); });
      fireEvent.submit(document.querySelector(".lv-values form")!);
      expect(type.value).toBe("alertwerk.follow_wave");
      await window.happyDOM.abort();
    });

    it("keeps own test values on the first save of a new alert", async () => {
      const { bodies, respond } = testBodies();
      const { window } = await initializeEditor((path, method, body) => path.endsWith("/alerts") && method === "POST"
        ? Response.json({ id: 9, record_id: "new", revision: 1, ...(JSON.parse(body ?? "{}") as object) }) : respond(path, method, body));
      query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
      await vi.waitFor(() => expect(window.document.querySelector("[data-alert-create]")).not.toBeNull());
      query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
      changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.follow");
      setOwnName(window, "Kim");
      changeValue<HTMLInputElement>(window, "[data-alert-name]", "Frisch");
      save(window);
      const send = () => query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!;
      await vi.waitFor(() => expect(send().disabled).toBe(false));
      send().click();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ type: "channel.follow", force_alert_id: 9, fields: { user_name: "Kim" } });
      await window.happyDOM.abort();
    });

    it("keeps own test values across the detour to the media library", async () => {
      const { bodies, respond } = testBodies();
      const { window } = await initializeEditor(respond, undefined, [listAlert()], twoVideos);
      changeValue<HTMLSelectElement>(window, "[data-preview-type]", "channel.follow");
      setOwnName(window, "Kim");
      await vi.waitFor(() => expect(window.document.querySelector("[data-media-open]")).not.toBeNull());
      const workspace = query<HTMLElement>(window.document, "[data-editor-workspace]")!;
      query<HTMLElement>(window.document, "[data-media-open]")!.click();
      await vi.waitFor(() => expect(workspace.hidden).toBe(true));
      query<HTMLButtonElement>(window.document, '[data-section="alerts"]')!.click();
      await vi.waitFor(() => expect(workspace.hidden).toBe(false));
      query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ type: "channel.follow", fields: { user_name: "Kim" } });
      await window.happyDOM.abort();
    });

    it("explains a test of an alert that was deleted or replaced meanwhile", async () => {
      const { window } = await initializeEditor((path, method) => path === "/api/c/1234/test" && method === "POST"
        ? Response.json({ error: "validation_failed", fields: [{ field: "force_alert_id", code: "not_found" }] }, { status: 400 })
        : Response.json({}), undefined, [listAlert()], twoVideos);
      query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
      await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("gelöscht oder ersetzt"));
      await window.happyDOM.abort();
    });

    it("omits force_media_id when the preview choice is not in the saved list", async () => {
      const { bodies, respond } = testBodies();
      const { window } = await initializeEditor(respond, undefined, [listAlert()], twoVideos);
      await vi.waitFor(() => expect(window.document.querySelector('[data-media-option="5"]')).not.toBeNull());
      act(() => { fireEvent.click(query<HTMLInputElement>(window.document, '[data-media-option="5"]')!); });
      query<HTMLButtonElement>(window.document, '[data-media-preview="5"]')!.click();
      query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({ type: expect.any(String), force_alert_id: 1, force_alert_record_id: "fixture-record" });
      await window.happyDOM.abort();
    });

    it("blocks the test button for a new, unsaved alert", async () => {
      const { window } = await initializeEditor();
      query<HTMLButtonElement>(window.document, "[data-alert-back]")!.click();
      await vi.waitFor(() => expect(window.document.querySelector("[data-alert-create]")).not.toBeNull());
      query<HTMLButtonElement>(window.document, "[data-alert-create]")!.click();
      await vi.waitFor(() => expect(window.document.querySelector("[data-alert-name]")).not.toBeNull());
      expect(query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.disabled).toBe(true);
      await window.happyDOM.abort();
    });

    it("shows the hint for unsaved changes and links it to the button", async () => {
      const { window } = await initializeEditor();
      const button = query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!;
      expect(window.document.querySelector("[data-editor-test-hint]")).toBeNull();
      expect(button.hasAttribute("aria-describedby")).toBe(false);
      changeValue<HTMLInputElement>(window, "[data-alert-name]", "Geändert").blur();
      await vi.waitFor(() => expect(window.document.querySelector("[data-editor-test-hint]")).not.toBeNull());
      const hint = query<HTMLElement>(window.document, "[data-editor-test-hint]")!;
      expect(hint.textContent).toBe("Gespielt wird die gespeicherte Fassung");
      expect(button.getAttribute("aria-describedby")).toBe(hint.id);
      await window.happyDOM.abort();
    });

    it("explains a server refusal in German", async () => {
      const { window } = await initializeEditor((path, method) => path === "/api/c/1234/test" && method === "POST"
        ? Response.json({ error: "validation_failed", fields: [{ field: "force_media_id", code: "not_in_list" }] }, { status: 400 })
        : Response.json({}));
      query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
      await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent)
        .toContain("steht nicht in der gespeicherten Liste"));
      await window.happyDOM.abort();
    });
  });

  it("names a single medium of the wrong kind and blocks saving while the media are not loaded", async () => {
    const alert = fixtureAlert();
    (alert.doc.layers[0] as { media_id: number }).media_id = 4;
    const saveRequests: string[] = [];
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT") saveRequests.push(path);
      return Response.json({});
    }, undefined, [alert]);
    await vi.waitFor(() => expect(window.document.querySelector("[data-media-option]")).not.toBeNull());
    expect(query<HTMLElement>(window.document, '[data-media-option="4"]')!.closest("li")?.textContent).toContain("kein Bild oder Video");
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Anders").blur();
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent).toContain("kein Bild oder Video"));
    expect(saveRequests).toEqual([]);
    await window.happyDOM.abort();
  });

  it("says so when the media list failed to load instead of claiming it is still loading", async () => {
    const saveRequests: string[] = [];
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT") saveRequests.push(path);
      return Response.json({});
    }, undefined, [fixtureAlert()], () => Response.json({ error: "internal" }, { status: 500 }));
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-media-loading]")).toBeNull());
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Anders").blur();
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent)
      .toContain("konnten nicht geladen werden"));
    expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent).not.toContain("werden noch geladen");
    expect(saveRequests).toEqual([]);
    await window.happyDOM.abort();
  });

  it("does not save while the media list is still loading", async () => {
    const saveRequests: string[] = [];
    let release!: (response: Response) => void;
    const gate = new Promise<Response>((resolve) => { release = resolve; });
    const { window } = await initializeEditor((path, method) => {
      if (method === "PUT") saveRequests.push(path);
      return Response.json({});
    }, undefined, [fixtureAlert()], (request, signal) => request === 1 ? waitForAbortableGate(gate, signal) : Response.json({ media: [] }));
    expect(query<HTMLElement>(window.document, "[data-media-loading]")).not.toBeNull();
    changeValue<HTMLInputElement>(window, "[data-alert-name]", "Anders").blur();
    save(window);
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-toast]")?.textContent).toContain("Medien werden noch geladen"));
    expect(saveRequests).toEqual([]);
    release(Response.json({ media: [] }));
    await window.happyDOM.abort();
  });
});
