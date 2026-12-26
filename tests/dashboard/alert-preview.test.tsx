import { afterEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { resolveEditorScene } from "../../src/dashboard/editor/preview";
import { ScenePreview } from "../../src/dashboard/editor/ScenePreview";
import { AlertPreview } from "../../src/dashboard/sections/AlertPreview";
import type { RuleEventType } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";
import { sceneAlert } from "./scene-test-utils";

let clientWidthDescriptor: PropertyDescriptor | undefined;
let clientHeightDescriptor: PropertyDescriptor | undefined;
let rectDescriptor: PropertyDescriptor | undefined;

function preview(alert: ReturnType<typeof sceneAlert>, eventType: RuleEventType = "channel.raid") {
  return <AlertPreview channelId="preview-channel" alert={alert} eventType={eventType}
    conditions={{ v: 1, all: [] }} textOverride={null} />;
}

afterEach(() => {
  if (clientWidthDescriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidthDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  if (clientHeightDescriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeightDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  if (rectDescriptor) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", rectDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  clientWidthDescriptor = undefined;
  clientHeightDescriptor = undefined;
  rectDescriptor = undefined;
  vi.unstubAllGlobals();
});

it("fits framed alert previews inside their scene placement", async () => {
  const alert = sceneAlert();
  alert.doc.frame = { w: 800, h: 200, x: 50, y: 25, sw: 40 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/alerts")) return Response.json({ alerts: [alert] });
    if (path.endsWith("/media")) return Response.json({ media: [] });
    if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 320 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 180 : 0;
  } });

  renderDashboard(preview(alert));
  const canvas = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas]")!;
  await waitFor(() => expect(document.querySelector("[data-sidebar-caption]")?.textContent).toContain("Raid"), { timeout: 1000 });
  await waitFor(() => expect(canvas.style.width).toBe("800px"), { timeout: 1000 });

  expect(canvas.style.height).toBe("200px");
  expect(canvas.style.left).toBe("160px");
  expect(canvas.style.top).toBe("45px");
  expect(canvas.style.transform).toBe("scale(0.16)");
  expect(canvas.style.overflow).toBe("hidden");
  expect(canvas.querySelector(".aw-layer")?.getAttribute("style")).toContain("font-size: 16px");
});

it("fills name placeholders in the Follow-Welle sidebar preview", async () => {
  const alert = sceneAlert({ name: "Follow-Welle" });
  const main = alert.doc.layers.find((layer) => layer.type === "text");
  if (main?.type !== "text") throw new Error("Fixture must contain a text layer.");
  main.text = "{count} neue Follower von {name}";
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/alerts")) return Response.json({ alerts: [alert] });
    if (path.endsWith("/media")) return Response.json({ media: [] });
    if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 320 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 180 : 0;
  } });

  const view = renderDashboard(preview(alert, "alertwerk.follow_wave"));
  const text = await waitFor(() => {
    const element = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas] [data-layer-id=main] span");
    expect(element?.textContent).toBe("12 neue Follower von Mara");
    return element;
  }, { timeout: 1000 });

  expect(text).not.toBeNull();
  view.unmount();
});

it("renders saved effects at the fixed frame and disposes them when the sidebar preview unmounts", async () => {
  const alert = sceneAlert();
  const main = alert.doc.layers.find((layer) => layer.type === "text");
  if (main?.type !== "text") throw new Error("Fixture must contain a text layer.");
  main.fx = { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" };
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/alerts")) return Response.json({ alerts: [alert] });
    if (path.endsWith("/media")) return Response.json({ media: [] });
    if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 320 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 180 : 0;
  } });

  const view = renderDashboard(preview(alert));
  const canvas = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas]")!;
  const shiny = await waitFor(() => {
    const effect = canvas.querySelector<HTMLElement>('[data-layer-id="main"] [data-fx-type="shiny"]');
    expect(effect).not.toBeNull();
    return effect!;
  }, { timeout: 1000 });
  expect(shiny.dataset.fxPhase).toBe("0.5");

  view.unmount();
  expect(canvas.querySelector("[data-fx-type]")).toBeNull();
});

it("renders effects at the fixed frame and disposes them in scene previews", async () => {
  const alert = sceneAlert();
  const main = alert.doc.layers.find((layer) => layer.type === "text");
  if (main?.type !== "text") throw new Error("Fixture must contain a text layer.");
  main.fx = { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" };
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  rectDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value(this: HTMLElement) {
    if (this.classList.contains("alert-preview")) {
      return { x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 180, width: 320, height: 180, toJSON: () => ({}) } as DOMRect;
    }
    return originalRect.call(this);
  } });
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).classList.contains("alert-preview") ? 320 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).classList.contains("alert-preview") ? 180 : 0;
  } });
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const scene = resolveEditorScene(alert.doc, [], { w: 1920, h: 1080 }, "channel.raid", "normal");

  const view = render(<ScenePreview scene={scene} canvasSize={scene.canvas} />);
  const canvas = document.querySelector<HTMLElement>(".alert-preview-canvas")!;
  const shiny = await waitFor(() => {
    const effect = canvas.querySelector<HTMLElement>('[data-layer-id="main"] [data-fx-type="shiny"]');
    expect(effect).not.toBeNull();
    return effect!;
  }, { timeout: 1000 });
  expect(shiny.dataset.fxPhase).toBe("0.5");

  view.unmount();
  expect(canvas.querySelector("[data-fx-type]")).toBeNull();
});

it("shows the default list entry in the sidebar preview", async () => {
  const alert = sceneAlert();
  const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
    enter: none, exit: none, states: ["normal"], media_id: 3, audio: true, loop: false, fit: "cover",
    media_list: { ids: [3, 2] } });
  alert.doc.duration = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
  const media = [
    { id: 2, kind: "image", url: "/m/2", duration_ms: null },
    { id: 3, kind: "video", url: "/m/3", duration_ms: 12_000 }
  ];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/alerts")) return Response.json({ alerts: [alert] });
    if (path.endsWith("/media")) return Response.json({ media });
    if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 320 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 180 : 0;
  } });

  renderDashboard(preview(alert));
  const video = await waitFor(() => {
    const element = document.querySelector<HTMLVideoElement>('[data-sidebar-preview-canvas] [data-layer-id="clip"] video');
    expect(element).not.toBeNull();
    return element!;
  }, { timeout: 1000 });
  expect(video.getAttribute("src")).toBe("/m/3");
});

function stubPreviewApi(media: unknown[] = []): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/media")) return Response.json({ media });
    if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
    return Response.json({});
  }));
}

function stubFrameSize(width = 320, height = 180): void {
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? width : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? height : 0;
  } });
}

function videoAlert(id = 41) {
  const alert = sceneAlert({ id });
  const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 50, z: 0, opacity: 1,
    enter: none, exit: none, states: ["normal"], media_id: 5, audio: false, loop: false, fit: "cover" });
  return alert;
}

it("keeps the same video element while only the own text changes", async () => {
  stubPreviewApi([{ id: 5, kind: "video", url: "/m/5", duration_ms: 1_000 }]);
  stubFrameSize();
  const alert = videoAlert();
  const view = renderDashboard(<AlertPreview channelId="preview-channel" alert={alert} eventType="channel.raid"
    conditions={{ v: 1, all: [] }} textOverride={null} />);
  const video = await waitFor(() => {
    const element = document.querySelector("[data-sidebar-preview-canvas] video");
    expect(element).not.toBeNull();
    return element;
  }, { timeout: 1000 });
  for (const text of ["E", "Ei", "Eig"]) {
    view.rerender(<AlertPreview channelId="preview-channel" alert={alert} eventType="channel.raid"
      conditions={{ v: 1, all: [] }} textOverride={text} />);
    await waitFor(() => expect(document.querySelector("[data-layer-id=main] span")?.textContent).toBe(text));
    expect(document.querySelector("[data-sidebar-preview-canvas] video")).toBe(video);
  }
});

it("leaves nothing behind when another alert is shown or the preview unmounts", async () => {
  stubPreviewApi([{ id: 5, kind: "video", url: "/m/5", duration_ms: 1_000 }]);
  stubFrameSize();
  const other = sceneAlert({ id: 42 });
  const view = renderDashboard(preview(videoAlert()));
  const canvas = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas]")!;
  await waitFor(() => expect(canvas.querySelector("video")).not.toBeNull(), { timeout: 1000 });
  view.rerender(preview(other));
  await waitFor(() => expect(canvas.querySelector("video")).toBeNull());
  expect(canvas.querySelectorAll("[data-layer-id]")).toHaveLength(1);
  view.unmount();
  expect(canvas.childElementCount).toBe(0);
});

it("draws again only when the frame changes its size", async () => {
  stubPreviewApi();
  stubFrameSize();
  const observers: Array<() => void> = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { observers.push(callback); }
    observe(): void { /* der Test löst selbst aus */ }
    disconnect(): void { /* nichts zu lösen */ }
  });
  renderDashboard(preview(sceneAlert()));
  const canvas = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas]")!;
  const text = () => canvas.querySelector("[data-layer-id=main] span");
  await waitFor(() => expect(text()).not.toBeNull(), { timeout: 1000 });
  const first = text();
  for (const callback of observers) callback();
  expect(text()).toBe(first);
  stubFrameSizeAgain(400, 225);
  for (const callback of observers) callback();
  expect(text()).not.toBe(first);
  expect(canvas.style.width).toBe("1920px");
});

function stubFrameSizeAgain(width: number, height: number): void {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? width : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? height : 0;
  } });
}

describe("trimmed videos in previews", () => {
  const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  const video = { id: 7, kind: "video" as const, name: "Clip", mime: "video/webm", bytes: 1, duration_ms: 12_000,
    url: "/m/clip.webm", trim_start_ms: 2_000 as number | null, trim_end_ms: 8_000 as number | null };

  function clipAlert() {
    const alert = sceneAlert();
    alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: none, exit: none, states: ["normal"], media_id: 7, audio: false, loop: false, fit: "contain" });
    alert.doc.duration = { mode: "media", min_ms: 4_000, max_ms: 30_000, exact: true };
    return alert;
  }

  function sidebar(alert: ReturnType<typeof sceneAlert>, media: unknown[]) {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path.endsWith("/media")) return Response.json({ media });
      if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
      return Response.json({});
    }));
    clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
      return (this as HTMLElement).matches("[data-sidebar-preview]") ? 320 : 0;
    } });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
      return (this as HTMLElement).matches("[data-sidebar-preview]") ? 180 : 0;
    } });
    return renderDashboard(preview(alert));
  }

  it("still fills only the live placeholders of the event when the video is trimmed", () => {
    const alert = clipAlert();
    const main = alert.doc.layers[0]!;
    if (main.type !== "text") throw new Error("Fixture must contain a text layer.");
    main.text = "{viewers} Zuschauer, {amount} Bits";
    const scene = resolveEditorScene(alert.doc, [video], { w: 1920, h: 1080 }, "channel.cheer", "normal", undefined, undefined,
      null, true);
    expect(scene.layers.find((layer) => layer.id === "main")?.text).toBe("Zuschauer, 100 Bits");
    expect(scene.visible_ms).toBe(6_000);
    expect(scene.layers.find((layer) => layer.id === "clip")?.media?.trim).toEqual({ start_ms: 2_000, end_ms: 8_000 });
  });

  it("previews the trimmed length in the sidebar", async () => {
    const alert = clipAlert();
    const scene = resolveEditorScene(alert.doc, [video], { w: 1920, h: 1080 }, "channel.raid", "normal");
    expect(scene.visible_ms).toBe(6_000);
    expect(scene.layers.find((layer) => layer.id === "clip")?.media?.trim).toEqual({ start_ms: 2_000, end_ms: 8_000 });
    const plain = resolveEditorScene(alert.doc, [{ ...video, trim_start_ms: null, trim_end_ms: null }], { w: 1920, h: 1080 },
      "channel.raid", "normal");
    expect(plain.visible_ms).toBe(12_000);
    expect(plain.layers.find((layer) => layer.id === "clip")?.media).not.toHaveProperty("trim");

    sidebar(alert, [video]);
    const element = await waitFor(() => {
      const found = document.querySelector<HTMLVideoElement>("[data-sidebar-preview-canvas] video");
      expect(found).not.toBeNull();
      return found!;
    }, { timeout: 1000 });
    expect(element.getAttribute("data-trim-start-ms")).toBe("2000");
    expect(element.getAttribute("data-trim-end-ms")).toBe("8000");
    expect(element.currentTime).toBe(2);
  });

  it("names an empty clip in the sidebar", async () => {
    sidebar(clipAlert(), [{ ...video, duration_ms: null, trim_start_ms: 5_000, trim_end_ms: 9_000 }]);
    const element = await waitFor(() => {
      const found = document.querySelector<HTMLVideoElement>("[data-sidebar-preview-canvas] video");
      expect(found).not.toBeNull();
      return found!;
    }, { timeout: 1000 });
    expect(document.querySelector("[data-sidebar-clip-hint]")).toBeNull();
    Object.defineProperty(element, "duration", { configurable: true, get: () => 3 });
    Object.defineProperty(element, "readyState", { configurable: true, get: () => 1 });
    element.dispatchEvent(new Event("loadedmetadata"));
    await waitFor(() => expect(document.querySelector("[data-sidebar-clip-hint]")?.textContent)
      .toBe("Der Ausschnitt liegt hinter dem Ende des Videos."));
  });

  it("shows the first frame of the clip in scene previews", () => {
    const alert = clipAlert();
    const scene = resolveEditorScene(alert.doc, [video], { w: 1920, h: 1080 }, "channel.raid", "normal");
    const plainScene = resolveEditorScene(alert.doc, [{ ...video, trim_start_ms: null, trim_end_ms: null }], { w: 1920, h: 1080 },
      "channel.raid", "normal");
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    rectDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
    Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value(this: HTMLElement) {
      if (this.classList.contains("alert-preview")) {
        return { x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 180, width: 320, height: 180, toJSON: () => ({}) } as DOMRect;
      }
      return originalRect.call(this);
    } });
    clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
      return (this as HTMLElement).matches(".alert-preview") ? 320 : 0;
    } });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
      return (this as HTMLElement).matches(".alert-preview") ? 180 : 0;
    } });
    for (const [item, expected] of [[scene, 2.05], [plainScene, 0.05]] as const) {
      const view = render(<ScenePreview scene={item} canvasSize={item.canvas} />);
      const element = view.container.querySelector("video")!;
      Object.defineProperty(element, "duration", { configurable: true, get: () => 12 });
      Object.defineProperty(element, "readyState", { configurable: true, get: () => 1 });
      element.dispatchEvent(new Event("loadedmetadata"));
      expect(element.currentTime).toBeCloseTo(expected, 5);
      view.unmount();
    }

    // The same element after the trim was removed: the still frame of the whole file, without loading it again.
    const view = render(<ScenePreview scene={scene} canvasSize={scene.canvas} />);
    const element = view.container.querySelector("video")!;
    Object.defineProperty(element, "duration", { configurable: true, get: () => 12 });
    Object.defineProperty(element, "readyState", { configurable: true, get: () => 1 });
    element.dispatchEvent(new Event("loadedmetadata"));
    expect(element.currentTime).toBeCloseTo(2.05, 5);
    view.rerender(<ScenePreview scene={plainScene} canvasSize={plainScene.canvas} />);
    expect(view.container.querySelector("video")).toBe(element);
    expect(element.currentTime).toBeCloseTo(0.05, 5);
    view.unmount();
  });
});


it("shows the months of a sub rule as its test fills them", async () => {
  const alert = sceneAlert();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/media")) return Response.json({ media: [] });
    return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
  }));
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 320 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 180 });
  const rulePreview = (upgrade: boolean) => <AlertPreview channelId="preview-channel" alert={alert} eventType="alertwerk.sub"
    conditions={{ v: 1, all: upgrade ? [{ field: "ctx.upgrade", op: "eq", value: true }] : [] }}
    textOverride="[{months}|{upgrade_kind}]" forRule />;

  const view = renderDashboard(rulePreview(false));
  const canvas = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas]")!;
  await waitFor(() => expect(canvas.textContent).toContain("[1|]"));
  view.rerender(rulePreview(true));
  await waitFor(() => expect(canvas.textContent).toContain("[|Höhere Stufe]"));
});
