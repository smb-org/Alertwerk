import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument, CompositionLayer } from "../../src/shared/types";
import { openView } from "./navigation";
import { call, createAlert, registerZuschnittHooks } from "./zuschnitt-helpers";

/* Mehrere Ebenen im Alert-Editor: gemeinsam wählen, ziehen, löschen, duplizieren und gruppieren. */

registerZuschnittHooks();

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const PLACES: Record<string, [number, number]> = { one: [10, 10], two: [42, 23], three: [71, 61] };

function shapes(): AlertDocument {
  const colors = ["#4f7670", "#8c5a3c", "#5a5f8c"];
  const layers = Object.entries(PLACES).map(([id, [x, y]], index): CompositionLayer => ({ id, name: ["Eins", "Zwei", "Drei"][index]!, type: "shape",
    shape: "rect", fill: { color: colors[index]! }, border: null, glow: null, x, y, w: 14, h: 16, z: index, opacity: 1, enter: still, exit: still,
    states: ["normal"] }));
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "media", min_ms: 4_000, max_ms: 30_000 }, layers };
}

const rows = (page: Page): Locator => page.locator("[data-layer-list] .layer-row");
const row = (page: Page, id: string): Locator => page.locator(`[data-layer-list] [data-layer-id="${id}"] .layer-select`);
const onStage = (page: Page, id: string): Locator => page.locator(`[data-canvas] [data-layer-id="${id}"]`);
const handles = (page: Page): Locator => page.locator("[data-canvas-stage] [data-resize]");
const chosen = (page: Page): Promise<string[]> => page.locator("[data-layer-list] .layer-row.is-selected")
  .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.layerId!).reverse());
const places = (page: Page): Promise<number[][]> => page.locator("[data-canvas] [data-layer-id]").evaluateAll((items) =>
  items.map((item) => [Number.parseFloat((item as HTMLElement).style.left), Number.parseFloat((item as HTMLElement).style.top)]));

async function drag(page: Page, id: string, dx: number, dy: number): Promise<void> {
  const box = (await onStage(page, id).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

/** Die Abstände aller Ebenen zur ersten. */
const distances = (list: number[][]): number[][] => list.map(([x, y]) => [Number((x! - list[0]![0]!).toFixed(3)), Number((y! - list[0]![1]!).toFixed(3))]);

async function shot(page: Page, name: string): Promise<void> {
  if (!process.env.SHOT_DIR) return;
  for (const [width, height] of [[390, 844], [1519, 739]] as const) {
    await page.setViewportSize({ width, height });
    for (const [area, part] of [[".canvas-column", "buehne"], [".layer-column", "liste"], [".editor-properties", "eigenschaften"]] as const) {
      if (width === 1519 && part !== "buehne") continue;
      await page.locator(area).evaluate((node) => { node.scrollIntoView({ block: "start" }); });
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.SHOT_DIR}/${String(width)}-${name}${width === 390 ? `-${part}` : ""}.png` });
    }
  }
}

let alertId = 0;
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  alertId = await createAlert(page, shapes());
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(alertId)}"]`).first().click();
  await expect(rows(page)).toHaveCount(3);
});

test("Mehrere Ebenen wählen, gemeinsam ziehen und mit Strg+Z in einem Schritt zurücknehmen", async ({ page }) => {
  await onStage(page, "one").click();
  await expect(handles(page)).toHaveCount(8);
  await onStage(page, "two").click({ modifiers: ["Shift"] });
  await row(page, "three").click({ modifiers: ["Control"] });
  expect(await chosen(page)).toEqual(["one", "two", "three"]);
  await expect(handles(page)).toHaveCount(0);
  await expect(page.locator("[data-selection-panel] h4")).toHaveText("3 Ebenen gewählt");
  await shot(page, "mehrere");

  const before = await places(page);
  await drag(page, "two", 60, 40);
  const after = await places(page);
  expect(after[0]![0]).toBeGreaterThan(before[0]![0]! + 3);
  expect(distances(after)).toEqual(distances(before));
  // Weit über den Rand hinaus endet der Versatz für alle zugleich.
  await page.locator("[data-canvas-zoom]").selectOption("25");
  await drag(page, "one", -500, 0);
  expect((await places(page))[0]![0]).toBe(-50);
  expect(distances(await places(page))).toEqual(distances(before));
  await page.keyboard.press("Control+z");
  expect(await places(page)).toEqual(after);
  await page.keyboard.press("Control+z");
  expect(await places(page)).toEqual(before);
  expect(await chosen(page)).toEqual(["one", "two", "three"]);

  // Umschalt beim Ziehen hält die Auswahl; ein Klick ohne Zug wählt nur diese Ebene.
  await page.locator("[data-canvas-zoom]").selectOption("100");
  await page.keyboard.down("Shift");
  await drag(page, "two", 30, 0);
  await page.keyboard.up("Shift");
  expect(await chosen(page)).toEqual(["one", "two", "three"]);
  await onStage(page, "two").click();
  expect(await chosen(page)).toEqual(["two"]);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(2);
});

test("Gruppieren, einzelne Ebene per Doppelklick, Speichern, Löschen und Auflösen", async ({ page }) => {
  await onStage(page, "one").click();
  await onStage(page, "three").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+g");
  await expect(row(page, "one")).toHaveAttribute("aria-label", /Gruppe 1$/u);
  await expect(row(page, "two")).not.toHaveAttribute("aria-label", /Gruppe/u);
  await onStage(page, "two").click();
  await onStage(page, "three").click();
  expect(await chosen(page)).toEqual(["one", "three"]);
  await shot(page, "gruppe");

  const before = await places(page);
  await drag(page, "one", 40, 30);
  const moved = await places(page);
  expect(moved[1]).toEqual(before[1]);
  expect(distances([moved[0]!, moved[2]!])).toEqual(distances([before[0]!, before[2]!]));

  await onStage(page, "three").dblclick();
  expect(await chosen(page)).toEqual(["three"]);
  await expect(handles(page)).toHaveCount(8);
  await drag(page, "three", -20, 0);
  const single = await places(page);
  expect(single[0]).toEqual(moved[0]);
  expect(single[2]![0]).toBeLessThan(moved[2]![0]!);

  await page.locator("[data-page-save]").click();
  const stored = async (): Promise<(string | undefined)[]> => {
    const { body } = await call<{ alerts: Array<{ id: number; doc: AlertDocument }> }>(page, "GET", "/alerts");
    return body.alerts.find((item) => item.id === alertId)!.doc.layers.map((layer) => layer.group);
  };
  await expect.poll(stored).toEqual(["group_1", undefined, "group_1"]);

  await onStage(page, "one").click();
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(3);
  expect(await chosen(page)).toEqual(["one", "three"]);
  await page.locator('[data-selection-action="duplicate"]').click();
  await expect(rows(page)).toHaveCount(5);
  await expect(page.locator("[data-selection-panel] h4")).toHaveText("Gruppe 1 · 2 Ebenen gewählt");
  await expect(row(page, "one")).toHaveAttribute("aria-label", /Gruppe 2$/u);
  await page.keyboard.press("Control+z");
  await row(page, "one").click();
  await page.keyboard.press("Control+Shift+G");
  await expect(page.locator("[data-layer-list] [data-group]")).toHaveCount(0);
});

test("Alles geht ohne Maus: wählen, gruppieren, einzelne Ebene, verschieben, löschen", async ({ page }) => {
  await row(page, "one").focus();
  await page.keyboard.press("Enter");
  await row(page, "two").focus();
  await page.keyboard.press("Control+Enter");
  expect(await chosen(page)).toEqual(["one", "two"]);
  await row(page, "three").focus();
  await page.keyboard.press("Shift+Space");
  expect(await chosen(page)).toEqual(["one", "two", "three"]);
  await page.keyboard.press("Control+Space");
  expect(await chosen(page)).toEqual(["one", "two"]);
  await page.keyboard.press("Control+g");
  await expect(page.locator("[data-layer-list] [data-group]")).toHaveCount(2);
  await row(page, "two").focus();
  const before = await places(page);
  await page.keyboard.press("Shift+ArrowRight");
  const moved = await places(page);
  expect(moved.map(([x]) => x)).toEqual([before[0]![0]! + 5, before[1]![0]! + 5, before[2]![0]]);
  await page.keyboard.press("Enter");
  expect(await chosen(page)).toEqual(["two"]);
  await page.keyboard.press("Enter");
  expect(await chosen(page)).toEqual(["one", "two"]);
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(1);
});

test("Ein gesperrtes Mitglied hält die Gruppe fest und der Grund steht da", async ({ page }) => {
  await onStage(page, "one").click();
  await onStage(page, "two").click({ modifiers: ["Shift"] });
  await page.locator('[data-selection-action="group"]').click();
  await page.locator('[data-layer-action="lock"][data-layer-action-id="two"]').click();
  await expect(page.locator("[data-selection-locked]")).toContainText("„Zwei“ ist gesperrt");
  const before = await places(page);
  await drag(page, "one", 60, 40);
  expect(await places(page)).toEqual(before);
  await expect(page.getByRole("status").filter({ hasText: "„Zwei“ ist gesperrt" })).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(3);
  await shot(page, "gesperrt");
});

test("Auf dem Handy wählt die Ebenenliste mehrere Ebenen ohne Tastatur", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await row(page, "one").click();
  for (const button of ["[data-pick-several]", '.layer-title [data-layer-action="up"]', '.layer-title [data-layer-action="down"]']) {
    const box = (await page.locator(button).boundingBox())!;
    expect(Math.min(box.width, box.height), button).toBeGreaterThanOrEqual(44);
  }
  await page.locator("[data-pick-several]").click();
  // Eingeschaltet trägt der Knopf die Farbe der Auswahl, auch unter dem Zeiger.
  await expect(page.locator("[data-pick-several]")).toHaveCSS("background-color", "rgb(79, 118, 112)");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/390-mehrere-waehlen.png` });
  await row(page, "two").click();
  await row(page, "three").click();
  await row(page, "one").click();
  expect(await chosen(page)).toEqual(["two", "three"]);
  await page.locator('[data-selection-action="group"]').click();
  await expect(page.locator("[data-layer-list] [data-group]")).toHaveCount(2);
});

test("Ein Klick auf einen Balken der Zeitleiste wählt, Ziehen ändert nur die Zeit", async ({ page }) => {
  const doc = shapes();
  doc.layers[1]!.enter = { type: "fade", delay_ms: 500, duration_ms: 1_000 };
  const id = await createAlert(page, doc);
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).first().click();
  await row(page, "one").click();
  const bar = page.locator('[data-timeline-layer="two"][data-timeline-mode="delay"]');
  const delay = (): Promise<string> => bar.evaluate((node) => (node as HTMLElement).style.left);
  const before = await delay();
  for (const [modifier, expected] of [["Shift", ["one", "two"]], ["Control", ["one"]], ["Meta", ["one", "two"]]] as const) {
    await bar.click({ modifiers: [modifier] });
    expect(await chosen(page), modifier).toEqual(expected);
  }
  await page.keyboard.press("Control+g");
  await row(page, "three").click();
  await bar.click();
  expect(await chosen(page)).toEqual(["one", "two"]);
  await page.waitForTimeout(600);
  await bar.dblclick();
  expect(await chosen(page)).toEqual(["two"]);
  expect(await delay()).toBe(before);

  await row(page, "three").click();
  const box = (await bar.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await chosen(page)).toEqual(["three"]);
  expect(await delay()).not.toBe(before);
});
