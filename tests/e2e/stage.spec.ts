import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { COMPOSITION_PRESETS } from "../../src/composition-presets";
import { renderOverlayHtml, topfiFrameSource } from "../../src/stage";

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
    await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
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
      expect(Math.abs((actionType?.y ?? 0) + (actionType?.height ?? 0) -
        ((afterBusyBox?.y ?? 0) + (afterBusyBox?.height ?? 0)))).toBeLessThan(2);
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

    await page.locator('[role="tab"][data-section="topfi"]').click();
    const topfiTab = page.locator('[role="tab"][data-section="topfi"]');
    const rulesTab = page.locator('[role="tab"][data-section="rules"]');
    await expect(topfiTab).toHaveAttribute("aria-selected", "true");
    await expect(rulesTab).toHaveAttribute("aria-selected", "false");
    await expect(page.locator('.side-nav [role="tab"][aria-selected="true"]')).toHaveCount(1);
    await expect(rulesTab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(topfiTab).toHaveCSS("background-color", "rgb(41, 44, 49)");
    await expect(page.locator("[data-current-section]")).toHaveText("Topfi");
    await expect(page.locator(".topfi-secret-editor")).toBeVisible();
    await expect(page.locator("[data-topfi-overlay-url]")).toHaveValue("");
    await expect(page.locator("[data-topfi-api-url]")).toHaveValue("");
    await expect(page.locator("[data-topfi-api-key]")).toHaveValue("");
    await expect(page.locator(".topfi-secret-editor")).toContainText("Gespeicherte Werte sind nicht auslesbar.");
    if (viewport.width >= 1440) {
      const heading = await page.locator("[data-panel=topfi] .card-head h2").boundingBox();
      const status = await page.locator("[data-topfi-status]").boundingBox();
      const check = await page.locator("[data-topfi-check]").boundingBox();
      const slot = await page.locator("[data-topfi-status-slot]").boundingBox();
      expect(status?.width).toBeLessThan(196);
      expect(slot?.width).toBe(196);
      expect(Math.abs((heading?.y ?? 0) + (heading?.height ?? 0) / 2 - (status?.y ?? 0) - (status?.height ?? 0) / 2))
        .toBeLessThan(3);
      expect(Math.abs((status?.y ?? 0) + (status?.height ?? 0) / 2 - (check?.y ?? 0) - (check?.height ?? 0) / 2))
        .toBeLessThan(2);
      await page.evaluate(() => { document.documentElement.scrollTop = 0; document.body.scrollTop = 0; });
    } else await page.locator(".topfi-secret-editor").scrollIntoViewIfNeeded();
    const settingsPath = resolve(output, `topfi-settings-secrets-${viewport.width}x${viewport.height}.png`);
    if (process.env.CAPTURE_SETTINGS_SHOTS) await page.screenshot({ path: settingsPath });
  }
});
