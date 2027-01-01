import type { Page } from "@playwright/test";
import { widgetKindInfo } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { layoutOf } from "./layout";
import { openScene } from "./navigation";
import { settingsPath, type E2ESession } from "./session";

/*
 * Der Aufbau des Szenen-Editors, gemessen. Was in der Szene liegt, steht nur in den Antworten: Der Testkanal gehört auch
 * den anderen Specs, und gespeichert wird hier nichts.
 */

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;
const LANDSCAPE = { w: 1920, h: 1080 };
const PORTRAIT = { w: 1080, h: 1920 };

interface Filling { size?: { w: number; h: number }; alerts?: number; widgets?: number; name?: string }

/** Meldet an und öffnet die erste Szene mit so viel darin. */
async function openFilled(page: Page, { size = LANDSCAPE, alerts = 5, widgets = 2, name = "Gaming" }: Filling = {}): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  const answer = (path: string, change: (data: never) => unknown) => page.route(`**/api/c/4567${path}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    await route.fulfill({ response: real, json: change(await real.json() as never) });
  });
  await answer("/alerts", (data: { alerts: Array<{ doc: object }> }) => ({ ...data, alerts: Array.from({ length: alerts }, (_, index) => {
    const frame = { w: 800, h: 300, x: 4 + index % 4 * 24, y: 4 + index % 5 * 16, sw: 20 };
    return { ...data.alerts[0], id: 9001 + index, record_id: `aufbau-alert-${String(index)}`, name: `Alert Nummer ${String(index + 1)}`,
      doc: { ...data.alerts[0]!.doc, frame }, places: [{ overlay: "main", on: index !== 1, place: null }] };
  }) }));
  await answer("/widgets", (data: object) => ({ ...data, widgets: Array.from({ length: widgets }, (_, index) => {
    const place = { x: 62, y: 40 + index, sw: 25 };
    return { id: 801 + index, record_id: `aufbau-widget-${String(index)}`, revision: 1, kind: "hot_words", name: `Wortliste ${String(index + 1)}`,
      settings: widgetKindInfo("hot_words")!.defaults(), place, places: [{ overlay: "main", place }], shown_in: index === 0 ? ["main"] : [],
      live: null, chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null };
  }) }));
  await answer("/overlays", (data: { overlays: Array<{ key: string }> }) => ({ ...data,
    overlays: data.overlays.map((scene) => scene.key === "main" ? { ...scene, ...size, name } : scene) }));
  await answer("/config", (data: { config: object }) => ({ ...data, config: { ...data.config, scene_bg: { kind: "checker" },
    alert_box: { preset: size === LANDSCAPE ? "16:9" : "9:16", ...size } } }));
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await expect(page.locator(".scene-list-row[data-target-id]").filter({ hasText: "Alert Nummer" })).toHaveCount(alerts);
  await page.evaluate(async () => { await document.fonts.ready; });
}

const shot = async (page: Page, name: string, fullPage = false): Promise<void> => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage });
};

const toggle = (page: Page, column: "Liste" | "Einstellungen") =>
  page.getByRole("button", { name: `${column} ein- und ausklappen`, exact: true });

/** Was sich am Aufbau messen lässt. Leer heißt: nichts zu beanstanden. */
async function faultsOf(page: Page): Promise<string[]> {
  const { sideways, scrollers, sticking } = await layoutOf(page);
  const faults = [...sideways.map((name) => `quer: ${name}`), ...sticking.map((name) => `klebt: ${name}`)];
  const isSingle = await page.evaluate(() => innerWidth < 900 || innerHeight < 560);
  // Der Kopf des Dashboards steht schmal über jeder Ansicht fest; gemessen wird von ganz oben.
  if (isSingle) await page.evaluate(() => { scrollTo(0, 0); });
  if (isSingle ? scrollers.some((name) => name !== "Seite") : scrollers.includes("Seite")) faults.push(`rollt: ${scrollers.join(", ")}`);
  return [...faults, ...await page.evaluate((isSingle) => {
    const found: string[] = [];
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      const rect = element?.getBoundingClientRect();
      return rect && rect.width > 0 && rect.height > 0 ? rect : null;
    };
    const names = [".channel-header", ".scene-head", ".scene-list", ".scene-bar", ".scene-conflicts", "[data-scene-stage]", ".scene-tools",
      ".scene-settings-column"];
    const parts = names.flatMap((name) => { const rect = box(name); return rect ? [{ name, rect }] : []; });
    for (const [index, a] of parts.entries()) {
      for (const b of parts.slice(index + 1)) {
        if (a.rect.left < b.rect.right - 0.5 && a.rect.right > b.rect.left + 0.5 && a.rect.top < b.rect.bottom - 0.5 &&
          a.rect.bottom > b.rect.top + 0.5) found.push(`${a.name} liegt über ${b.name}`);
      }
    }
    const [middle, stage, area, tools] = [box("[data-scene-middle]")!, box("[data-scene-stage]")!, box(".scene-stage-wrap")!, box(".scene-tools")!];
    if (!isSingle && middle.width < 420) found.push(`Mitte ${String(middle.width)}px`);
    if (stage.left < area.left - 0.5 || stage.right > area.right + 0.5 || stage.top < area.top - 0.5 || stage.bottom > area.bottom + 0.5) {
      found.push("Bühne ragt aus ihrer Fläche");
    }
    if (Math.abs(stage.left + stage.right - area.left - area.right) > 1) found.push("Bühne nicht mittig");
    if (tools.left < middle.left - 0.5 || tools.right > middle.right + 0.5) found.push("Zeile breiter als die Spalte");
    const ratio = Number(getComputedStyle(document.querySelector("[data-scene-stage]")!).getPropertyValue("--scene-ratio"));
    if (Math.abs(stage.width / stage.height / ratio - 1) > 0.01) found.push(`Bühne ${String(stage.width)} × ${String(stage.height)}`);
    if (!isSingle && parts.some(({ rect }) => rect.bottom > innerHeight)) found.push("ragt unten aus dem Fenster");
    // Was in den Zeilen steht, liegt nebeneinander und ganz darin.
    for (const row of [".scene-head", ".scene-bar", ".scene-tools"]) {
      const outer = document.querySelector(row)!;
      const bounds = outer.getBoundingClientRect();
      const items = [...outer.querySelectorAll<HTMLElement>("h1,p,button,select,summary,.scene-hints")]
        .filter((item) => item.offsetWidth > 1 && !item.closest(".float")).map((item) => ({ item, rect: item.getBoundingClientRect() }));
      for (const [index, { item, rect }] of items.entries()) {
        const label = `${row}: ${item.textContent?.slice(0, 20) ?? ""}`;
        if (rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5) found.push(`${label} ragt heraus`);
        for (const { item: next, rect: other } of items.slice(index + 1)) {
          if (!item.contains(next) && rect.left < other.right - 0.5 && rect.right > other.left + 0.5 && rect.top < other.bottom - 0.5 &&
            rect.bottom > other.top + 0.5) found.push(`${label} liegt über ${next.textContent?.slice(0, 20) ?? ""}`);
        }
      }
    }
    return found;
  }, isSingle)];
}

const viewports = [[1519, 739], [1280, 720], [1100, 739], [1099, 739], [900, 739], [390, 844]] as const;

for (const [width, height] of viewports) {
  for (const [format, size] of [["16:9", LANDSCAPE], ["9:16", PORTRAIT]] as const) {
    test(`the scene editor fits at ${String(width)} x ${String(height)} in ${format}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openFilled(page, { size, alerts: 31, widgets: 20 });
      const name = `${String(width)}x${String(height)}-${format.replace(":", "x")}`;
      expect(await faultsOf(page)).toEqual([]);
      await shot(page, `${name}-nichts-gewaehlt`);
      if (width < 900) await shot(page, `${name}-ganz`, true);
      const row = page.locator('.scene-list-row[data-target-id="9003"]');
      if (await row.isVisible()) await row.click();
      expect(await faultsOf(page), "gewählt").toEqual([]);
      if (width < 900) return;
      await shot(page, `${name}-gewaehlt`);

      // Jede Kombination der Spalten, die es hier gibt.
      const isOpen = async (column: "Liste" | "Einstellungen") => await toggle(page, column).getAttribute("aria-expanded") === "true";
      for (const column of ["Einstellungen", "Liste", "Einstellungen"] as const) {
        await toggle(page, column).click();
        await expect(toggle(page, column)).toBeFocused();
        const open = [await isOpen("Liste"), await isOpen("Einstellungen")];
        if (width < 1100) expect(open).not.toEqual([true, true]);
        expect(await faultsOf(page), `offen: ${open.join()}`).toEqual([]);
        if (!open[0] && !open[1]) await shot(page, `${name}-eingeklappt`);
      }
    });
  }
}

test("both columns folded at 1519 x 739: the stage uses the height, and the browser remembers it", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page);
  const stage = page.locator("[data-scene-stage]");
  const before = (await stage.boundingBox())!;
  await shot(page, "1519x739-wenig");
  await toggle(page, "Liste").click();
  await toggle(page, "Einstellungen").click();
  expect((await stage.boundingBox())!.width).toBeGreaterThan(before.width + 80);
  expect(await faultsOf(page)).toEqual([]);
  // Eingeklappt ist die Spalte nicht mit der Tastatur zu erreichen.
  await toggle(page, "Liste").focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement!.closest(".scene-column"))).toBeNull();
  await page.reload();
  await expect(toggle(page, "Liste")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("[data-scene-list]")).toBeHidden();
});

test("unsaved changes, a long name and a notice keep the stage where it is", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, { name: "Ein Name, der vierzig Zeichen lang ist xx" });
  const stage = page.locator("[data-scene-stage]");
  const before = await stage.boundingBox();
  const row = page.locator('.scene-list-row[data-target-id="9003"]');
  await row.click();
  await page.locator('[data-scene-stage] [data-scene-id="9003"]').press("ArrowRight");
  await expect(page.locator("[data-scene-status]")).toContainText("Noch nicht gespeichert");
  expect(await stage.boundingBox()).toEqual(before);
  expect(await faultsOf(page)).toEqual([]);
  await shot(page, "1519x739-ungespeichert");
  // Die Hilfe öffnet nach oben und bleibt im Bild.
  await page.locator("[data-scene-help] > summary").click();
  const help = (await page.locator(".scene-help-popover").boundingBox())!;
  expect(help.y).toBeGreaterThanOrEqual(0);
  expect(help.x + help.width).toBeLessThanOrEqual(1519);
  await shot(page, "1519x739-hilfe");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-scene-own-settings]")).toBeVisible();
  // Umbenennen verschiebt nichts darunter.
  const format = page.locator("[data-box-preset]");
  const at = await format.boundingBox();
  await page.getByRole("button", { name: "Umbenennen" }).click();
  await expect(page.getByLabel("Name der Szene")).toBeFocused();
  expect(await format.boundingBox()).toEqual(at);
  await shot(page, "1519x739-umbenennen");
});

test("a full list at 1519 x 739 with something taken out: the page does not scroll, and every control has a name in words", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, { alerts: 31 });
  const list = page.locator("[data-scene-list]");
  const row = (target: string) => page.locator(`.scene-list-row[data-target-id="${target}"]`);
  await row("9003").getByRole("button", { name: "Entfernen: Alert Nummer 3", exact: true }).click();
  await row("9004").getByRole("button", { name: "Alert Nummer 4 in Gaming ausschalten", exact: true }).click();
  expect(await faultsOf(page)).toEqual([]);
  await expect(page.locator(".scene-list-row").last()).not.toBeInViewport();

  await expect(list.getByRole("searchbox", { name: "Platzierungen suchen" })).toBeVisible();
  await expect(list.getByRole("button", { name: "Mehrere wählen", exact: true })).toBeVisible();
  const names = [
    ["widget:801", "Wortliste 1, an", ["Wortliste 1 in Gaming ausschalten", "Entfernen: Wortliste 1"]],
    ["topfi", "Topfi, wenn Topfi spricht", []],
    ["9001", "Alert Nummer 1, spielt hier", ["Alert Nummer 1 in Gaming ausschalten", "Entfernen: Alert Nummer 1"]],
    ["9002", "Alert Nummer 2, aus, spielt nirgends", ["Alert Nummer 2 in Gaming einschalten", "Entfernen: Alert Nummer 2"]],
    ["9003", "Alert Nummer 3, wird entfernt, spielt dann nirgends", ["Zurückholen: Alert Nummer 3"]],
    ["9004", "Alert Nummer 4, wird ausgeschaltet, spielt dann nirgends", ["Alert Nummer 4 in Gaming einschalten", "Entfernen: Alert Nummer 4"]]
  ] as const;
  for (const [target, name, buttons] of names) {
    await expect(row(target)).toHaveAccessibleName(name);
    await expect(row(target).getByRole("button")).toHaveCount(buttons.length);
    for (const button of buttons) await expect(row(target).getByRole("button", { name: button, exact: true })).toBeVisible();
  }
  // Für die Tabulatortaste ist die Liste ein Ziel.
  expect(await list.locator(".scene-list-row,.scene-list-row button").evaluateAll((items: HTMLElement[]) =>
    items.filter(({ tabIndex }) => tabIndex >= 0).length)).toBe(1);
  await shot(page, "1519x739-entfernt");
});

for (const [width, height] of [[1519, 739], [1280, 720], [900, 739]] as const) {
  test(`a conflict above the stage fits at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFilled(page);
    const moved = page.locator('.scene-list-row[data-target-id="9003"]');
    await moved.click();
    await page.locator('[data-scene-stage] [data-scene-id="9003"]').press("ArrowRight");
    await page.route("**/api/c/4567/overlays/main/content", (route) => route.fulfill({ status: 409, json: { error: "revision_conflict" } }));
    // Nebenan hat ihn jemand woanders hingelegt.
    await page.route("**/api/c/4567/alerts", async (route) => {
      const real = await route.fetch();
      const data = await real.json() as { alerts: Array<{ doc: object }> };
      const alerts = Array.from({ length: 5 }, (_, index) => ({ ...data.alerts[0], id: 9001 + index, record_id: `aufbau-alert-${String(index)}`,
        name: `Alert Nummer ${String(index + 1)}`, places: [{ overlay: "main", on: index !== 1, place: null }],
        doc: { ...data.alerts[0]!.doc, frame: { w: 800, h: 300, x: 1, y: 2, sw: 20 } } }));
      await route.fulfill({ response: real, json: { ...data, alerts } });
    });
    await page.locator("[data-page-save]").click();
    await expect(page.locator("[data-scene-conflicts]")).toBeVisible();
    await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
    await expect(page.getByRole("button", { name: "Stand von nebenan übernehmen" })).toBeInViewport({ ratio: 1 });
    expect(await faultsOf(page)).toEqual([]);
    await shot(page, `${String(width)}x${String(height)}-konflikt`);
  });
}

test("at 390 px the chosen row leads to its settings and back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFilled(page, { alerts: 31, widgets: 20 });
  await expect(toggle(page, "Liste")).toHaveCount(0);
  const row = page.locator('.scene-list-row[data-target-id="9020"]');
  const before = (await row.evaluate((element) => element.getBoundingClientRect().top + scrollY));
  await row.click();
  expect(await row.evaluate((element) => element.getBoundingClientRect().top + scrollY), "nichts springt").toBeCloseTo(before, 0);
  await shot(page, "390x844-zeile");
  await row.getByRole("button", { name: "Einstellungen: Alert Nummer 20" }).click();
  const heading = page.locator("[data-scene-settings]").getByRole("heading", { name: "Alert Nummer 20" });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport({ ratio: 1 });
  await shot(page, "390x844-einstellungen");
  const field = page.getByLabel("Alert Nummer 20 X %");
  await field.fill("33");
  await field.press("Enter");
  await page.getByRole("button", { name: "Zurück zur Liste" }).click();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-scene-stage] [data-scene-id="9020"]')).toHaveAttribute("style", /left: 33%/u);

  const small = async () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(
    ":is(.scene-head,.scene-bar,.scene-tools,.scene-column) :is(button,a[href],input,select,summary,[tabindex='0'])")]
    .filter((item) => item.offsetWidth > 0 && !item.closest(".float"))
    .map((item) => ({ name: item.getAttribute("aria-label") ?? item.textContent, rect: item.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width < 44 || rect.height < 44)
    .map(({ name, rect }) => `${name ?? ""}: ${String(rect.width)} × ${String(rect.height)}`));
  expect(await small(), "gewählt").toEqual([]);
  await row.press("Escape");
  await page.getByRole("button", { name: "Umbenennen" }).click();
  expect(await small(), "Einstellungen der Szene").toEqual([]);
});

for (const width of [1100, 1280, 1519]) {
  test(`at ${String(width)} px a mark ends within its row`, async ({ page }) => {
    await page.setViewportSize({ width, height: 739 });
    await openFilled(page);
    const row = page.locator('.scene-list-row[data-target-id="9002"]');
    await row.getByRole("button", { name: "Alert Nummer 2 in Gaming einschalten", exact: true }).click();
    const mark = row.locator(".draft-mark");
    await expect(mark).toHaveText("wird eingeschaltet");
    const [inner, outer] = [(await mark.boundingBox())!, (await row.locator(".scene-list-sub").boundingBox())!];
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    // Gekürzt oder nicht: Der ganze Wortlaut steht im Titel und im Namen der Zeile.
    await expect(row.locator(".scene-list-sub")).toHaveAttribute("title", /wird eingeschaltet/u);
    await expect(row).toHaveAccessibleName(/wird eingeschaltet/u);
    await shot(page, `${String(width)}x739-marke`);
  });
}
