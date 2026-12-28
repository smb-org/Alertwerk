import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument } from "../../src/shared/types";
import { openView } from "./navigation";
import { createAlert, registerZuschnittHooks } from "./zuschnitt-helpers";

/* Farbwähler im Alert-Editor: ein Bauteil für jedes Farbfeld, ein Zug ist ein Schritt für Rückgängig. */

registerZuschnittHooks();

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const text = (id: string, name: string, y: number, color: string) => ({ id, name, type: "text" as const, x: 10, y, w: 80, h: 20, z: y, opacity: 1,
  enter: still, exit: still, states: ["normal" as const], text: name, role: id === "main" ? "main" as const : null, font: "Schibsted Grotesk" as const,
  weight: 700 as const, size_pct: 8, color, stroke: null, shadow: { color: "#17181bcc", blur_pct: 1, dx_pct: 0, dy_pct: 0.2 }, align: "center" as const,
  valign: "middle" as const, max_lines: 2, bg: null });
const twoTexts: AlertDocument = { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "media", min_ms: 4_000, max_ms: 30_000 }, layers: [text("main", "Oben", 10, "#0000ff80"), text("low", "Unten", 60, "#ffffff")] };

const property = (page: Page, name: string): Locator => page.locator(`[data-properties] [data-property="${name}"]`);
const swatch = (page: Page, name: string): Locator => page.locator(".color-field", { has: page.locator(`[data-property="${name}"]`) }).locator("[data-color-open]");
const picker = (page: Page): Locator => page.locator("[data-color-picker]");
const slider = (page: Page, name: string): Locator => page.locator(`[data-color-slider="${name}"]`);
const onStage = (page: Page, id: string): Promise<string> => page.locator(`[data-canvas] [data-layer-id="${id}"]`)
  .evaluate((layer) => getComputedStyle(layer.querySelector("span") ?? layer).color);
const undo = (page: Page): Locator => page.locator("[data-editor-undo]");

/** Mehr Farben, als der Farbwähler zeigt: 13 Ebenen mit je zwei eigenen. */
const manyColors: AlertDocument = { ...twoTexts, layers: Array.from({ length: 13 }, (_, index) => {
  const shade = (10 + index * 9).toString(16).padStart(2, "0");
  return { ...text(index === 0 ? "main" : `t${String(index)}`, `Text ${String(index)}`, index * 6, `#${shade}40c0`),
    shadow: { color: `#c040${shade}`, blur_pct: 1, dx_pct: 0, dy_pct: 0.2 } };
}) };

/** Wo der Farbwähler steht, ob er rollt und ob Griffe und Fokusringe darin Platz haben. */
const measure = (page: Page) => picker(page).evaluate((element) => {
  const box = element.getBoundingClientRect();
  const rings = [...element.querySelectorAll("[data-color-slider], [data-color-slider] i, [data-color-used]")].map((item) => item.getBoundingClientRect());
  return { inView: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
    scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, overWide: element.scrollWidth - element.clientWidth,
    ringsFit: rings.every((ring) => ring.left - 4 >= box.left + 1 && ring.right + 4 <= box.left + 1 + element.clientWidth) };
});

async function openAlert(page: Page, doc = twoTexts): Promise<void> {
  const id = await createAlert(page, doc);
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).first().click();
  await page.locator('[data-layer-list] [data-layer-id="main"] .layer-select').click();
}

/** Rollt wie von Hand: nur in den Bereichen, die einen Rollbalken haben. */
async function scrollTo(field: Locator, place: "start" | "center" | "end"): Promise<void> {
  await field.evaluate((element, share) => {
    for (let area = element.parentElement; area; area = area.parentElement) {
      if (!/auto|scroll/u.test(getComputedStyle(area).overflowY)) continue;
      const box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().top - box.top - (box.height - 80) * share - 20;
    }
  }, { start: 0, center: 0.5, end: 1 }[place]);
}

/** Stelle auf einem Regler, als Anteil seiner Breite und Höhe. */
async function spot(page: Page, name: string, x: number, y = 0.5): Promise<[number, number]> {
  const box = (await slider(page, name).boundingBox())!;
  return [box.x + box.width * x, box.y + box.height * y];
}

test.describe("am Rechner", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1519, height: 739 });
    await openAlert(page);
  });

  test("Ein Zug zeigt die Farbe schon unterwegs auf der Bühne und ist ein Schritt; Escape verwirft ihn", async ({ page }) => {
    await swatch(page, "color").click();
    await expect(slider(page, "area")).toBeFocused();
    await page.mouse.move(...await spot(page, "hue", 0.9));
    await page.mouse.down();
    await page.mouse.move(...await spot(page, "hue", 0.6), { steps: 5 });
    await page.mouse.move(...await spot(page, "hue", 1 / 3), { steps: 5 });
    await expect(property(page, "color")).toHaveValue(/^#[\da-f]{2}ff[\da-f]{2}80$/u);
    expect(await onStage(page, "main")).toMatch(/^rgba\(\d+, 255, \d+, 0\.5/u);
    await page.mouse.up();
    const green = await property(page, "color").inputValue();

    await page.mouse.move(...await spot(page, "area", 0.5, 0.5));
    await page.mouse.down();
    await page.mouse.move(...await spot(page, "area", 0.1, 0.9), { steps: 5 });
    await expect(property(page, "color")).not.toHaveValue(green);
    await page.keyboard.press("Escape");
    await expect(property(page, "color")).toHaveValue(green);
    await page.mouse.move(...await spot(page, "area", 0.2, 0.2), { steps: 3 });
    await page.mouse.up();
    await expect(property(page, "color")).toHaveValue(green);

    await page.keyboard.press("Control+z");
    await expect(property(page, "color")).toHaveValue("#0000ff80");
    await expect(undo(page)).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await expect(swatch(page, "color")).toBeFocused();
    await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toHaveAttribute("data-layer-id", "main");
  });

  test("Im Feld bleibt der Fokus beim Tippen, Tab öffnet nicht, benutzte Farben sind ein Klick", async ({ page }) => {
    await property(page, "size_pct").focus();
    await page.keyboard.press("Tab");
    await expect(property(page, "color")).toBeFocused();
    await expect(picker(page)).toHaveCount(0);
    await property(page, "color").click();
    await expect(picker(page)).toBeVisible();
    await expect(property(page, "color")).toBeFocused();
    await property(page, "color").fill("#ff0000");
    await expect(slider(page, "hue")).toHaveAttribute("aria-valuetext", "Rot, 0 Grad");
    await page.locator('[data-color-used="#17181bcc"]').click();
    await expect(property(page, "color")).toHaveValue("#17181bcc");
    await undo(page).click();
    await expect(picker(page)).toHaveCount(0);
    await expect(property(page, "color")).toHaveValue("#ff0000");
    await undo(page).click();
    await expect(property(page, "color")).toHaveValue("#0000ff80");
    await expect(undo(page)).toBeDisabled();
  });

  test("Gehaltene Pfeiltasten sind ein Schritt und lassen die Ebene stehen; Tab führt aus dem Farbwähler hinaus", async ({ page }) => {
    await swatch(page, "color").focus();
    await page.keyboard.press("Enter");
    await expect(slider(page, "area")).toBeFocused();
    for (let step = 0; step < 6; step += 1) await page.keyboard.down("ArrowDown");
    await page.keyboard.up("ArrowDown");
    await expect(slider(page, "area")).toHaveAttribute("aria-valuetext", "Sättigung 100 %, Helligkeit 94 %");
    for (const key of ["Delete", "Backspace"]) await page.keyboard.press(key);
    await expect(page.locator("[data-layer-list] .layer-row")).toHaveCount(2);
    await expect(property(page, "y")).toHaveValue("10");
    await page.keyboard.press("Control+z");
    await expect(property(page, "color")).toHaveValue("#0000ff80");
    await expect(undo(page)).toBeDisabled();
    for (let stop = 0; stop < 5; stop += 1) await page.keyboard.press("Tab");
    await expect(page.locator("[data-color-used]").last()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(picker(page)).toHaveCount(0);
    await expect(property(page, "value_color.enabled")).toBeFocused();
  });

  test("Die Leiste an der Ebene öffnet denselben Farbwähler; eine andere Ebene schließt ihn", async ({ page }) => {
    await page.locator('[data-editor-tab="alert"]').click();
    const button = page.locator('[data-toolbar-action="color"]');
    await button.click();
    await expect(picker(page).getByRole("heading", { name: "Schriftfarbe" })).toBeVisible();
    await expect(slider(page, "area")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await button.click();
    await expect(picker(page)).toBeVisible();
    await page.locator('[data-canvas] [data-layer-id="low"]').click();
    await expect(picker(page)).toHaveCount(0);
    await expect(property(page, "color")).toHaveValue("#ffffff");
    await expect(undo(page)).toBeDisabled();
  });

  test("Der Knopf der Leiste schließt mit einem zweiten Klick wieder", async ({ page }) => {
    const button = page.locator('[data-toolbar-action="color"]');
    await button.click();
    await expect(slider(page, "area")).toBeFocused();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await button.click();
    await expect(picker(page)).toHaveCount(0);
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();
    await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    await expect(picker(page)).toHaveCount(0);
  });

  for (const from of ["Farbfläche", "Leiste"]) {
    test(`Escape im Feld schließt nur den Farbwähler, das zweite verwirft das Getippte (geöffnet über die ${from})`, async ({ page }) => {
      await (from === "Leiste" ? page.locator('[data-toolbar-action="color"]') : swatch(page, "color")).click();
      await expect(slider(page, "area")).toBeFocused();
      await property(page, "color").click();
      await property(page, "color").fill("#ff0000");
      await page.keyboard.press("Escape");
      await expect(picker(page)).toHaveCount(0);
      await expect(property(page, "color")).toBeFocused();
      await expect(property(page, "color")).toHaveValue("#ff0000");
      await page.keyboard.press("Escape");
      await expect(property(page, "color")).toHaveValue("#0000ff80");
      await expect(undo(page)).toBeDisabled();
    });
  }
});

test("Auch mit 24 benutzten Farben rollt der Farbwähler bei 1519 × 739 nicht", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openAlert(page, manyColors);
  for (const place of ["start", "center", "end"] as const) {
    await scrollTo(property(page, "color"), place);
    for (const target of [property(page, "color"), swatch(page, "color")]) {
      await target.click();
      await expect(picker(page)).toBeVisible();
      await expect(page.locator("[data-color-used]")).toHaveCount(24);
      const seen = await measure(page);
      expect(seen, place).toMatchObject({ inView: true, overWide: 0, ringsFit: true, scrollHeight: seen.clientHeight });
      await page.keyboard.press("Escape");
    }
  }
});

test("Im niedrigen Fenster ist er so hoch wie das Bild und rollt in sich", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 300 });
  await openAlert(page, manyColors);
  await property(page, "color").click();
  await expect(picker(page)).toBeVisible();
  await expect(swatch(page, "color")).toHaveAttribute("aria-expanded", "true");
  const seen = await measure(page);
  expect(seen).toMatchObject({ inView: true, overWide: 0, ringsFit: true });
  expect(seen.scrollHeight).toBeGreaterThan(seen.clientHeight);
  await picker(page).hover({ position: { x: 100, y: 6 } });
  await page.mouse.wheel(0, 2_000);
  await expect(page.locator("[data-color-used]").last()).toBeInViewport({ ratio: 1 });
  await page.locator("[data-color-used]").last().click();
  await expect(property(page, "color")).toHaveValue(/^#c040/u);
  // Rollt das Panel dahinter, rückt er nach und bleibt gerollt.
  const moved = await property(page, "color").evaluate((element) => {
    const area = element.closest(".editor-column-scroll")!;
    const before = area.scrollTop;
    area.scrollTop += 20;
    return area.scrollTop - before;
  });
  expect(moved).toBe(20);
  await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
  await expect(page.locator("[data-color-used]").last()).toBeInViewport({ ratio: 1 });
});

test.describe("760 × 370", () => {
  test.use({ viewport: { width: 760, height: 370 } });

  test("Beim Tippen macht der Farbwähler dem Feld Platz, ein Klick auf die Farbfläche zeigt ihn mit dem Fokus darin", async ({ page }) => {
    await openAlert(page);
    await property(page, "color").click();
    await expect(picker(page)).toBeHidden();
    await expect(swatch(page, "color")).toHaveAttribute("aria-expanded", "false");
    await expect(property(page, "color")).toBeFocused();
    await swatch(page, "color").click();
    await expect(picker(page)).toBeVisible();
    await expect(slider(page, "area")).toBeFocused();
    await expect(swatch(page, "color")).toHaveAttribute("aria-expanded", "true");
    expect(await measure(page)).toMatchObject({ inView: true, overWide: 0, ringsFit: true });
    await page.keyboard.press("ArrowDown");
    await expect(property(page, "color")).not.toHaveValue("#0000ff80");
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await expect(swatch(page, "color")).toBeFocused();
  });
});

for (const size of [{ width: 1519, height: 739 }, { width: 360, height: 740 }]) {
  test.describe(`${String(size.width)} × ${String(size.height)}`, () => {
    test.use({ viewport: size, hasTouch: size.width < 900 });

    test("Der Farbwähler ist an jedem Feld ganz zu sehen, frei von der Bühne und verschiebt nichts", async ({ page }) => {
      await openAlert(page);
      for (const [name, place] of [["color", "start"], ["color", "end"], ["shadow.color", "center"]] as const) {
        await scrollTo(property(page, name), place);
        const layout = (): Promise<unknown> => page.locator(".editor-column, .editor-top").evaluateAll((parts) => parts.map((part) => [part.clientWidth, part.clientHeight]));
        const [before, sizes] = [await property(page, name).boundingBox(), await layout()];
        await swatch(page, name).click();
        await expect(picker(page)).toBeVisible();
        const seen = await picker(page).evaluate((element) => {
          const box = element.getBoundingClientRect();
          const inset = (x: number, y: number): boolean => element.contains(document.elementFromPoint(x, y));
          const stage = document.querySelector("[data-canvas-stage]")!.getBoundingClientRect();
          const field = element.closest(".color-field")!.getBoundingClientRect();
          return { inView: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
            onTop: [[box.left + 9, box.top + 9], [box.right - 9, box.bottom - 9]].every(([x, y]) => inset(x!, y!)),
            scrolls: element.scrollHeight !== element.clientHeight || element.scrollWidth > element.clientWidth,
            coversStage: box.left < stage.right && box.right > stage.left && box.top < stage.bottom && box.bottom > stage.top,
            coversField: box.top < field.bottom && box.bottom > field.top };
        });
        expect(seen, `${name} ${place}`).toEqual({ inView: true, onTop: true, scrolls: false, coversStage: false, coversField: false });
        expect(await layout()).toEqual(sizes);
        // Am Handy darf ein Feld mitten im Bild nach oben rücken, sonst läge der Farbwähler auf ihm.
        if (size.width > 900) expect(await property(page, name).boundingBox()).toEqual(before);
        await page.keyboard.press("Escape");
      }
    });
  });
}

test.describe("mit dem Finger", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test("Ziehen ändert die Farbe und scrollt die Seite nicht, die Ziele sind groß genug", async ({ page }) => {
    await openAlert(page);
    await scrollTo(property(page, "color"), "center");
    await swatch(page, "color").tap();
    for (const target of ["[data-color-slider=hue]", "[data-color-slider=alpha]", "[data-color-used]", ".float-close"]) {
      expect((await picker(page).locator(target).first().boundingBox())!.height, target).toBeGreaterThanOrEqual(44);
    }
    const scrollTops = (): Promise<number[]> => page.evaluate(() => [...document.querySelectorAll("*")].map((element) => element.scrollTop).filter(Boolean));
    const before = await scrollTops();
    const client = await page.context().newCDPSession(page);
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd", at?: [number, number]): Promise<void> => {
      await client.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
    };
    await touch("touchStart", await spot(page, "area", 0.5, 0.2));
    for (const y of [0.4, 0.6, 0.8, 1]) await touch("touchMove", await spot(page, "area", 0.5, y));
    await touch("touchEnd");
    await expect(property(page, "color")).toHaveValue("#00000080");
    expect(await scrollTops()).toEqual(before);
    await page.keyboard.press("Escape");
    await undo(page).click();
    await expect(property(page, "color")).toHaveValue("#0000ff80");
    await expect(undo(page)).toBeDisabled();
  });
});
