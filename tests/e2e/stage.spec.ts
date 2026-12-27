import { openLine, openView } from "./navigation";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Locator, Page, Route, WebSocketRoute } from "@playwright/test";
import { expect, test } from "./fixtures";
import { COMPOSITION_PRESETS } from "../../src/composition-presets";
import { renderOverlayHtml, topfiFrameSource } from "../../src/stage";
import { rangeMedia, recordWebm } from "./recorded-video";

interface RelayMessage {
  t?: string;
  type?: string;
  event_id?: string;
  job_id?: string;
  sent_to_widget?: boolean;
}

test("validates the fake widget relay and restores its expectation after reconnect", async ({ page }) => {
  const baseURL = process.env.E2E_PORT ? `http://localhost:${process.env.E2E_PORT}` : "http://localhost:22175";
  const widgetKey = `widget-${crypto.randomUUID()}`;
  const overlayToken = `overlay-${crypto.randomUUID()}`;
  const { body, contentSecurityPolicy } = renderOverlayHtml(overlayToken, baseURL, {
    overlayUrl: `https://topfi.example/widget#key=${encodeURIComponent(widgetKey)}`,
    embed: { x: 1245, foot: 818, size: 510, subtitles: true }, scene: { w: 1920, h: 1080 }
  });
  let widgetRequest = "";
  await page.route("https://topfi.example/widget*", async (route) => {
    widgetRequest = route.request().url();
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body>fake widget</body></html>" });
  });

  const relays: RelayMessage[] = [];
  const sockets: WebSocketRoute[] = [];
  let clearCount = 0;
  let jobId: string | null = null;
  await page.routeWebSocket(/\/ws\?r=overlay(?:&|$)/u, (socket) => {
    sockets.push(socket);
    socket.onMessage((message) => {
      if (typeof message !== "string") return;
      let value: RelayMessage;
      try { value = JSON.parse(message) as RelayMessage; } catch { return; }
      if (value.t === "hello") {
        socket.send(JSON.stringify({ t: "stage_expect", event_id: "event-a", job_id: jobId }));
      } else if (value.t === "topfi_msg") {
        relays.push(value);
        if (value.type === "done" || value.type === "discarded" && value.sent_to_widget === false) {
          clearCount += 1;
          socket.send(JSON.stringify({ t: "stage_clear" }));
        }
      }
    });
  });

  await page.route(/\/__overlay-fixture$/u, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/html", body,
      headers: { "content-security-policy": contentSecurityPolicy, "cache-control": "no-store" } });
  });
  await page.goto(`${baseURL}/__overlay-fixture`);
  const widgetFrame = page.frameLocator("#topfi");
  await expect(widgetFrame.locator("body")).toHaveText("fake widget");
  await expect.poll(() => sockets.length).toBe(1);
  expect(new URL(await page.locator("#topfi").getAttribute("src") ?? "").hash)
    .toContain(`key=${encodeURIComponent(widgetKey)}`);
  expect(widgetRequest).not.toContain(widgetKey);
  expect(widgetRequest).not.toContain("#");

  const sendFromWidget = async (value: Record<string, unknown>): Promise<void> => {
    await widgetFrame.locator("body").evaluate((bodyElement, message) => {
      window.parent.postMessage(message, "*");
      void bodyElement;
    }, value);
  };
  const message = (type: string, extra: Record<string, unknown> = {}) => ({
    source: "topfi", version: 1, type, event_id: "event-a", ...extra
  });

  await page.evaluate((value) => window.postMessage(value, "*"), message("ready"));
  await sendFromWidget(message("ready"));
  await expect.poll(() => relays.length).toBe(1);
  expect(relays).toMatchObject([{ t: "topfi_msg", type: "ready" }]);

  await page.evaluate(() => {
    const sibling = document.createElement("iframe");
    sibling.id = "same-origin-sibling";
    sibling.src = "https://topfi.example/widget";
    document.body.appendChild(sibling);
  });
  const siblingFrame = page.frameLocator("#same-origin-sibling");
  await expect(siblingFrame.locator("body")).toHaveText("fake widget");
  await siblingFrame.locator("body").evaluate((bodyElement, value) => {
    window.parent.postMessage(value, "*");
    void bodyElement;
  }, message("ready"));
  await sendFromWidget(message("ready"));
  await expect.poll(() => relays.length).toBe(2);
  expect(relays.filter((entry) => entry.type === "ready")).toHaveLength(2);

  await sendFromWidget({ source: "topfi", type: "ready" });
  await sendFromWidget(message("ready"));
  await expect.poll(() => relays.length).toBe(3);
  await sendFromWidget(message("discarded", { job_id: "job-a" }));
  await sendFromWidget(message("ready"));
  await expect.poll(() => relays.length).toBe(4);
  await sendFromWidget(message("accepted", { event_id: "event-other", job_id: "job-other", reason: "fixture" }));
  await sendFromWidget(message("ready"));
  await expect.poll(() => relays.length).toBe(5);

  await sendFromWidget(message("accepted", { job_id: "job-a" }));
  await expect.poll(() => relays.filter((entry) => entry.type === "accepted").length).toBe(1);
  expect(relays.at(-1)).toMatchObject({ t: "topfi_msg", type: "accepted", event_id: "event-a", job_id: "job-a" });

  jobId = "job-a";
  sockets[0]!.send(JSON.stringify({ t: "stage_expect", event_id: "event-a", job_id: jobId }));
  await sendFromWidget(message("ready"));
  await sendFromWidget(message("speaking", { job_id: jobId, duration_ms: 10 }));
  await expect.poll(() => relays.filter((entry) => entry.type === "speaking").length).toBe(1);
  await sendFromWidget(message("discarded", { job_id: jobId, sent_to_widget: true,
    latest_end_at: new Date(Date.now() + 60_000).toISOString() }));
  await expect.poll(() => relays.filter((entry) => entry.type === "discarded").length).toBe(1);
  expect(clearCount).toBe(0);

  await sockets[0]!.close({ code: 4000, reason: "fixture reconnect" });
  await expect.poll(() => sockets.length, { timeout: 5_000 }).toBe(2);
  await sendFromWidget(message("done", { job_id: jobId }));
  await expect.poll(() => relays.filter((entry) => entry.type === "done").length).toBe(1);
  expect(clearCount).toBe(1);
  expect(sockets[1]).toBeDefined();
  await sendFromWidget(message("done", { job_id: jobId }));
  await sendFromWidget(message("ready"));
  await expect.poll(() => relays.filter((entry) => entry.type === "ready").length).toBe(7);
  expect(relays.filter((entry) => entry.type === "done")).toHaveLength(1);
});

test("passes OBS source visibility to the Topfi iframe without reloading it", async ({ page }) => {
  const baseURL = process.env.E2E_PORT ? `http://localhost:${process.env.E2E_PORT}` : "http://localhost:22175";
  const overlayUrl = "https://topfi.example/widget#key=fixture-key&stil=3d";
  const embed = { x: 1245, foot: 818, size: 510, subtitles: true };
  const scene = { w: 2560, h: 1440 };
  const { body, contentSecurityPolicy } = renderOverlayHtml(`overlay-${crypto.randomUUID()}`, baseURL,
    { overlayUrl, embed, scene });
  // Das Fake-Widget entfernt sein Fragment nach dem Lesen, wie es auch eine echte Widget-Seite tun darf.
  let widgetLoads = 0;
  await page.route("https://topfi.example/widget*", async (route) => {
    widgetLoads += 1;
    await route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><html><body>fake widget<script>
      window.seen=[];const take=()=>{const hash=location.hash.slice(1);if(!hash)return;window.seen.push(hash);
      history.replaceState(null,'',location.pathname+location.search);};
      addEventListener('hashchange',take);take();</script></body></html>` });
  });
  let socket: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/ws\?r=overlay(?:&|$)/u, (route) => {
    route.onMessage((message) => {
      if (typeof message !== "string" || !message.includes('"hello"')) return;
      route.send(JSON.stringify({ t: "stage_expect", event_id: "event-a", job_id: "job-a", deadline_at: Date.now() + 60_000 }));
      socket = route;
    });
  });
  await page.route(/\/__overlay-visibility-fixture$/u, (route) => route.fulfill({ status: 200, contentType: "text/html", body,
    headers: { "content-security-policy": contentSecurityPolicy, "cache-control": "no-store" } }));
  await page.goto(`${baseURL}/__overlay-visibility-fixture`);
  const widget = page.frameLocator("#topfi").locator("body");
  await expect(widget).toContainText("fake widget");
  await expect.poll(() => socket !== null).toBe(true);

  const seen = () => widget.evaluate(() => (window as unknown as { seen: string[] }).seen);
  const obsEvent = (name: string, detail: Record<string, boolean>) => page.evaluate(([type, value]) => {
    window.dispatchEvent(new CustomEvent(type, { detail: value }));
  }, [name, detail] as const);
  const fragment = (x: number, visible: 0 | 1) =>
    `key=fixture-key&stil=3d&topfiX=${x}&topfiFuss=818&topfiGroesse=510&untertitel=1&sichtbar=${visible}`;

  expect(await seen()).toEqual([fragment(1245, 1)]);
  await obsEvent("obsSourceVisibleChanged", { visible: false });
  await obsEvent("obsSourceActiveChanged", { active: false });
  await expect.poll(seen).toEqual([fragment(1245, 1), fragment(1245, 0)]);

  socket!.send(JSON.stringify({ t: "topfi_config", version: 1, scene,
    src: topfiFrameSource({ overlayUrl, embed: { ...embed, x: 900 }, scene }) }));
  await expect.poll(seen).toEqual([fragment(1245, 1), fragment(1245, 0), fragment(900, 0)]);

  await obsEvent("obsSourceActiveChanged", { active: true });
  await obsEvent("obsSourceVisibleChanged", { visible: true });
  await expect.poll(seen).toEqual([fragment(1245, 1), fragment(1245, 0), fragment(900, 0), fragment(900, 1)]);
  expect(widgetLoads).toBe(1);

  // Eine geänderte Adresse lädt das iframe neu, aber erst nach dem Auftrag; der verborgene Zustand bleibt dabei erhalten.
  await obsEvent("obsSourceVisibleChanged", { visible: false });
  await expect.poll(async () => (await seen()).at(-1)).toBe(fragment(900, 0));
  socket!.send(JSON.stringify({ t: "topfi_config", version: 2, scene, src: topfiFrameSource({
    overlayUrl: overlayUrl.replace("widget#", "widget?theme=new#"), embed, scene }) }));
  socket!.send(JSON.stringify({ t: "stage_clear" }));
  await expect.poll(() => widgetLoads).toBe(2);
  // `toPass` statt `poll`: Während der Navigation kann `evaluate()` im alten Dokument abbrechen.
  await expect(async () => expect(await seen()).toEqual([fragment(1245, 0)])).toPass({ timeout: 5_000 });
});

test("aligns Shiny with the padded content box of a wrapping text_message preset", async ({ page }) => {
  const baseURL = process.env.E2E_PORT ? `http://localhost:${process.env.E2E_PORT}` : "http://localhost:22175";
  const preset = COMPOSITION_PRESETS.find((candidate) => candidate.id === "text_message");
  if (!preset || preset.kind !== "layer" || preset.layer.type !== "text") {
    throw new Error("Built-in padded text_message preset is missing.");
  }
  const text = "A viewer sent this long message that wraps across multiple lines in the padded alert text box.";
  const scene = {
    canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 3000, visible_ms: 3000,
    volume: 0.5, sound: null, tts: null,
    layers: [{
      id: "message", type: "text", x: preset.layer.x, y: preset.layer.y, w: preset.layer.w, h: preset.layer.h,
      z: preset.layer.z, opacity: 1, enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, text,
      style: {
        font: preset.layer.font, weight: preset.layer.weight, size_pct: preset.layer.size_pct,
        color: preset.layer.color, stroke: preset.layer.stroke, shadow: preset.layer.shadow,
        align: preset.layer.align, valign: preset.layer.valign, max_lines: preset.layer.max_lines,
        bg: preset.layer.bg
      },
      fx: { type: "shiny", color: preset.layer.color, period_ms: 1800, direction: "forward" }
    }]
  };
  const { body, contentSecurityPolicy } = renderOverlayHtml("shiny-layout-token", baseURL);
  let alertSent = false;
  await page.routeWebSocket(/\/ws\?r=overlay(?:&|$)/u, (socket) => {
    socket.onMessage((message) => {
      if (typeof message !== "string") return;
      let value: { t?: string };
      try { value = JSON.parse(message) as { t?: string }; } catch { return; }
      if (value.t === "hello" && !alertSent) {
        alertSent = true;
        socket.send(JSON.stringify({ t: "alert", id: "shiny-layout", delivery_id: "layout-delivery",
          deadline_ms: 4000, scene }));
      }
    });
  });
  await page.route("**/__overlay-shiny-fixture", (route) => route.fulfill({ status: 200,
    contentType: "text/html", body,
    headers: { "content-security-policy": contentSecurityPolicy, "cache-control": "no-store" } }));
  await page.goto(`${baseURL}/__overlay-shiny-fixture`);
  const layer = page.locator('#canvas [data-layer-id="message"]');
  await expect(layer.locator('[data-fx-type="shiny"] span')).toHaveText(text);
  // In der Ersatzschrift passt der Text in eine Zeile. Das Auslesen der Maße stößt das Laden der Schrift an.
  await layer.evaluate(async (element) => { element.getBoundingClientRect(); await document.fonts.ready; });
  const layout = await layer.evaluate((element) => {
    const nativeText = element.querySelector(":scope > span") as HTMLElement;
    const highlight = element.querySelector('[data-fx-type="shiny"] span') as HTMLElement;
    const nativeRange = document.createRange();
    nativeRange.selectNodeContents(nativeText);
    const highlightRange = document.createRange();
    highlightRange.selectNodeContents(highlight);
    const rect = (node: HTMLElement) => {
      const bounds = node.getBoundingClientRect();
      return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
    };
    const typography = (node: HTMLElement) => {
      const style = getComputedStyle(node);
      return {
        fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
        lineHeight: style.lineHeight, whiteSpace: style.whiteSpace,
        lineClamp: style.getPropertyValue("-webkit-line-clamp")
      };
    };
    return {
      nativeBox: rect(nativeText), highlightBox: rect(highlight),
      nativeLineCount: nativeRange.getClientRects().length,
      highlightLineCount: highlightRange.getClientRects().length,
      nativeTypography: typography(nativeText), highlightTypography: typography(highlight),
      paddingTop: getComputedStyle(element).paddingTop,
      alignItems: [getComputedStyle(element).alignItems,
        getComputedStyle(element.querySelector('[data-fx-type="shiny"]') as HTMLElement).alignItems],
      justifyContent: [getComputedStyle(element).justifyContent,
        getComputedStyle(element.querySelector('[data-fx-type="shiny"]') as HTMLElement).justifyContent],
      textAlign: [getComputedStyle(element).textAlign,
        getComputedStyle(element.querySelector('[data-fx-type="shiny"]') as HTMLElement).textAlign]
    };
  });

  expect(preset.layer.bg?.pad_pct).toBeGreaterThan(0);
  expect(layout.paddingTop).toBe("5px");
  expect(layout.nativeLineCount).toBeGreaterThan(1);
  expect(layout.highlightLineCount).toBe(layout.nativeLineCount);
  expect(layout.nativeTypography.lineClamp).toBe("2");
  expect(layout.highlightTypography).toEqual(layout.nativeTypography);
  expect(layout.highlightBox.left).toBeCloseTo(layout.nativeBox.left, 3);
  expect(layout.highlightBox.top).toBeCloseTo(layout.nativeBox.top, 3);
  expect(layout.highlightBox.width).toBeCloseTo(layout.nativeBox.width, 3);
  expect(layout.highlightBox.height).toBeCloseTo(layout.nativeBox.height, 3);
  expect(layout.alignItems[1]).toBe(layout.alignItems[0]);
  expect(layout.justifyContent[1]).toBe(layout.justifyContent[0]);
  expect(layout.textAlign[1]).toBe(layout.textAlign[0]);
});

test("animates kerned text at its native glyph positions in a full-size overlay", async ({ page }) => {
  const baseURL = process.env.E2E_PORT ? `http://localhost:${process.env.E2E_PORT}` : "http://localhost:22175";
  const text = "AVATAR Tom";
  const noMotion = { type: "none", delay_ms: 0, duration_ms: 0 };
  const scene = {
    canvas: { w: 1920, h: 1080 }, state: "normal", visual_ms: 8000, visible_ms: 8000,
    volume: 0, sound: null, tts: null,
    layers: [{
      id: "name", type: "text", x: 5, y: 10, w: 90, h: 20, z: 0, opacity: 1, enter: noMotion, exit: noMotion, text,
      style: { font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null,
        align: "left", valign: "middle", max_lines: 1, bg: null },
      fx: { type: "wave", amplitude_em: 0.12, period_ms: 1600, direction: "forward" }
    }]
  };
  const { body, contentSecurityPolicy } = renderOverlayHtml("kerning-token", baseURL);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.routeWebSocket(/\/ws\?r=overlay(?:&|$)/u, (socket) => {
    socket.onMessage((message) => {
      if (typeof message !== "string" || (JSON.parse(message) as { t?: string }).t !== "hello") return;
      socket.send(JSON.stringify({ t: "alert", id: "kerning", delivery_id: "kerning-delivery",
        deadline_ms: 9000, scene }));
    });
  });
  await page.route("**/__overlay-kerning-fixture", (route) => route.fulfill({ status: 200,
    contentType: "text/html", body,
    headers: { "content-security-policy": contentSecurityPolicy, "cache-control": "no-store" } }));
  await page.goto(`${baseURL}/__overlay-kerning-fixture`);
  const layer = page.locator('#canvas [data-layer-id="name"]');
  await expect(layer).toBeVisible();
  const result = await layer.evaluate(async (element) => {
    const loaded = await document.fonts.load('700 86px "Schibsted Grotesk"');
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const prefix = element.querySelector(":scope > span > span")?.firstChild;
    const nativeLefts = prefix ? [...(prefix.textContent ?? "")].flatMap((character, index) => {
      if (character === " ") return [];
      const range = document.createRange();
      range.setStart(prefix, index);
      range.setEnd(prefix, index + 1);
      return [range.getBoundingClientRect().left];
    }) : [];
    return {
      fonts: loaded.length, fallback: element.dataset.fxFallback ?? null, nativeLefts,
      glyphLefts: [...element.querySelectorAll("[data-fx-glyph] > span")].map((glyph) => glyph.getBoundingClientRect().left)
    };
  });
  expect(result.fonts).toBe(1);
  expect(result.fallback).toBeNull();
  expect(result.glyphLefts).toHaveLength(9);
  for (const [index, left] of result.glyphLefts.entries()) expect(left).toBeCloseTo(result.nativeLefts[index]!, 1);
});

test("keeps letter effects pixel-identical to the text left after the effect", async ({ page }) => {
  const baseURL = process.env.E2E_PORT ? `http://localhost:${process.env.E2E_PORT}` : "http://localhost:22175";
  const noMotion = { type: "none", delay_ms: 0, duration_ms: 0 };
  let scene: unknown = null;
  const { body, contentSecurityPolicy } = renderOverlayHtml("ligature-token", baseURL);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.routeWebSocket(/\/ws\?r=overlay(?:&|$)/u, (socket) => {
    socket.onMessage((message) => {
      if (typeof message !== "string" || (JSON.parse(message) as { t?: string }).t !== "hello") return;
      socket.send(JSON.stringify({ t: "alert", id: "ligature", delivery_id: crypto.randomUUID(),
        deadline_ms: 9000, scene }));
    });
  });
  await page.route("**/__overlay-ligature-fixture", (route) => route.fulfill({ status: 200,
    contentType: "text/html", body,
    headers: { "content-security-policy": contentSecurityPolicy, "cache-control": "no-store" } }));
  const layer = page.locator('#canvas [data-layer-id="name"]');
  const effect = layer.locator('[data-fx-type="split"]');
  const open = async (font: string, text: string, durationMs: number): Promise<void> => {
    scene = {
      canvas: { w: 1920, h: 1080 }, state: "normal", visual_ms: 8000, visible_ms: 8000,
      volume: 0, sound: null, tts: null,
      layers: [{
        id: "name", type: "text", x: 5, y: 10, w: 90, h: 20, z: 0, opacity: 1, enter: noMotion, exit: noMotion, text,
        style: { font, weight: 700, size_pct: 8, color: "#000000", stroke: null, shadow: null,
          align: "left", valign: "middle", max_lines: 2, bg: null },
        fx: { type: "split", duration_ms: durationMs, direction: "forward" }
      }]
    };
    await page.goto(`${baseURL}/__overlay-ligature-fixture`);
    await expect(layer).toBeVisible();
    expect(await page.evaluate(async (family) => {
      const loaded = await document.fonts.load(`700 86px "${family}"`);
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      document.body.style.background = "#ffffff";
      return loaded.length;
    }, font)).toBe(1);
  };
  const capture = async (): Promise<string> => (await page.screenshot({
    clip: { x: 0, y: 80, width: 1920, height: 280 }
  })).toString("base64");

  for (const [font, text] of [["Schibsted Grotesk", "AV staff"], ["Schibsted Grotesk", "Waffel Schiff"],
    ["Schibsted Grotesk", "Steffi office"], ["Commit Mono", "illi mmm www"],
    ["Schibsted Grotesk", "Tom\nAnna"]] as const) {
    await open(font, text, 4000);
    await expect(effect, `${font}: ${text}`).toHaveCount(1);
    // Freeze a fully revealed copy so the comparison does not depend on animation timing.
    await layer.evaluate((element) => {
      const copy = element.cloneNode(true) as HTMLElement;
      for (const glyph of copy.querySelectorAll<HTMLElement>("[data-fx-glyph]")) glyph.style.opacity = "1";
      element.replaceWith(copy);
    });
    const animated = await capture();
    await open(font, text, 200);
    await expect(effect).toHaveCount(0);
    await expect(layer).not.toHaveAttribute("data-fx-fallback");
    const settled = await capture();
    const comparison = await page.evaluate(async (images) => {
      const [left, right] = await Promise.all(images.map(async (image) => {
        const bytes = Uint8Array.from(atob(image), (character) => character.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      }));
      let ink = 0;
      let different = 0;
      for (let index = 0; index < left!.length; index += 4) {
        if (right![index]! < 128) ink += 1;
        if (Math.abs(left![index]! - right![index]!) > 16) different += 1;
      }
      return { ink, different };
    }, [animated, settled]);
    expect(comparison.ink, `${font}: ${text}`).toBeGreaterThan(1000);
    expect(comparison.different, `${font}: ${text}`).toBe(0);
  }
});

interface StageMessage {
  t: string;
  id?: string;
  delivery_id?: string;
  reason?: string;
}

interface StageProbe {
  /** Zeitpunkt des Aufbaus und Beginn jeder sichtbaren Phase der Szene, in ms seit Seitenstart. */
  builtAt: number[];
  shownAt: number[];
  shown: boolean;
  videoTime: number;
  played: HTMLMediaElement[];
  /** Je Bild: Zeit des ersten Videos und ob es zu sehen ist. */
  frames: Array<{ time: number; visible: boolean }>;
}

const stageBaseURL = process.env.E2E_PORT ? `http://localhost:${process.env.E2E_PORT}` : "http://localhost:22175";
const noStageMotion = { type: "none", delay_ms: 0, duration_ms: 0 };
let recordedVideo: Promise<{ body: Buffer; durationMs: number }> | null = null;

/** Nimmt einmal je Lauf ein kurzes WebM auf, damit keine Mediendatei im Repo liegt. */
function stageVideo(page: Page): Promise<{ body: Buffer; durationMs: number }> {
  recordedVideo ??= (async () => {
    await page.goto(`${stageBaseURL}/health`);
    return recordWebm(page);
  })();
  return recordedVideo;
}

function silentWav(durationMs: number): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * durationMs / 1000);
  const wav = Buffer.alloc(44 + samples, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

function stageScene(visibleMs: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: visibleMs, visible_ms: visibleMs,
    volume: 0.5, sound: null, tts: null,
    layers: [{
      id: "clip", type: "video", x: 0, y: 0, w: 50, h: 100, z: 0, opacity: 1, enter: noStageMotion, exit: noStageMotion,
      media: { url: "/__stage-media/clip.webm", kind: "video" }, fit: "contain", audio: false, loop: false
    }, {
      id: "name", type: "text", x: 50, y: 10, w: 50, h: 20, z: 1, opacity: 1, enter: noStageMotion, exit: noStageMotion,
      text: "Testname",
      style: { font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null,
        align: "left", valign: "middle", max_lines: 1, bg: null }
    }],
    ...extra
  };
}

/** Öffnet das Overlay mit nachgestelltem Server; `onMedia` beantwortet jede Anfrage unter /__stage-media/. */
async function openStage(page: Page, onMedia: (route: Route, requestIndex: number) => Promise<void>) {
  const { body, contentSecurityPolicy } = renderOverlayHtml(`stage-${crypto.randomUUID()}`, stageBaseURL);
  const sent: StageMessage[] = [];
  /** Empfangszeit jeder Nachricht in `sent`, nach der Uhr des Tests. */
  const sentAt: number[] = [];
  const sockets: WebSocketRoute[] = [];
  const stage = { sent, sentAt, sockets, pageLoads: 0, hellos: 0, onHello: (): void => {} };
  await page.addInitScript(() => {
    const probe = { builtAt: [] as number[], shownAt: [] as number[], shown: false, videoTime: 0,
      played: [] as HTMLMediaElement[], frames: [] as Array<{ time: number; visible: boolean }> };
    (window as unknown as { stageProbe: typeof probe }).stageProbe = probe;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) { probe.played.push(this); return play.call(this); };
    let built = false;
    const sample = (): void => {
      const layer = document.querySelector("#canvas .aw-layer");
      if (layer && !built) probe.builtAt.push(performance.now());
      built = layer !== null;
      const shown = layer !== null && getComputedStyle(layer).visibility === "visible";
      if (shown && !probe.shown) probe.shownAt.push(performance.now());
      probe.shown = shown;
      const video = document.querySelector<HTMLVideoElement>("#canvas video");
      if (video) probe.videoTime = Math.max(probe.videoTime, video.currentTime);
      if (video) probe.frames.push({ time: video.currentTime, visible: getComputedStyle(video).visibility === "visible" });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.routeWebSocket(/\/ws\?r=overlay(?:&|$)/u, (socket) => {
    sockets.push(socket);
    socket.onMessage((message) => {
      if (typeof message !== "string" || message === "ping") return;
      const value = JSON.parse(message) as StageMessage;
      if (value.t !== "hello") { sent.push(value); sentAt.push(Date.now()); return; }
      stage.hellos += 1;
      stage.onHello();
    });
  });
  let requests = 0;
  await page.route("**/__stage-media/*", (route) => onMedia(route, requests++));
  await page.route("**/__overlay-stage-fixture", (route) => {
    stage.pageLoads += 1;
    return route.fulfill({ status: 200, contentType: "text/html", body,
      headers: { "content-security-policy": contentSecurityPolicy, "cache-control": "no-store" } });
  });
  await page.goto(`${stageBaseURL}/__overlay-stage-fixture`);
  await expect.poll(() => stage.hellos).toBe(1);
  return Object.assign(stage, {
    alert(scene: Record<string, unknown>, deadlineMs: number, deliveryId = "delivery-1"): void {
      sockets.at(-1)!.send(JSON.stringify({ t: "alert", id: "alert-1", delivery_id: deliveryId, deadline_ms: deadlineMs, scene }));
    },
    probe: (): Promise<Pick<StageProbe, "builtAt" | "shownAt" | "videoTime">> => page.evaluate(() => {
      const { builtAt, shownAt, videoTime } = (window as unknown as { stageProbe: StageProbe }).stageProbe;
      return { builtAt, shownAt, videoTime };
    }),
    of: (type: string): StageMessage[] => sent.filter((message) => message.t === type),
    at: (type: string): number[] => sent.flatMap((message, index) => message.t === type ? [sentAt[index]!] : []),
    frames: (): Promise<StageProbe["frames"]> => page.evaluate(() =>
      (window as unknown as { stageProbe: StageProbe }).stageProbe.frames)
  });
}

/** Hält Medienanfragen fest, bis der Test sie freigibt. */
function mediaGate(): { opened: Promise<void>; open: () => void } {
  let open = (): void => {};
  const opened = new Promise<void>((done) => { open = done; });
  return { opened, open };
}

const webm = (body: Buffer) => ({ status: 200, contentType: "video/webm", body });

test.describe("gemeinsamer Start", () => {
  test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

  test("verzögertes Video unter 2 s läuft vollständig", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, async (route) => {
      await new Promise((done) => setTimeout(done, 1_000));
      await route.fulfill(webm(video.body));
    });
    stage.alert(stageScene(video.durationMs, { start_wait_ms: 2_000 }), video.durationMs + 4_000);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const probe = await stage.probe();
    expect(probe.shownAt).toHaveLength(1);
    const waited = probe.shownAt[0]! - probe.builtAt[0]!;
    expect(waited).toBeGreaterThan(900);
    expect(waited).toBeLessThan(1_900);
    expect(video.durationMs - probe.videoTime * 1_000).toBeLessThan(300);
  });

  test("nie ladendes Video: Text erscheint nach 2 s, Ende done", async ({ page }) => {
    const gate = mediaGate();
    const stage = await openStage(page, () => gate.opened);
    // Mehr als zwei Sekunden lässt das Overlay nie zu, auch wenn die Szene es verlangt.
    stage.alert(stageScene(800, { start_wait_ms: 9_000 }), 4_800);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const probe = await stage.probe();
    expect(probe.shownAt).toHaveLength(1);
    const waited = probe.shownAt[0]! - probe.builtAt[0]!;
    expect(waited).toBeGreaterThan(1_900);
    expect(waited).toBeLessThan(2_500);
    expect(stage.of("started")).toHaveLength(1);
  });

  test("Ladefehler beendet das Warten sofort", async ({ page }) => {
    const stage = await openStage(page, (route) => route.fulfill({ status: 404, body: "" }));
    stage.alert(stageScene(1_000, { start_wait_ms: 2_000 }), 5_000);
    await expect.poll(() => stage.of("done")).toMatchObject([{ reason: "ok" }]);
    const probe = await stage.probe();
    expect(probe.shownAt).toHaveLength(1);
    expect(probe.shownAt[0]! - probe.builtAt[0]!).toBeLessThan(1_000);
  });

  test("started kommt erst beim Beginn", async ({ page }) => {
    const video = await stageVideo(page);
    const gate = mediaGate();
    const stage = await openStage(page, async (route) => { await gate.opened; await route.fulfill(webm(video.body)); });
    stage.alert(stageScene(video.durationMs, { start_wait_ms: 2_000 }), video.durationMs + 4_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    await page.waitForTimeout(400);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeHidden();
    expect(await page.locator("#canvas video").evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
    expect(stage.sent).toEqual([]);
    gate.open();
    await expect.poll(() => stage.of("started"), { timeout: 1_500 })
      .toEqual([{ t: "started", id: "alert-1", delivery_id: "delivery-1" }]);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeVisible();
    // Auch ein stummes Video startet erst jetzt, dann aber wirklich.
    await expect.poll(async () => (await stage.probe()).videoTime).toBeGreaterThan(0.2);
    await expect.poll(() => stage.of("done"), { timeout: 5_000 }).toHaveLength(1);
    expect(stage.of("started")).toHaveLength(1);
  });

  test("Stopp in der Wartezeit lässt nichts erscheinen", async ({ page }) => {
    const video = await stageVideo(page);
    const gate = mediaGate();
    const stage = await openStage(page, async (route) => { await gate.opened; await route.fulfill(webm(video.body)); });
    stage.alert(stageScene(1_000, { start_wait_ms: 2_000 }), 5_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    stage.sockets[0]!.send(JSON.stringify({ t: "stop", delivery_id: "delivery-1" }));
    await expect.poll(() => stage.of("done")).toMatchObject([{ delivery_id: "delivery-1", reason: "stopped" }]);
    gate.open();
    await page.waitForTimeout(2_300);
    expect((await stage.probe()).shownAt).toEqual([]);
    expect(stage.sent).toHaveLength(1);
    await expect(page.locator("#canvas .aw-layer")).toHaveCount(0);

    // Die Leinwand bleibt für den nächsten Alert nicht verborgen.
    stage.alert(stageScene(500, { layers: [(stageScene(500).layers as unknown[])[1]] }), 2_500, "delivery-2");
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeVisible();
    await expect.poll(() => stage.of("done")).toHaveLength(2);
  });

  test("neuer Alert in der Wartezeit ersetzt den wartenden", async ({ page }) => {
    const gate = mediaGate();
    const stage = await openStage(page, () => gate.opened);
    stage.alert(stageScene(1_000, { start_wait_ms: 2_000 }), 5_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    stage.alert(stageScene(2_500), 4_500, "delivery-2");
    await expect.poll(() => stage.of("done"), { timeout: 6_000 }).toMatchObject([
      { delivery_id: "delivery-1", reason: "stopped" }, { delivery_id: "delivery-2", reason: "ok" }]);
    expect(stage.of("started")).toMatchObject([{ delivery_id: "delivery-2" }]);
    expect((await stage.probe()).shownAt).toHaveLength(1);
  });

  test("Frist zählt ab Empfang und greift auch in der Wartezeit", async ({ page }) => {
    const gate = mediaGate();
    const stage = await openStage(page, () => gate.opened);
    stage.alert(stageScene(1_000, { start_wait_ms: 2_000 }), 500);
    await expect.poll(() => stage.of("done")).toMatchObject([{ delivery_id: "delivery-1", reason: "timeout" }]);
    await page.waitForTimeout(1_800);
    expect((await stage.probe()).shownAt).toEqual([]);
    expect(stage.of("started")).toEqual([]);

    const before = Date.now();
    stage.alert(stageScene(5_000, { start_wait_ms: 1_000 }), 2_000, "delivery-2");
    await expect.poll(() => stage.of("done"), { timeout: 5_000, intervals: [50] }).toHaveLength(2);
    expect(stage.of("done")[1]).toMatchObject({ delivery_id: "delivery-2", reason: "timeout" });
    expect(stage.of("started")).toHaveLength(1);
    expect(Date.now() - before).toBeLessThan(2_700);
  });

  test("Verbindungsabbruch in der Wartezeit: nach der Neuzustellung genau eine sichtbare Wiedergabe", async ({ page }) => {
    const video = await stageVideo(page);
    const gate = mediaGate();
    const stage = await openStage(page, async (route, index) => {
      if (index === 0) await gate.opened;
      await route.fulfill(webm(video.body));
    });
    const scene = stageScene(video.durationMs, { start_wait_ms: 2_000 });
    stage.onHello = () => stage.alert(scene, video.durationMs + 4_000, "delivery-2");
    stage.alert(scene, video.durationMs + 4_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    await stage.sockets[0]!.close({ code: 4000, reason: "fixture reconnect" });
    await expect(page.locator("#canvas .aw-layer")).toHaveCount(0);
    gate.open();
    await expect.poll(() => stage.of("done"), { timeout: 8_000 }).toHaveLength(1);
    await page.waitForTimeout(500);
    expect(stage.sockets).toHaveLength(2);
    expect(stage.sent).toEqual([
      { t: "started", id: "alert-1", delivery_id: "delivery-2" },
      { t: "done", id: "alert-1", delivery_id: "delivery-2", reason: "ok" }
    ]);
    expect((await stage.probe()).shownAt).toHaveLength(1);
  });

  for (const withWait of [true, false]) {
    test(`Verbindungsabbruch nach dem Beginn${withWait ? "" : " (ohne start_wait_ms)"}: Wiedergabe läuft weiter, started wird wiederholt, genau ein done`, async ({ page }) => {
      const video = await stageVideo(page);
      const stage = await openStage(page, (route) => route.fulfill(webm(video.body)));
      const visibleMs = 3_000;
      stage.alert(stageScene(visibleMs, withWait ? { start_wait_ms: 2_000 } : {}), visibleMs + 4_000);
      await expect.poll(() => stage.of("started"), { timeout: 4_000 })
        .toEqual([{ t: "started", id: "alert-1", delivery_id: "delivery-1" }]);
      await stage.sockets[0]!.close({ code: 4000, reason: "fixture reconnect" });
      await expect.poll(() => stage.hellos, { timeout: 5_000 }).toBe(2);
      // Die Szene bleibt stehen, nichts beginnt von vorn, und der Beginn wird nachgemeldet.
      await expect(page.locator('#canvas [data-layer-id="name"]')).toBeVisible();
      await expect.poll(() => stage.of("started"), { timeout: 2_000 }).toHaveLength(2);
      expect(stage.of("started")[1]).toEqual({ t: "started", id: "alert-1", delivery_id: "delivery-1" });
      await expect.poll(() => stage.of("done"), { timeout: 8_000 })
        .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
      await page.waitForTimeout(500);
      expect(stage.of("done")).toHaveLength(1);
      expect(stage.of("started")).toHaveLength(2);
      expect((await stage.probe()).shownAt).toHaveLength(1);
    });
  }

  test("zwei Videos und Sound: der Sound schweigt in der Wartezeit und beginnt mit den Videos", async ({ page }) => {
    const video = await stageVideo(page);
    const gate = mediaGate();
    const stage = await openStage(page, async (route) => {
      if (route.request().url().includes("sound.wav")) { await route.fulfill({ status: 200, contentType: "audio/wav", body: silentWav(4_000) }); return; }
      await gate.opened;
      await route.fulfill(webm(video.body));
    });
    await page.mouse.click(5, 5);
    const [first, name] = stageScene(video.durationMs).layers as Array<Record<string, unknown>>;
    const second = { ...first, id: "clip2", x: 50, media: { url: "/__stage-media/clip2.webm", kind: "video" } };
    stage.alert(stageScene(video.durationMs, { layers: [first, second, name], start_wait_ms: 2_000,
      sound: { url: "/__stage-media/sound.wav", ms: video.durationMs } }), video.durationMs + 6_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    await page.waitForTimeout(600);
    const waiting = await page.evaluate(() => (window as unknown as { stageProbe: StageProbe }).stageProbe.played
      .map((element) => element.tagName));
    expect(waiting.filter((tag) => tag === "AUDIO")).toEqual([]);
    expect(stage.of("started")).toEqual([]);

    gate.open();
    await expect.poll(() => stage.of("started"), { timeout: 2_500 }).toHaveLength(1);
    await expect.poll(async () => page.evaluate(() => (window as unknown as { stageProbe: StageProbe }).stageProbe.played
      .filter((element) => element.tagName === "AUDIO").length)).toBe(1);
    const times = await page.evaluate(() => {
      const played = (window as unknown as { stageProbe: StageProbe }).stageProbe.played;
      return { audio: played.find((element) => element.tagName === "AUDIO")!.currentTime,
        videos: [...document.querySelectorAll<HTMLVideoElement>("#canvas video")].map((element) => element.currentTime) };
    });
    expect(times.videos).toHaveLength(2);
    // Beide Videos und der Sound laufen erst jetzt, im Gleichschritt.
    for (const time of times.videos) expect(Math.abs(time - times.audio)).toBeLessThan(0.5);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 }).toMatchObject([{ reason: "ok" }]);
  });

  test("Beginn ohne sendefähige Verbindung verwirft den Alert statt doppelt zu spielen", async ({ page }) => {
    const video = await stageVideo(page);
    const gate = mediaGate();
    const stage = await openStage(page, async (route) => { await gate.opened; await route.fulfill(webm(video.body)); });
    stage.alert(stageScene(1_000, { start_wait_ms: 2_000 }), 5_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    // Die Verbindung schließt gerade, das close-Ereignis steht noch aus: Senden schlägt fehl.
    await page.evaluate(() => {
      const prototype = WebSocket.prototype as { send: unknown; original?: unknown };
      prototype.original = prototype.send;
      prototype.send = () => { throw new Error("closing"); };
    });
    gate.open();
    await expect(page.locator("#canvas .aw-layer")).toHaveCount(0);
    await page.evaluate(() => {
      const prototype = WebSocket.prototype as { send: unknown; original?: unknown };
      prototype.send = prototype.original;
    });
    await stage.sockets[0]!.close({ code: 4000, reason: "fixture reconnect" });
    await expect.poll(() => stage.hellos, { timeout: 5_000 }).toBe(2);
    await page.waitForTimeout(300);
    expect(stage.sent).toEqual([]);
    expect((await stage.probe()).shownAt).toEqual([]);
  });

  test("Neuladen wartet auch auf einen Alert in der Wartezeit", async ({ page }) => {
    const gate = mediaGate();
    const stage = await openStage(page, () => gate.opened);
    stage.alert(stageScene(1_000, { start_wait_ms: 2_000 }), 5_000);
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeAttached();
    stage.sockets[0]!.send(JSON.stringify({ t: "topfi_config", version: 1, scene: { w: 1920, h: 1080 },
      src: "https://topfi.example/widget" }));
    await page.waitForTimeout(400);
    expect(stage.pageLoads).toBe(1);
    stage.sockets[0]!.send(JSON.stringify({ t: "stop", delivery_id: "delivery-1" }));
    await expect.poll(() => stage.pageLoads).toBe(2);
    expect(stage.of("done")).toMatchObject([{ reason: "stopped" }]);
  });

  test("Sound länger als ms endet mit done statt timeout", async ({ page }) => {
    const stage = await openStage(page, (route) => route.fulfill({ status: 200, contentType: "audio/wav",
      body: silentWav(4_000) }));
    await page.mouse.click(5, 5);
    const layers = [(stageScene(1_000).layers as unknown[])[1]];
    stage.alert(stageScene(1_000, { layers, sound: { url: "/__stage-media/sound.wav", ms: 1_000 } }), 3_000);
    await expect.poll(() => stage.of("done"), { timeout: 5_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const sound = await page.evaluate(() => {
      const [element, ...others] = (window as unknown as { stageProbe: StageProbe }).stageProbe.played;
      return { others: others.length, paused: element!.paused, time: element!.currentTime };
    });
    expect(sound.others).toBe(0);
    expect(sound.paused).toBe(true);
    // Er lief wirklich und wurde abgeschnitten, nicht schon beim Start verworfen.
    expect(sound.time).toBeGreaterThan(0.5);
    expect(sound.time).toBeLessThan(1.5);
  });

  test("ohne neue Felder startet die Szene sofort", async ({ page }) => {
    const gate = mediaGate();
    const stage = await openStage(page, () => gate.opened);
    stage.alert(stageScene(1_000), 3_000);
    await expect.poll(() => stage.of("done")).toMatchObject([{ reason: "ok" }]);
    expect(stage.of("started")).toHaveLength(1);
    const probe = await stage.probe();
    expect(probe.shownAt).toHaveLength(1);
    expect(probe.shownAt[0]! - probe.builtAt[0]!).toBeLessThan(50);
  });

  test("Vorladen mit full lädt das Video ganz", async ({ page }) => {
    const stage = await openStage(page, (route) => route.fulfill({ status: 404, body: "" }));
    const preloads = await page.evaluateHandle(() => {
      const created: HTMLMediaElement[] = [];
      const create = document.createElement.bind(document);
      document.createElement = ((name: string) => {
        const element = create(name);
        if (element instanceof HTMLMediaElement) created.push(element);
        return element;
      }) as typeof document.createElement;
      return created;
    });
    stage.sockets[0]!.send(JSON.stringify({ t: "prefetch", media: [
      { url: "/__stage-media/next.webm", kind: "video", full: true },
      { url: "/__stage-media/other.webm", kind: "video" },
      { url: "/__stage-media/sound.wav", kind: "audio" }] }));
    await expect.poll(() => preloads.evaluate((created) => created.map((element) => element.preload)))
      .toEqual(["auto", "metadata", "auto"]);
  });
});

function trimmedScene(visibleMs: number, trim: { start_ms: number; end_ms: number | null }, loop: boolean,
  extra: Record<string, unknown> = {}): Record<string, unknown> {
  const [clip, name] = stageScene(visibleMs).layers as Array<Record<string, unknown>>;
  return stageScene(visibleMs, {
    layers: [{ ...clip, loop, media: { url: "/__stage-media/clip.webm", kind: "video", trim } }, name], ...extra
  });
}

/** Bilder, in denen das Video zu sehen war. */
const shownFrames = (frames: StageProbe["frames"]) => frames.filter((frame) => frame.visible);
/** Eine Bildzeit gilt als im Ausschnitt, wenn sie höchstens zwei Bilder (30 fps) daneben liegt. */
const frameSlack = 0.07;

test.describe("Zuschnitt im Overlay", () => {
  test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

  test("plays only the trimmed range and loops inside it", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    stage.alert(trimmedScene(3_000, { start_ms: 400, end_ms: 1_100 }, true, { start_wait_ms: 2_000 }), 7_000);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const shown = shownFrames(await stage.frames());
    expect(shown.length).toBeGreaterThan(20);
    for (const frame of shown) {
      expect(frame.time).toBeGreaterThanOrEqual(0.4 - frameSlack);
      expect(frame.time).toBeLessThanOrEqual(1.1 + frameSlack);
    }
    expect(shown[0]!.time).toBeLessThan(0.4 + frameSlack);
    // Drei Sekunden bei 0,7 s Ausschnitt: mindestens zwei Sprünge zurück an den Start.
    const wraps = shown.filter((frame, index) => index > 0 && frame.time < shown[index - 1]!.time - 0.3);
    expect(wraps.length).toBeGreaterThanOrEqual(2);
  });

  test("waits for a slow seek before the clock starts", async ({ page }) => {
    const video = await stageVideo(page);
    let releasedAt = 0;
    const stage = await openStage(page, rangeMedia(video.body, {
      firstBytes: Math.floor(video.body.length / 4),
      // Der Sprung an den Start braucht 800 ms, die Startreserve 2 s reicht.
      later: async () => { await new Promise((done) => setTimeout(done, 800)); releasedAt ||= Date.now(); }
    }));
    stage.alert(trimmedScene(1_500, { start_ms: 900, end_ms: 1_400 }, false, { start_wait_ms: 2_000 }), 5_500);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    expect(releasedAt).toBeGreaterThan(0);
    expect(stage.at("started")[0]).toBeGreaterThan(releasedAt);
    const shown = shownFrames(await stage.frames());
    // Der Ausschnitt ist ganz zu sehen: vom Start bis an sein Ende, nichts davor oder dahinter.
    expect(shown[0]!.time).toBeLessThan(0.9 + frameSlack);
    expect(Math.max(...shown.map((frame) => frame.time))).toBeGreaterThan(1.4 - frameSlack);
    for (const frame of shown) {
      expect(frame.time).toBeGreaterThanOrEqual(0.9 - frameSlack);
      expect(frame.time).toBeLessThanOrEqual(1.4 + frameSlack);
    }
  });

  test("starts the clock when the wait runs out", async ({ page }) => {
    const video = await stageVideo(page);
    const gate = mediaGate();
    const stage = await openStage(page, rangeMedia(video.body, {
      firstBytes: Math.floor(video.body.length / 4), later: () => gate.opened
    }));
    const sentAt = Date.now();
    stage.alert(trimmedScene(2_000, { start_ms: 900, end_ms: 1_400 }, true, { start_wait_ms: 2_000 }), 6_000);
    await expect.poll(() => stage.of("started"), { timeout: 4_000 }).toHaveLength(1);
    const startedAt = stage.at("started")[0]!;
    expect(startedAt - sentAt).toBeGreaterThan(1_900);
    expect(startedAt - sentAt).toBeLessThan(2_600);
    // Die Uhr läuft, das Video bleibt unsichtbar, bis es an seinem Start steht.
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeVisible();
    expect(shownFrames(await stage.frames())).toEqual([]);
    gate.open();
    await expect.poll(() => stage.of("done"), { timeout: 4_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - startedAt;
    expect(doneAfter).toBeGreaterThan(1_900);
    expect(doneAfter).toBeLessThan(2_600);
    for (const frame of shownFrames(await stage.frames())) {
      expect(frame.time).toBeGreaterThanOrEqual(0.9 - frameSlack);
      expect(frame.time).toBeLessThanOrEqual(1.4 + frameSlack);
    }
  });

  test("runs the scene without a video whose clip is empty", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    stage.alert(trimmedScene(1_500, { start_ms: 5_000, end_ms: null }, false, { start_wait_ms: 2_000 }), 5_500);
    await expect(page.locator("#canvas video")).toHaveAttribute("data-trim-error", "empty");
    await expect(page.locator('#canvas [data-layer-id="name"]')).toBeVisible();
    await expect.poll(() => stage.of("done"), { timeout: 6_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(1_400);
    expect(doneAfter).toBeLessThan(2_000);
    expect(shownFrames(await stage.frames())).toEqual([]);
  });

  test("finishes early when the file ends before an estimated end", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    // Genaue Dauer mit unbekannter Dateilänge: 8 s sind nur die Obergrenze, die Datei endet nach rund 1,5 s.
    stage.alert(trimmedScene(8_000, { start_ms: 0, end_ms: 8_000 }, false,
      { start_wait_ms: 2_000, end_uncertain: true, early_end: { layers: ["clip"], min_ms: 0 } }), 12_000);
    await expect.poll(() => stage.of("done"), { timeout: 6_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(video.durationMs - 300);
    expect(doneAfter).toBeLessThan(video.durationMs + 1_000);
  });

  /** Szene mit einem zweiten zugeschnittenen Video `extra`, das nach dem Dateiende (rund 1,5 s) stehen bleibt. */
  function twoClipScene(visibleMs: number, clipLoop: boolean, extra: Record<string, unknown>): Record<string, unknown> {
    const scene = trimmedScene(visibleMs, { start_ms: 0, end_ms: 8_000 }, clipLoop, { start_wait_ms: 2_000, ...extra });
    const [clip, name] = scene.layers as Array<Record<string, unknown>>;
    const other = { ...clip, id: "extra", x: 50, loop: false };
    return { ...scene, layers: [clip, other, name] };
  }

  test("ends early only by the layers the scene names", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    // Das maßgebliche Video wiederholt sich und endet nie; das Ende des Zusatzvideos beendet den Alert nicht.
    stage.alert(twoClipScene(4_000, true, { end_uncertain: true, early_end: { layers: ["clip"], min_ms: 0 } }), 8_000);
    await expect.poll(() => stage.of("done"), { timeout: 7_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(3_800);
    expect(doneAfter).toBeLessThan(4_600);
  });

  test("ends early no sooner than the other deciding videos need", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    stage.alert(twoClipScene(6_000, false, { end_uncertain: true, early_end: { layers: ["clip", "extra"], min_ms: 3_000 } }),
      10_000);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(2_800);
    expect(doneAfter).toBeLessThan(3_800);
  });

  test("counts a clip held at its trim end as ended", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    // `clip` hält an seiner Schnittkante bei 0,8 s, `extra` endet mit der Datei nach rund 1,5 s statt bei 8 s.
    const scene = twoClipScene(8_000, false, { end_uncertain: true, early_end: { layers: ["clip", "extra"], min_ms: 0 } });
    const [clip, ...rest] = scene.layers as Array<Record<string, unknown>>;
    const held = { ...clip, media: { ...(clip!.media as Record<string, unknown>), trim: { start_ms: 0, end_ms: 800 } } };
    stage.alert({ ...scene, layers: [held, ...rest] }, 12_000);
    await expect.poll(() => stage.of("done"), { timeout: 6_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(video.durationMs - 300);
    expect(doneAfter).toBeLessThan(video.durationMs + 1_000);
  });

  test("never ends early without the named layers", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, rangeMedia(video.body));
    // Eine Szene aus einem gespeicherten Stand ohne `early_end`: lieber bis zur Obergrenze als zu früh.
    stage.alert(trimmedScene(4_000, { start_ms: 0, end_ms: 8_000 }, false, { start_wait_ms: 2_000, end_uncertain: true }),
      8_000);
    await expect.poll(() => stage.of("done"), { timeout: 7_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(3_800);
    expect(doneAfter).toBeLessThan(4_600);
  });

  test("ends sound and speech at audio_end_ms", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, async (route) => {
      if (route.request().url().includes("sound.wav")) {
        await route.fulfill({ status: 200, contentType: "audio/wav", body: silentWav(5_000) });
        return;
      }
      await rangeMedia(video.body)(route);
    });
    await page.mouse.click(5, 5);
    // Start im Zuschnitt ohne genaue Dauer: der Sound hat keine Länge, `audio_end_ms` beendet ihn mit der Szene.
    stage.alert(trimmedScene(1_500, { start_ms: 400, end_ms: null }, true, {
      start_wait_ms: 2_000, audio_end_ms: 1_500, sound: { url: "/__stage-media/sound.wav" } }), 9_000);
    await expect.poll(() => stage.of("done"), { timeout: 6_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeLessThan(2_000);
    const sound = await page.evaluate(() => {
      const element = (window as unknown as { stageProbe: StageProbe }).stageProbe.played
        .find((item) => item.tagName === "AUDIO")!;
      return { paused: element.paused, time: element.currentTime };
    });
    expect(sound.paused).toBe(true);
    expect(sound.time).toBeGreaterThan(1);
    expect(sound.time).toBeLessThan(2);
  });

  test("lets a long sound finish after a pure end trim", async ({ page }) => {
    const video = await stageVideo(page);
    const stage = await openStage(page, async (route) => {
      if (route.request().url().includes("sound.wav")) {
        await route.fulfill({ status: 200, contentType: "audio/wav", body: silentWav(4_000) });
        return;
      }
      await rangeMedia(video.body)(route);
    });
    await page.mouse.click(5, 5);
    // Feste Dauer 2 s, Video auf 1 s gekürzt, Sound ohne Längenangabe: Die Frist kommt wie ohne Zuschnitt aus der
    // Dateilänge des Videos (hier 30 s angenommen), der Sound läuft deshalb ganz.
    stage.alert(trimmedScene(2_000, { start_ms: 0, end_ms: 1_000 }, false,
      { sound: { url: "/__stage-media/sound.wav" } }), 32_000);
    await expect.poll(() => stage.of("done"), { timeout: 8_000 })
      .toEqual([{ t: "done", id: "alert-1", delivery_id: "delivery-1", reason: "ok" }]);
    const doneAfter = stage.at("done")[0]! - stage.at("started")[0]!;
    expect(doneAfter).toBeGreaterThan(3_700);
    const sound = await page.evaluate(() => (window as unknown as { stageProbe: StageProbe }).stageProbe.played
      .find((item) => item.tagName === "AUDIO")!.ended);
    expect(sound).toBe(true);
    for (const frame of shownFrames(await stage.frames())) expect(frame.time).toBeLessThanOrEqual(1 + frameSlack);
  });
});

test.describe("Zwei Textfarben", () => {
  const VALUE = "#e9a23b";
  const VALUE_RGB = "rgb(233, 162, 59)";
  const text = "Raider42s subt AVATAR im 12. Monat und erzählt dazu eine sehr lange Geschichte, die nicht mehr in zwei Zeilen passt.";
  /** Mitten im Wort, in einem Paar mit Unterschneidung und über den Zeilenumbruch hinweg. */
  const ranges = [[0, 8], [16, 19], [25, 27], [39, 60]];
  const layer = (id: string, y: number, extra: Record<string, unknown> = {}, style: Record<string, unknown> = {}) => ({
    id, type: "text", x: 5, y, w: 60, h: 30, z: 0, opacity: 1, enter: noStageMotion, exit: noStageMotion, text,
    style: { font: "Schibsted Grotesk", weight: 700, size_pct: 6, color: "#ece9e2", stroke: { color: "#17181b", width_pct: 0.3 },
      shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null, ...style }, ...extra
  });

  async function show(page: Page, layers: unknown[]): Promise<void> {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const stage = await openStage(page, (route) => route.abort());
    // Vor der Szene, damit Effekte mit der richtigen Schrift messen.
    expect(await page.evaluate(async () => {
      const loaded = await document.fonts.load('700 65px "Schibsted Grotesk"');
      return loaded.length;
    })).toBe(1);
    stage.alert({ ...stageScene(20_000), canvas: { w: 1920, h: 1080 }, layers }, 25_000);
    await expect(page.locator("#canvas .aw-layer")).toHaveCount(layers.length);
    await expect(page.locator("#canvas .aw-layer").first()).toBeVisible();
  }

  /** Lage jedes Zeichens und Maße des Textes, bezogen auf die Ebene. */
  const metrics = (page: Page, id: string) => page.locator(`#canvas [data-layer-id="${id}"]`).evaluate((element) => {
    const origin = element.getBoundingClientRect();
    const shown = element.querySelector<HTMLElement>(":scope > span")!;
    const relative = ({ left, top, width, height }: DOMRect) =>
      [left - origin.left, top - origin.top, width, height].map((value) => Math.round(value * 100) / 100);
    const characters: number[][] = [];
    const walker = document.createTreeWalker(shown, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let index = 0; index < node.textContent!.length; index += 1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        characters.push(relative(range.getBoundingClientRect()));
      }
    }
    return { box: relative(shown.getBoundingClientRect()), fontSize: getComputedStyle(shown).fontSize, scrollHeight: shown.scrollHeight,
      content: shown.textContent, characters };
  });

  test("Umbruch, Größe, Kürzung und Kontur bleiben gleich", async ({ page }) => {
    await show(page, [layer("eine", 5), layer("zwei", 40, { inserted: { color: VALUE, ranges } })]);
    const single = await metrics(page, "eine");
    const double = await metrics(page, "zwei");
    expect(double).toEqual(single);
    expect(single.characters).toHaveLength(text.length);
    expect(single.scrollHeight).toBeGreaterThan(single.box[3]!);
    const colored = page.locator('#canvas [data-layer-id="zwei"] > span > span');
    await expect(colored).toHaveText(["Raider42", "VAT", "12", text.slice(39, 60)]);
    for (const span of await colored.all()) await expect(span).toHaveCSS("color", VALUE_RGB);

    // Mit gleicher Farbe an beiden Stellen darf kein Bildpunkt abweichen, auch nicht an der Kontur.
    await colored.evaluateAll((spans) => { for (const span of spans) (span as HTMLElement).style.color = "#ece9e2"; });
    const shots = await Promise.all(["eine", "zwei"].map(async (id) =>
      (await page.locator(`#canvas [data-layer-id="${id}"]`).screenshot()).toString("base64")));
    expect(shots[1] === shots[0]).toBe(true);
  });

  test("HTML in einem Namen bleibt Text", async ({ page }) => {
    const name = '<img src=x onerror="window.hit=1">';
    await show(page, [layer("name", 5, { text: `${name} ist da`, inserted: { color: VALUE, ranges: [[0, name.length]] } })]);
    await expect(page.locator('#canvas [data-layer-id="name"] > span')).toHaveText(`${name} ist da`);
    await expect(page.locator("#canvas img")).toHaveCount(0);
  });

  test("Alle Texteffekte zeigen beide Farben", async ({ page }) => {
    const short = "Raider42 im 12. Monat";
    const inserted = { color: VALUE, ranges: [[0, 8], [12, 14]] };
    const effects = {
      shiny: { type: "shiny", color: "#ffffff", period_ms: 1800, direction: "forward" },
      split: { type: "split", duration_ms: 4000, direction: "forward" },
      decrypt: { type: "decrypt", duration_ms: 4000, direction: "forward" },
      wave: { type: "wave", amplitude_em: 0.12, period_ms: 1600, direction: "forward" }
    };
    await show(page, Object.entries(effects).map(([id, fx], index) =>
      layer(id, index * 20, { h: 18, text: short, inserted, fx }, { max_lines: 1 })));
    for (const id of Object.keys(effects)) {
      const element = page.locator(`#canvas [data-layer-id="${id}"]`);
      await expect(element.locator("[data-fx-type]"), id).toHaveCount(1);
      await expect(element, id).not.toHaveAttribute("data-fx-fallback");
      if (id === "shiny") {
        await expect(element.locator(":scope > span > span")).toHaveText(["Raider42", "12"]);
        // Der Lichtstreifen läuft über den ganzen Text, die Farben darunter bleiben stehen.
        expect(await element.locator('[data-fx-type="shiny"] > span > span').first().evaluate((span) =>
          getComputedStyle(span).webkitTextFillColor)).toBe("rgba(0, 0, 0, 0)");
        continue;
      }
      const colors = await element.locator("[data-fx-glyph]").evaluateAll((glyphs) => glyphs.map((glyph) => getComputedStyle(glyph).color));
      expect(colors, id).toEqual([...short.replaceAll(" ", "")].map((_character, index) =>
        index < 8 || index === 10 || index === 11 ? VALUE_RGB : "rgb(236, 233, 226)"));
    }
    for (const id of ["split", "decrypt"]) {
      const element = page.locator(`#canvas [data-layer-id="${id}"]`);
      await expect(element.locator("[data-fx-type]"), id).toHaveCount(0, { timeout: 8_000 });
      await expect(element.locator(":scope > span > span"), id).toHaveText(["Raider42", "12"]);
    }
  });
});

test("captures a Topfi rule variant and the write-only secrets panel at desktop and phone sizes", async ({ page }) => {
  const port = process.env.E2E_PORT ?? "22175";
  const origin = `http://localhost:${port}`;
  const sessionResponse = await page.context().request.post("/__test/session", { headers: { origin } });
  const body = await sessionResponse.text();
  expect(sessionResponse.ok(), `${sessionResponse.status()}: ${body}`).toBeTruthy();
  const cookie = sessionResponse.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1), url: `https://localhost:${port}`,
    secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  await page.route(/\/api\/channels$/u, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ channels: [{
      channelId: "4567", login: "e2e_channel", displayName: "E2E Channel", status: "active", role: "admin"
    }] }) });
  });
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`${origin}/settings/4567`);
    await expect(page.locator("[data-current-section]")).toHaveText("Pult");
    await openView(page, "rules");
    await openLine(page);
    await page.locator('[data-rule-tabs] [data-event="alertwerk.sub"]').click();
    await page.locator("[data-rule-template]").click();
    await page.locator('[data-template-kind="Topfi teilweise"]').click();
    await expect(page.locator('[data-choice-actions] [aria-label="Aktion"]').first())
      .toHaveValue("topfi");
    const fallbackAlert = page.getByRole("combobox", { name: "Ersatz-Alert" });
    const afterBusy = page.getByRole("combobox", { name: "Wenn Topfi belegt" });
    await expect(fallbackAlert).toBeVisible();
    await expect(afterBusy.locator('option[value="fallback"]')).toHaveText("Wenn belegt: Ersatz spielen");
    await expect(afterBusy).toHaveValue("fallback");
    await expect(afterBusy.locator('option[value="retopfi"]')).toHaveText("Wenn belegt: später Topfi");
    if (viewport.width >= 1440) {
      const actionType = await page.locator('[data-choice-actions] [aria-label="Aktion"]')
        .first().boundingBox();
      const fallbackBox = await fallbackAlert.boundingBox();
      const afterBusyBox = await afterBusy.boundingBox();
      expect(Math.abs((actionType?.y ?? 0) + (actionType?.height ?? 0) -
        ((fallbackBox?.y ?? 0) + (fallbackBox?.height ?? 0)))).toBeLessThan(2);
      // „Wenn belegt“ steht direkt unter dem Ersatz-Alert.
      expect(Math.abs((afterBusyBox?.x ?? 0) - (fallbackBox?.x ?? 0))).toBeLessThan(2);
      expect((afterBusyBox?.y ?? 0)).toBeGreaterThanOrEqual((fallbackBox?.y ?? 0) + (fallbackBox?.height ?? 0));
    } else {
      const actionType = await page.locator('[data-choice-actions] [aria-label="Aktion"]')
        .first().boundingBox();
      const fallbackBox = await fallbackAlert.boundingBox();
      expect((fallbackBox?.y ?? 0)).toBeGreaterThan((actionType?.y ?? 0) + (actionType?.height ?? 0));
      const afterBusyBox = await afterBusy.boundingBox();
      expect((afterBusyBox?.y ?? 0)).toBeGreaterThan((fallbackBox?.y ?? 0) + (fallbackBox?.height ?? 0));
    }
    const topfiHint = page.locator("[data-choice-row]").filter({ has: page.locator("[data-topfi-after-busy]") })
      .locator(".satz-choice-hint");
    await expect(topfiHint).toBeVisible();
    await expect(topfiHint)
      .toHaveText("Ist Topfi nicht bereit, spielt der Ersatz-Alert.");
    const ruleFieldsFit = await page.locator("[data-choice-actions] .satz-playback-config .satz-select").evaluateAll((fields) =>
      fields.map((field) => field.scrollWidth <= field.clientWidth));
    expect(ruleFieldsFit).toHaveLength(3);
    expect(ruleFieldsFit.every(Boolean)).toBe(true);
    const topfiHintBox = await topfiHint.boundingBox();
    expect(topfiHintBox?.height ?? 0).toBeGreaterThanOrEqual(16);
    await expect(page.locator("[data-rule-template-menu]")).toBeHidden();
    await page.locator(".rule-editor").scrollIntoViewIfNeeded();
    const rulePath = resolve(output, `topfi-rule-editor-${viewport.width}x${viewport.height}.png`);
    if (process.env.CAPTURE_SETTINGS_SHOTS) await page.screenshot({ path: rulePath });

    await openView(page, "topfi");
    await expect(page.locator('[data-section="topfi"]')).toHaveAttribute("aria-current", "page");
    await expect(page.locator('.rail a[aria-current="page"]')).toHaveCount(1);
    await expect(page.locator('.place-switch a[aria-current="page"]')).toHaveCount(1);
    const picked = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--color-picked)";
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    await expect(page.locator('[data-section="connection"]')).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator('[data-section="topfi"]')).toHaveCSS("background-color", picked);
    await expect(page.locator("[data-current-section]")).toHaveText("Topfi");
    const secrets = page.locator("[data-topfi-secrets]");
    await expect(secrets).toBeVisible();
    await expect(page.locator("[data-topfi-overlay-url]")).toHaveValue("");
    await expect(page.locator("[data-topfi-api-url]")).toHaveValue("");
    await expect(page.locator("[data-topfi-api-key]")).toHaveValue("");
    await expect(secrets).toContainText("Gespeicherte Werte sind nicht auslesbar.");
    if (viewport.width >= 1440) {
      const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
      const settings = await boxOf(page.locator(".topfi-settings"));
      const status = await boxOf(page.locator("[data-topfi-status]"));
      const card = await boxOf(secrets);
      const check = await boxOf(page.locator("[data-panel=topfi] [data-topfi-check]"));
      const place = await boxOf(page.locator("[data-panel=topfi] [data-topfi-place]"));
      // Strecke oben, darunter links die Einstellungen mit den Zugangsdaten, rechts die Vorschau.
      expect(status.y + status.height).toBeLessThanOrEqual(settings.y);
      expect(card.y).toBeGreaterThanOrEqual(check.y + check.height);
      expect(check.x + check.width).toBeLessThanOrEqual(settings.x + settings.width);
      expect(place.x).toBeGreaterThanOrEqual(settings.x + settings.width);
      await page.evaluate(() => { document.documentElement.scrollTop = 0; document.body.scrollTop = 0; });
    } else await secrets.scrollIntoViewIfNeeded();
    const settingsPath = resolve(output, `topfi-settings-secrets-${viewport.width}x${viewport.height}.png`);
    if (process.env.CAPTURE_SETTINGS_SHOTS) await page.screenshot({ path: settingsPath });
    if (viewport.width < 1440) {
      // Das Bild oben zeigt die Karte „Topfi“ mit Schalter und Hinweis, die das untere nicht erfasst.
      await page.evaluate(() => { document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
        document.querySelector(".workspace-main")?.scrollTo(0, 0); });
      const topPath = resolve(output, `topfi-settings-top-${viewport.width}x${viewport.height}.png`);
      if (process.env.CAPTURE_SETTINGS_SHOTS) await page.screenshot({ path: topPath });
    }
  }
});
