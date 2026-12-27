import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument } from "../../src/shared/types";
import { openView } from "./navigation";
import { recordWebm } from "./recorded-video";
import { call, createAlert, registerZuschnittHooks, uploadMedia } from "./zuschnitt-helpers";

/* Ablauf der Sprachausgabe im Alert-Editor: „Ansage“ und „Nachricht des Zuschauers“ vor, zum oder nach dem Video. */

registerZuschnittHooks();
// Klassische Bildlaufleisten wie unter Windows: Playwright blendet sie sonst aus.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

/** Bestand mit Stimme und Video, das mit der Sprachausgabe endet; ohne `tts.order`. */
function voiceDoc(mediaId: number): AlertDocument {
  const base = { opacity: 1, enter: still, exit: still, states: ["normal" as const] };
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true },
    layers: [
      { ...base, id: "clip", name: "Video", type: "video", x: 10, y: 10, w: 60, h: 60, z: 0, media_id: mediaId, audio: false, loop: false,
        fit: "contain", end: "with_voice" },
      { ...base, id: "text", name: "Text", type: "text", x: 10, y: 75, w: 80, h: 20, z: 1, text: "{name} ist da", role: "main",
        font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
        valign: "middle", max_lines: 2, bg: null }] };
}

const property = (page: Page, name: string): Locator => page.locator(`[data-properties] [data-property="${name}"]`);
const shown = (page: Page, edge: "start" | "end"): Locator => property(page, edge).locator("option:checked");
const saveState = (page: Page): Locator => page.locator("[data-page-save-state]");

/** Geht mit Tab bis zum Ziel. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let step = 0; step < 200; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Mit Tab nicht erreichbar");
}

async function openPanel(page: Page, name: "Ebene" | "Alert"): Promise<void> {
  const tab = page.getByRole("tab", { name, exact: true });
  await tabTo(page, page.locator('[data-editor-tab][aria-selected="true"]'));
  if (await tab.getAttribute("aria-selected") !== "true") await page.keyboard.press("ArrowRight");
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function openAlert(page: Page, id: number): Promise<void> {
  await page.reload();
  await openView(page, "alerts");
  await tabTo(page, page.locator(`[data-alert-open="${String(id)}"]`).first());
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
}

test("Startfall mit der Tastatur wählen, zurücknehmen, wiederholen, speichern und neu laden", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const recorded = await recordWebm(page);
  const video = await uploadMedia(page, "ablauf-editor.webm", "video/webm", recorded.body, recorded.durationMs);
  const id = await createAlert(page, voiceDoc(video.id));
  await openAlert(page, id);

  const [announcement, message] = [property(page, "tts.order.announcement"), property(page, "tts.order.message")];
  const chosen = async (first: string, second: string): Promise<void> => {
    await expect(announcement).toHaveValue(first);
    await expect(message).toHaveValue(second);
  };
  await openPanel(page, "Alert");
  await chosen("with", "with");
  await expect(shown(page, "end")).toHaveText("Am Sprachende");
  await tabTo(page, announcement);
  await page.keyboard.press("ArrowDown");
  await tabTo(page, message);
  await page.keyboard.press("ArrowDown");
  await chosen("after", "after");
  await expect(message).toHaveAccessibleDescription("Erst das Video, dann die Ansage, dann die Nachricht.");
  // Das Vorschauereignis hat keine Nachricht: Zu hören ist nur die Ansage.
  await expect(page.locator("[data-timeline-track^=tts]")).toHaveCount(1);
  await expect(page.locator("[data-timeline-track=tts-announcement]")).toBeVisible();

  // Der Start am Video ist an der Ebene gesperrt.
  await openPanel(page, "Ebene");
  await expect(property(page, "start")).toBeDisabled();
  await expect(property(page, "end")).toBeDisabled();
  await expect(shown(page, "start")).toHaveText("Sofort");
  await expect(shown(page, "end")).toHaveText("Am Ende des Alerts");
  await expect(page.locator("[data-order-hint]")).toHaveText("Richtet sich nach Alert → Sprachausgabe.");

  // Zwei Auswahlen sind zwei Schritte; zurück ist auch das Ende am Video wieder da.
  await openPanel(page, "Alert");
  await page.keyboard.press("Control+z");
  await chosen("after", "with");
  await page.keyboard.press("Control+z");
  await chosen("with", "with");
  await expect(shown(page, "end")).toHaveText("Am Sprachende");
  await expect(saveState(page)).toHaveText("Alle Änderungen gespeichert");
  await page.keyboard.press("Control+Shift+z");
  await page.keyboard.press("Control+Shift+z");
  await chosen("after", "after");

  await tabTo(page, page.locator("[data-page-save]"));
  await page.keyboard.press("Enter");
  await expect(saveState(page)).toHaveText("Alle Änderungen gespeichert");
  await openAlert(page, id);
  await openPanel(page, "Alert");
  await chosen("after", "after");
  const { body: { alerts } } = await call<{ alerts: Array<{ id: number; doc: AlertDocument }> }>(page, "GET", "/alerts");
  const { doc } = alerts.find((item) => item.id === id)!;
  expect(doc.tts.order).toEqual({ announcement: "after", message: "after" });
  expect(doc.layers.map((layer) => [layer.id, layer.start, layer.end])).toEqual([["clip", undefined, undefined], ["text", undefined, undefined]]);
});

/** Der Bestand aus `voiceDoc` mit eingestelltem Ablauf; der Start am Video ist schon abgeleitet. */
function orderedDoc(mediaId: number, announcement: "before" | "with", message: "after"): AlertDocument {
  const doc = voiceDoc(mediaId);
  doc.tts.order = { announcement, message };
  doc.layers = doc.layers.map((layer) => layer.type === "video"
    ? { ...layer, end: undefined, audio: true, ...(announcement === "before" ? { start: "after_voice" as const } : {}) } : layer);
  return doc;
}

async function recordedVideo(page: Page, name: string, lengthMs?: number): Promise<{ id: number; ms: number }> {
  const recorded = await recordWebm(page, lengthMs);
  const media = await uploadMedia(page, name, "video/webm", recorded.body, recorded.durationMs);
  return { id: media.id, ms: recorded.durationMs };
}

async function openByClick(page: Page, id: number): Promise<void> {
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).first().click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
}

async function savedDoc(page: Page, id: number): Promise<AlertDocument> {
  const { body: { alerts } } = await call<{ alerts: Array<{ id: number; doc: AlertDocument }> }>(page, "GET", "/alerts");
  return alerts.find((item) => item.id === id)!.doc;
}

interface PreviewFrame { playhead: number; time: number; paused: boolean; visible: boolean }

test("Ansage davor: Die Vorschau hält das Video zurück und startet es dann von vorn", async ({ page }) => {
  test.setTimeout(90_000);
  const video = await recordedVideo(page, "ablauf-vor.webm", 4_000);
  await openByClick(page, await createAlert(page, orderedDoc(video.id, "before", "after")));
  await page.locator("[data-preview-type]").selectOption("channel.subscription.message");
  await expect(page.locator("[data-timeline-track^=tts]")).toHaveCount(2);
  await expect(page.locator(".timeline-voice-label")).toHaveText([/Ansage.*2,0 s/u, /Nachricht.*3,0 s/u]);
  await page.evaluate(() => {
    const frames: unknown[] = [];
    (window as unknown as { previewFrames: unknown[] }).previewFrames = frames;
    const sample = (): void => {
      const video = document.querySelector<HTMLVideoElement>("[data-canvas] video")!;
      frames.push({ playhead: Number(document.querySelector("[data-timeline-playhead]")!.getAttribute("aria-valuenow")),
        time: video.currentTime, paused: video.paused, visible: getComputedStyle(video).visibility === "visible" });
      requestAnimationFrame(sample);
    };
    document.querySelector("[data-editor-play]")!.addEventListener("click", () => requestAnimationFrame(sample), { once: true });
  });
  await page.locator("[data-editor-play]").click();
  const playhead = page.locator("[data-timeline-playhead]");
  const endMs = 2_000 + video.ms;
  await expect.poll(async () => Number(await playhead.getAttribute("aria-valuenow")), { timeout: 20_000 })
    .toBeGreaterThan(endMs + 500);
  const frames = await page.evaluate(() => (window as unknown as { previewFrames: PreviewFrame[] }).previewFrames);

  const waiting = frames.filter((frame) => frame.playhead > 0 && frame.playhead < 1_900);
  expect(waiting.length).toBeGreaterThan(10);
  expect(waiting.filter((frame) => frame.visible || !frame.paused || frame.time > 0.1)).toEqual([]);
  const first = frames.find((frame) => frame.visible && !frame.paused && frame.playhead > 0)!;
  expect(first.playhead).toBeGreaterThanOrEqual(1_900);
  expect(first.time).toBeLessThan(0.5);
  // Zur Nachricht steht das letzte Bild.
  expect(frames.at(-1)).toMatchObject({ visible: true, paused: true });
  expect(frames.at(-1)!.time).toBeGreaterThan(video.ms / 1_000 - 0.5);
});

test("Ohne eingestellten Ablauf und gemischt: Umbenennen und Speichern lässt das Dokument gleich", async ({ page }) => {
  const video = await recordedVideo(page, "ablauf-bestand.webm");
  const mixed = voiceDoc(video.id);
  const clip = mixed.layers.find((layer) => layer.type === "video")!;
  mixed.layers = [...mixed.layers, { ...clip, id: "late", name: "Spät", z: 2, end: undefined, start: "after_voice" }];
  for (const doc of [voiceDoc(video.id), mixed]) {
    const id = await createAlert(page, doc);
    const before = await savedDoc(page, id);
    await openByClick(page, id);
    await page.getByRole("tab", { name: "Alert", exact: true }).click();
    await expect(property(page, "tts.order.announcement")).toHaveValue(doc === mixed ? "mixed" : "with");
    await page.locator("[data-alert-name]").fill(`Umbenannt ${crypto.randomUUID().slice(0, 8)}`);
    await page.locator("[data-page-save]").click();
    await expect(saveState(page)).toHaveText("Alle Änderungen gespeichert");
    expect(await savedDoc(page, id)).toEqual(before);
  }
});

/** Bildschirmfoto nur mit `SHOT_DIR`. */
async function shot(page: Page, name: string): Promise<void> {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
}

/**
 * Querscrollen, eigene Scrollbereiche unterhalb des Panels und Elemente, deren Fokusrahmen ein Vorfahr abschneidet.
 */
async function layoutFaults(page: Page, focused: Locator): Promise<{ sideways: string[]; scrollers: string[]; clipped: string[] }> {
  return focused.evaluate((element) => {
    const name = (node: Element): string => `${node.tagName.toLowerCase()}.${node.getAttribute("class") ?? ""}`;
    const scrolls = (value: string): boolean => value === "auto" || value === "scroll";
    const all = [document.documentElement, ...document.querySelectorAll<HTMLElement>("body *")];
    const sideways = all.filter((node) => node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0 &&
      (node === document.documentElement || scrolls(getComputedStyle(node).overflowX))).map(name);
    const panel = document.querySelector("[data-properties]")!;
    const scrollers = [...panel.querySelectorAll<HTMLElement>("*")].filter((node) => scrolls(getComputedStyle(node).overflowY) &&
      node.scrollHeight > node.clientHeight + 1 && node.tagName !== "TEXTAREA").map(name);
    const style = getComputedStyle(element);
    const ring = style.outlineStyle === "none" ? 0 : Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    const box = element.getBoundingClientRect();
    const clipped: string[] = ring > 0 ? [] : ["kein Fokusrahmen"];
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      if (getComputedStyle(node).overflow === "visible") continue;
      const outer = node.getBoundingClientRect();
      const left = outer.left + node.clientLeft;
      const top = outer.top + node.clientTop;
      if (box.left - ring < left - 0.5 || box.top - ring < top - 0.5 || box.right + ring > left + node.clientWidth + 0.5 ||
        box.bottom + ring > top + node.clientHeight + 0.5) clipped.push(name(node));
    }
    return { sideways, scrollers, clipped };
  });
}

for (const [width, height] of [[1519, 739], [1420, 739], [390, 844], [360, 740]] as const) {
  test(`Felder und gesperrter Start passen in ${String(width)} × ${String(height)}`, async ({ page }) => {
    const video = await recordedVideo(page, `ablauf-${String(width)}.webm`);
    const id = await createAlert(page, orderedDoc(video.id, "with", "after"));
    await page.setViewportSize({ width, height });
    await openByClick(page, id);
    await page.locator("[data-preview-type]").selectOption("channel.subscription.message");

    await page.locator('[data-layer-list] [data-layer-id="clip"] .layer-select').click();
    const start = property(page, "start");
    await expect(start).toBeDisabled();
    // Ohne Scrollen heißt: so, wie das Panel nach der Auswahl der Ebene steht.
    if (width === 1519) await expect(start).toBeInViewport({ ratio: 1 });
    else await start.scrollIntoViewIfNeeded();
    await shot(page, `${String(width)}-ebene`);

    await page.getByRole("tab", { name: "Alert", exact: true }).click();
    const [announcement, message] = [property(page, "tts.order.announcement"), property(page, "tts.order.message")];
    await page.locator("[data-tts-video-hint]").scrollIntoViewIfNeeded();
    const [first, second] = [(await announcement.boundingBox())!, (await message.boundingBox())!];
    // Nebeneinander stehen beide unten bündig, sonst untereinander.
    if (first.y < second.y + second.height && second.y < first.y + first.height) {
      expect(Math.abs(first.y + first.height - second.y - second.height)).toBeLessThanOrEqual(0.5);
    }
    for (const [label, field] of [["ansage", announcement], ["nachricht", message]] as const) {
      // Per Tastatur erreicht, damit der Rahmen wie beim Bedienen erscheint.
      await field.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(field).toBeFocused();
      expect(await layoutFaults(page, field)).toEqual({ sideways: [], scrollers: [], clipped: [] });
      await shot(page, `${String(width)}-alert-${label}`);
    }
    await page.locator("[data-timeline]").scrollIntoViewIfNeeded();
    await shot(page, `${String(width)}-zeitleiste`);
  });
}

/** Paare von Texten der Zeitleiste, die sich überdecken; gemessen am Text selbst, nicht an seinem Kasten. */
async function overlappingLabels(page: Page): Promise<string[]> {
  return page.locator("[data-timeline]").evaluate((timeline) => {
    const labels = [...timeline.querySelectorAll<HTMLElement>("[data-timeline-video-end-label] > span, [data-timeline-voice-end] > span, .timeline-axis span")]
      .map((node) => ({ text: node.textContent ?? "", box: node.getBoundingClientRect() })).filter((label) => label.text && label.box.width > 0);
    return labels.flatMap((a, index) => labels.slice(index + 1).filter((b) => a.box.left < b.box.right && b.box.left < a.box.right &&
      a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1).map((b) => `${a.text} / ${b.text}`));
  });
}

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`Zeitleiste zeigt das Videoende und führt zu den Einstellungen in ${String(width)} × ${String(height)}`, async ({ page }) => {
    test.setTimeout(120_000);
    const video = await recordedVideo(page, `ablauf-wege-${String(width)}.webm`, 7_000);
    const after = voiceDoc(video.id);
    after.tts.order = { announcement: "after", message: "after" };
    after.layers = after.layers.map((layer) => ({ ...layer, start: undefined, end: undefined, states: ["normal" as const] }));
    const before = orderedDoc(video.id, "before", "after");
    await page.setViewportSize({ width, height });
    const timeline = page.locator("[data-timeline]");
    const open = async (doc: AlertDocument): Promise<void> => {
      await openByClick(page, await createAlert(page, doc));
      await page.locator("[data-preview-type]").selectOption("channel.subscription.message");
      await expect(page.locator("[data-timeline-video-end-label]")).toHaveText("Videoende");
      await timeline.scrollIntoViewIfNeeded();
    };
    const videoEnd = async (): Promise<number> => {
      const [line, track] = [(await page.locator("[data-timeline-video-end]").boundingBox())!, (await page.locator('[data-timeline-track="clip"]').boundingBox())!];
      return (line.x + line.width / 2 - track.x) / track.width;
    };

    await open(before);
    expect(await overlappingLabels(page)).toEqual([]);
    const later = await videoEnd();
    await shot(page, `${String(width)}-videoende-ansage-davor`);
    await open(after);
    expect(await overlappingLabels(page)).toEqual([]);
    const total = Number(await page.locator("[data-timeline-playhead]").getAttribute("aria-valuemax"));
    expect(Math.abs(await videoEnd() - video.ms / total)).toBeLessThan(0.01);
    expect(later).toBeGreaterThan(await videoEnd());
    await expect(page.locator("[data-timeline-still]")).toHaveAttribute("title", /Das letzte Bild bleibt von .* stehen\.$/u);
    await shot(page, `${String(width)}-videoende-danach`);

    // Die Zeile per Tastatur, der Balken per Zeiger; beides führt an das Feld und lässt den Alert, wie er ist.
    const label = page.getByRole("button", { name: /^Ansage.*einstellen$/u });
    await label.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(label).toBeFocused();
    // Der Rahmen liegt innen, damit ihn die Zeitleiste nicht abschneidet.
    expect(await label.evaluate((node) => { const style = getComputedStyle(node); return [style.outlineStyle, style.outlineWidth, style.outlineOffset]; }))
      .toEqual(["solid", "2px", "-2px"]);
    await page.keyboard.press("Enter");
    const [announcement, message] = [property(page, "tts.order.announcement"), property(page, "tts.order.message")];
    await expect(announcement).toBeFocused();
    await expect(announcement).toBeInViewport({ ratio: 1 });
    await expect(page.locator("[data-voice-title]")).toBeInViewport({ ratio: 1 });
    await shot(page, `${String(width)}-weg-ansage`);
    await page.locator("[data-timeline-track=tts-message]").click();
    await expect(message).toBeFocused();
    await expect(message).toBeInViewport({ ratio: 1 });

    const panel = page.locator("[data-editor-panel=alert]");
    await panel.locator("[data-alert-text]").scrollIntoViewIfNeeded();
    await shot(page, `${String(width)}-alert-oben`);
    await page.getByRole("button", { name: "Haupttext bearbeiten" }).click();
    await expect(property(page, "text")).toBeFocused();
    await expect(property(page, "text")).toBeInViewport({ ratio: 1 });
    await page.locator("[data-main-text-hint]").scrollIntoViewIfNeeded();
    await expect(page.locator("[data-main-text-hint]")).toHaveText("Diesen Text liest die Stimme vor. KI und Regeln können ihn ersetzen.");
    await shot(page, `${String(width)}-ebene-haupttext`);

    await page.locator('[data-timeline-track="clip"]').click({ position: { x: 30, y: 8 } });
    await page.getByRole("button", { name: "Sprachausgabe öffnen" }).click();
    await expect(announcement).toBeFocused();
    await expect(saveState(page)).toHaveText("Alle Änderungen gespeichert");

    // Der Kopf bleibt in seinen Zeilen: Rückgängig neben Wiederholen, nichts überdeckt sich.
    const crowded = await page.locator(".editor-toolbar").evaluate((bar) => {
      const boxes = [...bar.children].filter((node) => !node.matches(".spacer,.editor-notes")).map((node) => node.getBoundingClientRect());
      return boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) =>
        a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)).length;
    });
    expect(crowded).toBe(0);
    const used = page.locator("[data-alert-used-in]");
    await used.scrollIntoViewIfNeeded();
    await expect(used).toContainText("So kommt der Alert im Stream nie.");
    await shot(page, `${String(width)}-verwendet-in`);

    const nameless = page.getByRole("button", { name: "Ohne Namen", exact: true });
    await nameless.click();
    expect(await nameless.evaluate((node) => node.scrollWidth <= node.clientWidth && node.getClientRects().length === 1)).toBe(true);
    const [undo, redo] = [(await page.locator("[data-editor-undo]").boundingBox())!, (await page.locator("[data-editor-redo]").boundingBox())!];
    expect(redo.y).toBe(undo.y);
    const hint = page.locator("[data-canvas-nameless]");
    await hint.scrollIntoViewIfNeeded();
    await expect(hint).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await shot(page, `${String(width)}-ohne-namen`);
    await page.getByRole("tab", { name: "Alert", exact: true }).click();
    await used.getByRole("link", { name: "Zu den Regeln" }).click();
    await expect(page.locator("#panel-rules")).toBeVisible();
  });
}
