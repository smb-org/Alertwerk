import { openLine, openView, openScene } from "./navigation";
import type { ViewId } from "../../src/dashboard/shell/views";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { layoutOf } from "./layout";
import { placeTopfi, switchAlert } from "./scene-content";
import { saveScene } from "./scene-controls";
import { settingsPath, type E2ESession } from "./session";
import { createStandardAlertDocument } from "../../src/composition-presets";

async function openSettings(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", {
    headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` }
  });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const session = JSON.parse(body) as E2ESession;
  await page.goto(settingsPath(session));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
}

// Pult und Ereignisse sollen nicht leer sein: ein gespielter Alert (ohne Ton und Video), dazu Ereignisse ohne Alert.
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openSettings(page);
  const setup = await page.evaluate(async (doc) => {
    const post = async <T>(path: string, body: unknown): Promise<T> => {
      const response = await fetch(`/api/c/4567${path}`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return await response.json() as T;
    };
    const alert = await post<{ id: number }>("/alerts", { name: "Pult-Vorgeschichte", doc, expected_revision: 0 });
    for (let index = 0; index < 12; index++) await post("/test", { event_type: "channel.shoutout.create" });
    const { links } = await (await fetch("/api/c/4567/links")).json() as { links: { overlay: string } };
    return { alertId: alert.id, overlay: links.overlay };
  }, createStandardAlertDocument());
  await switchAlert(page, "main", setup.alertId, true);
  const overlay = await context.newPage();
  await overlay.goto(setup.overlay);
  await page.evaluate(async (alertId) => {
    const sent = await fetch("/api/c/4567/test", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "alertwerk.test", force_alert_id: alertId, run_fx: false }) });
    if (!sent.ok) throw new Error(`test alert: ${sent.status} ${await sent.text()}`);
  }, setup.alertId);
  await expect.poll(() => page.evaluate(async () => {
    const list = await (await fetch("/api/c/4567/events?type=alertwerk.test&limit=1")).json() as
      { events: Array<{ status: string }> };
    return list.events[0]?.status;
  }), { timeout: 30_000 }).toBe("done");
  await overlay.close();
  await page.evaluate(async (alertId) => {
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as
      { alerts: Array<{ id: number; revision: number; record_id: string }> };
    const alert = alerts.find((item) => item.id === alertId)!;
    const removed = await fetch(`/api/c/4567/alerts/${String(alert.id)}`, { method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: alert.revision, expected_record_id: alert.record_id }) });
    if (!removed.ok) throw new Error(`delete alert: ${removed.status} ${await removed.text()}`);
  }, setup.alertId);
  await context.close();
});

test.beforeEach(async ({ page }) => {
  await openSettings(page);
  await openLine(page);
});

test("SPA shell keeps its frame and head in place while views change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const sections = [
    { id: "rules", name: "Regeln" }, { id: "alerts", name: "Alerts" }, { id: "scene", name: "Szenen" },
    { id: "media", name: "Medien" }, { id: "counters", name: "Zähler" }, { id: "lists", name: "Listen" },
    { id: "voice", name: "Stimme" }, { id: "connection", name: "Verbindung" }, { id: "topfi", name: "Topfi" },
    { id: "team", name: "Team" }, { id: "widgets", name: "Widgets" },
    { id: "desk", name: "Pult" }, { id: "event-log", name: "Ereignisse" }, { id: "changes", name: "Änderungen" }
  ] as const;
  const rail = page.getByRole("navigation", { name: "Einstellungsbereiche" });
  await expect(rail.locator("[data-place]")).toHaveText(["Live", "Regeln", "Szenen", "Alerts", "Widgets", "Material", "Kanal", "Änderungen"]);
  await expect(page.locator("[data-panel]")).toHaveCount(sections.length);
  const frame = async () => ({ rail: await rail.boundingBox(), header: await page.locator(".channel-header").boundingBox(),
    live: await page.locator("[data-live-status]").boundingBox(), overlay: await page.locator("[data-shell-status]").boundingBox() });
  await expect(page.locator("[data-shell-status]")).not.toContainText("wird geprüft");
  const before = await frame();

  for (const { id, name } of sections) {
    await openView(page, id);
    await expect(page.locator(`[data-section="${id}"]`)).toHaveAttribute("aria-current", "page");
    await expect(page.locator(`[data-panel="${id}"]`)).toBeVisible();
    await expect(page.locator("[data-current-section]")).toHaveText(name);
    expect(await frame(), id).toEqual(before);
  }
  await page.locator("[data-channel-identity]").click();
  await expect(page.getByRole("link", { name: "Alle Kanäle" })).toHaveAttribute("href", "/channels");
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 360, height: 800 });
  const mobile = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    railBottom: document.querySelector(".rail")!.getBoundingClientRect().bottom
  }));
  expect(mobile.width).toBeLessThanOrEqual(mobile.viewport);
  expect(mobile.railBottom).toBe(800);
});

test("every view has an address that survives reload, back and forward", async ({ page }) => {
  await openView(page, "counters");
  await expect(page).toHaveURL(/#material\/zaehler$/u);
  await openView(page, "topfi");
  await page.goBack();
  await expect(page.locator('[data-panel="counters"]')).toBeVisible();
  await page.goForward();
  await expect(page.locator('[data-panel="topfi"]')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-panel="topfi"]')).toBeVisible();
  await page.goto(page.url().replace(/#.*$/u, "#nirgends"));
  await expect(page.locator('[data-panel="desk"]')).toBeVisible();
});

test("scenes have their own addresses, and staying keeps scene and address", async ({ page }) => {
  const scene = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/overlays", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Hochkant", w: 1080, h: 1920 }) });
    if (!response.ok) throw new Error(`scene: ${response.status}`);
    return await response.json() as { key: string; record_id: string; revision: number };
  });
  const own = `#szenen/${scene.key}`;
  const heading = (name: string) => page.locator('[data-panel="scene"]').getByRole("heading", { name, exact: true, level: 1 });
  const hash = () => page.evaluate(() => window.location.hash);
  // Wie in der Adresszeile: Der Browser legt den Eintrag selbst an.
  const type = (address: string) => page.evaluate((value) => { window.location.hash = value; }, address);
  const leave = page.locator("dialog[data-leave-ask]");
  try {
    await openView(page, "counters");
    // Die frühere Adresse hinterlässt nur einen Eintrag, von dem „Zurück“ nicht wieder nach vorn führt.
    await type("#alerts/szene");
    await expect(heading("Szenen")).toBeVisible();
    await expect.poll(hash).toBe("#szenen");
    await page.goBack();
    await expect(page.locator('[data-panel="counters"]')).toBeVisible();
    expect(await hash()).toBe("#material/zaehler");
    await page.goForward();
    await expect(heading("Szenen")).toBeVisible();

    await type(own);
    await expect(heading("Hochkant")).toBeVisible();
    // Jede Szene zeigt ihre eigene Größe.
    await expect(page.locator("[data-box-preset]")).toHaveValue("9:16");
    await page.reload();
    await expect(heading("Hochkant")).toBeVisible();
    await type("#szenen/main");
    await expect(heading("Hauptszene")).toBeVisible();
    await page.goBack();
    await expect(heading("Hochkant")).toBeVisible();
    await page.goForward();
    await expect(heading("Hauptszene")).toBeVisible();

    const preset = page.locator("[data-box-preset]");
    await preset.selectOption("9:16", { force: true });
    for (const away of [() => page.evaluate(() => { window.history.back(); }), () => page.evaluate(() => { window.history.go(-2); }),
      () => type(own), () => page.locator('.rail [data-place="scenes"]').click()]) {
      await away();
      await expect(leave.getByRole("button", { name: "Abbrechen" })).toBeFocused();
      await expect.poll(hash).toBe("#szenen/main");
      await page.keyboard.press("Escape");
      await expect(leave).toBeHidden();
      await expect(preset).toHaveValue("9:16");
    }
    // „Zurück“ bei offenem Dialog bricht ab.
    await page.locator('.rail [data-place="scenes"]').click();
    await expect(leave).toBeVisible();
    await page.evaluate(() => { window.history.back(); });
    await expect(leave).toBeHidden();
    await expect.poll(hash).toBe("#szenen/main");
    await expect(preset).toHaveValue("9:16");

    await page.evaluate(() => { window.history.back(); });
    await expect(leave.getByRole("heading")).toHaveText("Hauptszene hat ungespeicherte Änderungen");
    await expect(leave).toContainText("bevor du Hochkant öffnest.");
    await leave.getByRole("button", { name: "Verwerfen" }).click();
    await expect(heading("Hochkant")).toBeVisible();
    expect(await hash()).toBe(own);
    // „Verwerfen“ hat die Größe zurückgesetzt.
    await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
    // Der nachgeholte Schritt ist derselbe im Verlauf: Weiter zurück liegt nicht wieder die verlassene Szene.
    await page.goBack();
    await expect(heading("Hauptszene")).toHaveCount(0);
    await page.goForward();
    await expect(heading("Hochkant")).toBeVisible();

    await type("#szenen/gibtesnicht");
    await expect(page.getByText("Diese Szene gibt es nicht mehr.")).toBeVisible();
    await expect(heading("Szenen")).toBeFocused();
    await page.getByRole("link", { name: "Zu den Szenen" }).click();
    await expect(page.locator('[data-scene-row="main"]')).toBeVisible();
    expect(await hash()).toBe("#szenen");
  } finally {
    await page.evaluate(async ({ key, record_id, revision }) => {
      await fetch(`/api/c/4567/overlays/${key}`, { method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: revision, expected_record_id: record_id }) });
    }, scene);
  }
});

test.describe("overlay warning", () => {
  const overlayUrl = async (page: import("@playwright/test").Page) => page.evaluate(async () => {
    const response = await fetch("/api/c/4567/links");
    return (await response.json() as { links?: { overlay?: string } }).links?.overlay ?? null;
  });
  const chip = (page: import("@playwright/test").Page) => page.locator("[data-overlay-warning]");
  const popover = (page: import("@playwright/test").Page) => page.locator("[data-overlay-popover]");

  for (const size of [{ width: 1440, height: 900 }, { width: 360, height: 740 }]) {
    test(`overlay warning leads to the copied URL in two clicks at ${String(size.width)} px`, async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.setViewportSize(size);
      const expected = await overlayUrl(page);
      expect(expected).toBeTruthy();
      await chip(page).click();
      const copy = popover(page).getByRole("button", { name: "Overlay-URL kopieren" });
      await expect(copy).toBeEnabled();
      await copy.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    });
  }

  test("overlay popover fits a 360 px wide window", async ({ page }) => {
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await chip(page).click();
      await expect(popover(page)).toBeVisible();
      const boxes = await page.evaluate(() => {
        const rect = (element: Element | null) => {
          const box = element?.getBoundingClientRect();
          return box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null;
        };
        return {
          popover: rect(document.querySelector("[data-overlay-popover]")),
          chip: rect(document.querySelector("[data-overlay-warning]")),
          channels: rect(document.querySelector("[data-channel-identity]")),
          scrollWidth: document.documentElement.scrollWidth,
          viewport: innerWidth
        };
      });
      for (const key of ["popover", "chip", "channels"] as const) {
        const box = boxes[key]!;
        expect(box, key).toBeTruthy();
        expect(box.left, `${key} left at ${String(width)}`).toBeGreaterThanOrEqual(0);
        expect(box.right, `${key} right at ${String(width)}`).toBeLessThanOrEqual(width);
      }
      expect(boxes.scrollWidth).toBeLessThanOrEqual(boxes.viewport);
      // Keine Überlappung im Kopf: Kanalumschalter und Chip nebeneinander. "Abmelden" steht am Handy nur in der Kanalliste.
      expect(boxes.chip!.left).toBeGreaterThanOrEqual(boxes.channels!.right);
      await expect(page.getByRole("button", { name: "Abmelden" })).toBeHidden();
      await page.keyboard.press("Escape");
    }
  });

  test("connecting an overlay closes the popover", async ({ page, context }) => {
    const url = await overlayUrl(page);
    expect(url).toBeTruthy();
    await chip(page).click();
    await popover(page).getByRole("button", { name: "Overlay-URL kopieren" }).focus();
    const overlay = await context.newPage();
    try {
      await overlay.goto(url!);
      await expect(page.locator("[data-shell-status]")).toContainText("Overlay verbunden", { timeout: 20_000 });
      await expect(popover(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement === document.querySelector("header.global-header"))).toBe(true);
    } finally {
      await overlay.close();
    }
  });

  test("Escape closes the popover in an open editor, shrinking the window keeps it reachable", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openView(page, "alerts");
    await page.locator("[data-alert-list] .alert-tile [data-alert-open]").first().click();
    await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
    await chip(page).click();
    await popover(page).focus();
    await page.evaluate(() => {
      (window as unknown as { escapes: number }).escapes = 0;
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") (window as unknown as { escapes: number }).escapes++; });
    });
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { escapes: number }).escapes)).toBe(0);
    await chip(page).click();
    await popover(page).focus();
    // Der Kopf bleibt auch im schmalen Editor stehen, Chip und Popover bleiben also erreichbar.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(chip(page)).toBeInViewport();
    await expect(popover(page)).toBeInViewport();
  });

  test("connected chip shows only its sign on a phone", async ({ page, context }) => {
    const url = await overlayUrl(page);
    expect(url).toBeTruthy();
    await page.setViewportSize({ width: 360, height: 740 });
    const overlay = await context.newPage();
    try {
      await overlay.goto(url!);
      await expect(page.locator("[data-shell-status]")).toContainText("Overlay verbunden", { timeout: 20_000 });
      await expect.poll(async () => (await page.locator("[data-shell-status] .status-text").boundingBox())!.width).toBeLessThanOrEqual(2);
    } finally {
      await overlay.close();
    }
  });
});

test.describe("rule card header on phones", () => {
  const box = async (locator: import("@playwright/test").Locator) => (await locator.boundingBox())!;

  for (const width of [360, 320]) {
    test(`rule card titles and actions fit a phone at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      const tabs = page.locator(".event-tabs [role=tab]");
      const count = await tabs.count();
      expect(count).toBeGreaterThan(3);
      for (let index = 0; index < count; index++) {
        await tabs.nth(index).click();
        // Die Zahl der Regeln kommt mit den Daten und bricht den Kopf um. Danach alles in einem Schritt messen.
        await expect(page.locator(".rules-count")).not.toBeEmpty();
        const { card, title, template, add } = await page.evaluate(() => {
          const rect = (selector: string) => {
            const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
            return { x, y, width, height };
          };
          return { card: rect(".rules-list"), title: rect(".rules-count"), template: rect("[data-rule-template]"),
            add: rect("[data-new-rule]") };
        });
        const name = await tabs.nth(index).evaluate((element) => element.firstChild?.textContent);
        expect(title.height, name ?? "").toBeLessThanOrEqual(21);
        expect(Math.abs(template.y - add.y), name ?? "").toBeLessThanOrEqual(1);
        expect(Math.min(template.y, add.y), name ?? "").toBeGreaterThanOrEqual(title.y + title.height);
        for (const part of [title, template, add]) {
          expect(part.x).toBeGreaterThanOrEqual(card.x);
          expect(part.x + part.width).toBeLessThanOrEqual(card.x + card.width);
        }
        expect(add.x + add.width).toBeLessThanOrEqual(card.x + card.width);
        expect(add.y + add.height).toBeLessThanOrEqual(card.y + card.height);
      }
    });
  }

  test("rule template menu stays inside the card on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator("[data-rule-template]").click();
    const menu = page.locator("[data-rule-template-menu]");
    await expect(menu).toBeVisible();
    const card = await box(page.locator(".rules-list"));
    const menuBox = await box(menu);
    expect(menuBox.x).toBeGreaterThanOrEqual(card.x);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(card.x + card.width);
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(card.y + card.height);
    const items = menu.locator("button");
    for (let index = 0; index < await items.count(); index++) {
      const item = await box(items.nth(index));
      expect(item.x).toBeGreaterThanOrEqual(card.x);
      expect(item.x + item.width).toBeLessThanOrEqual(card.x + card.width);
      expect(item.y + item.height).toBeLessThanOrEqual(card.y + card.height);
    }
    const first = await box(items.first());
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-template-kind]")?.getAttribute("data-template-kind"),
      { x: first.x + first.width / 2, y: first.y + first.height / 2 });
    expect(hit).toBe("Bot-Schutz");
  });

  test("rule template menu scrolls in a low window", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 260 });
    await page.locator(".event-tabs [role=tab]", { hasText: "Sub" }).first().click();
    await page.locator("[data-rule-template]").click();
    const menu = page.locator("[data-rule-template-menu]");
    await expect(menu).toBeVisible();
    const card = await box(page.locator(".rules-list"));
    const menuBox = await box(menu);
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(card.y + card.height + 0.5);
    const overflow = await menu.evaluate((element) => element.scrollHeight - element.clientHeight);
    expect(overflow).toBeGreaterThan(0);
    const target = menu.locator("[data-template-kind='Topfi teilweise']");
    const inView = async () => {
      const item = await box(target);
      const menuNow = await box(menu);
      const rail = await box(page.locator(".rail"));
      const nav = await box(page.locator(".global-header"));
      return item.y >= Math.max(menuNow.y, nav.y + nav.height) && item.y + item.height <= menuNow.y + menuNow.height &&
        item.y + item.height <= rail.y;
    };
    // Wheel over the part of the menu that is visible between navigation and save bar: first the menu scrolls, then the page.
    const visibleBand = async () => page.evaluate(() => {
      const nav = document.querySelector(".global-header")!.getBoundingClientRect();
      const bar = document.querySelector(".rail")!.getBoundingClientRect();
      const menuRect = document.querySelector("[data-rule-template-menu]")!.getBoundingClientRect();
      const top = Math.max(nav.bottom, menuRect.top);
      const bottom = Math.min(bar.top, menuRect.bottom);
      return { x: menuRect.left + menuRect.width / 2, y: (top + bottom) / 2, height: bottom - top };
    });
    for (let step = 0; step < 12 && !(await inView()); step++) {
      const band = await visibleBand();
      if (band.height <= 0) {
        await page.mouse.move(5, 150);
      } else {
        await page.mouse.move(band.x, band.y);
      }
      await page.mouse.wheel(0, 40);
      await page.waitForTimeout(50);
    }
    expect(await inView()).toBe(true);
    await target.click();
    await expect(menu).toBeHidden();
    await expect(page.locator("[data-rule-editor-event]")).toBeVisible();
  });

  test("open template menu stays below the sticky header", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator("[data-rule-template]").click();
    const menu = page.locator("[data-rule-template-menu]");
    await expect(menu).toBeVisible();
    // Ohne Seitenspalte ist die Seite kurz; zum Unterschieben unter den Kopf braucht sie Länge.
    await page.evaluate(() => { document.body.style.minHeight = "3000px"; });
    const menuTop = await menu.evaluate((element) => element.getBoundingClientRect().top + scrollY);
    await page.evaluate((top) => scrollTo(0, top - 10), menuTop);
    const result = await page.evaluate(() => {
      const header = document.querySelector(".global-header")!.getBoundingClientRect();
      const menu = document.querySelector("[data-rule-template-menu]")!.getBoundingClientRect();
      const x = menu.left + 20;
      const hit = (y: number, selector: string) => !!document.elementFromPoint(x, y)?.closest(selector);
      return {
        menuTop: menu.top, menuBottom: menu.bottom, headerBottom: header.bottom,
        headerHit: hit(header.top + header.height / 2, ".global-header"),
        menuHit: hit(header.bottom + 8, "[data-rule-template-menu]")
      };
    });
    expect(result.menuTop).toBeLessThan(result.headerBottom);
    expect(result.menuBottom).toBeGreaterThan(result.headerBottom + 8);
    expect(result.headerHit).toBe(true);
    expect(result.menuHit).toBe(true);
  });
});

test.describe("save bar on phones", () => {
  type PageT = import("@playwright/test").Page;
  const longText = "Ungespeicherte Änderungen in einem anderen Bereich";
  const box = async (locator: import("@playwright/test").Locator) => (await locator.boundingBox())!;
  const shown = async (locator: import("@playwright/test").Locator) => {
    if (await locator.count() === 0) return false;
    const rect = await locator.boundingBox();
    return rect !== null && rect.width > 2 && rect.height > 2;
  };
  const openSection = async (page: PageT, section: string) => {
    await openView(page, section as ViewId);
    await expect(page.locator(`[data-section="${section}"]`)).toHaveAttribute("aria-current", "page");
  };
  // A changed Topfi setting stays as a draft of another section once Listen is open.
  const otherDraft = async (page: PageT) => {
    await openView(page, "topfi");
    await page.getByLabel("Untertitel").click();
    await expect(page.locator("[data-page-save]")).toBeEnabled();
  };
  // A changed scene format is a draft only while its editor is open.
  const sceneDraft = async (page: PageT) => {
    await openScene(page);
    const preset = page.locator("[data-box-preset]");
    const current = await preset.inputValue();
    const other = await preset.locator("option").evaluateAll((options, value) =>
      (options as HTMLOptionElement[]).map((option) => option.value).find((option) => option !== value && option !== ""), current);
    await preset.selectOption(other!);
    await expect(page.locator("[data-page-save]")).toBeEnabled();
  };
  test.beforeEach(({ page }) => { page.on("dialog", (dialog) => { void dialog.accept(); }); });
  // Stellt den Ausgangszustand her und prüft die Antwort: Ein 409 hieße, dass der gemeinsame Testkanal verändert bleibt.
  const restoreConfig = async (page: PageT, baseline: unknown) => {
    const status = await page.evaluate(async (state) => {
      const base = state as { config: { alert_box: unknown; scene_bg?: unknown; block_terms: unknown } };
      const current = await fetch("/api/c/4567/config").then((response) => response.json()) as { revision: number };
      const response = await fetch("/api/c/4567/config", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: current.revision, alert_box: base.config.alert_box,
          scene_bg: base.config.scene_bg ?? { kind: "checker" }, block_terms: base.config.block_terms }) });
      return response.status;
    }, baseline);
    expect(status, "restore of the shared test channel").toBe(200);
  };

  for (const width of [360, 320]) {
    test(`save bar is 56 px high on phones at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await otherDraft(page);
      await openSection(page, "lists");
      const bar = await box(page.locator(".savebar"));
      expect(bar.height).toBe(56);
      // Der Speicherblock schwebt 8 px über der unteren Leiste.
      expect(bar.y + bar.height).toBe((await box(page.locator(".rail"))).y - 8);
      const discard = await box(page.locator("[data-page-discard]"));
      const save = await box(page.locator("[data-page-save]"));
      expect(discard.height).toBe(44);
      expect(save.height).toBe(44);
      const short = page.locator("[data-page-save-short]");
      await expect(short).toHaveText("Ungespeichert");
      const text = await box(short);
      expect(text.height).toBeLessThanOrEqual(18);
      expect(text.x + text.width).toBeLessThanOrEqual(discard.x);
      const long = await box(page.locator("[data-page-save-state]"));
      expect(long.width).toBeLessThanOrEqual(2);
      const tree = await page.locator(".savebar").ariaSnapshot();
      expect(tree).toContain(longText);
      expect(tree).not.toMatch(/Ungespeichert$/m);
    });
  }

  test("save bar keeps its long text above 600 px", async ({ page }) => {
    await page.setViewportSize({ width: 601, height: 740 });
    await otherDraft(page);
    await openSection(page, "lists");
    const bar = await box(page.locator(".savebar"));
    expect(bar.height).toBe(56);
    const state = page.locator("[data-page-save-state]");
    await expect(state).toHaveText(longText);
    const rect = await box(state);
    const discard = await box(page.locator("[data-page-discard]"));
    // At 601 px the sentence may need a second line; it must stay whole and inside the bar.
    expect(rect.height).toBeLessThanOrEqual(40);
    expect(rect.y).toBeGreaterThanOrEqual(bar.y);
    expect(rect.y + rect.height).toBeLessThanOrEqual(bar.y + bar.height);
    expect(rect.x + rect.width).toBeLessThanOrEqual(discard.x);
    expect(await shown(page.locator("[data-page-save-short]"))).toBe(false);
  });

  test("save bar switches texts at 600 px and shows one text while saving", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 740 });
    const baseline = await page.evaluate(async () => fetch("/api/c/4567/config").then((response) => response.json()));
    await sceneDraft(page);
    const short = page.locator("[data-page-save-short]");
    const state = page.locator("[data-page-save-state]");
    expect(await shown(short)).toBe(true);
    expect(await shown(state)).toBe(false);
    await page.setViewportSize({ width: 601, height: 740 });
    expect(await shown(short)).toBe(false);
    expect(await shown(state)).toBe(true);
    await page.setViewportSize({ width: 600, height: 740 });
    expect(await shown(short)).toBe(true);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // Wird erst gesetzt, wenn ein PUT abgefangen ist, und löst auf, sobald der Server ihn beantwortet hat.
    let held: Promise<void> | undefined;
    await page.route("**/api/c/4567/overlays/main/content", async (route) => {
      held = (async () => { await gate; await route.fulfill({ response: await route.fetch() }); })();
      await held;
    });
    let clicked = false;
    try {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.locator("[data-page-save]").click();
      clicked = true;
      for (const width of [360, 601]) {
        await page.setViewportSize({ width, height: 740 });
        await expect(state).toHaveText("Speichert …");
        expect(await shown(state)).toBe(true);
        expect(await shown(short)).toBe(false);
        expect(await page.getByText("Speichert …").count()).toBe(1);
        const tree = await page.locator(".savebar").ariaSnapshot();
        expect(tree.split("Speichert …").length - 1).toBe(1);
      }
      await page.setViewportSize({ width: 360, height: 740 });
      release();
      await expect(short).toHaveText("Gespeichert");
    } finally {
      release();
      // Ein gestarteter PUT muss durch sein, bevor wiederhergestellt wird, sonst scheitert die Wiederherstellung mit 409.
      // Wurde gar keiner gestartet, wartet nichts: `held` bleibt leer, und nach dem Klick gibt es nur kurz Zeit dafür.
      if (clicked) await expect.poll(() => held !== undefined, { timeout: 2000 }).toBe(true).catch(() => {});
      if (held) await held;
      await page.unroute("**/api/c/4567/overlays/main/content");
      await restoreConfig(page, baseline);
    }
  });

  test("save bar grows with larger text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await otherDraft(page);
    await openSection(page, "lists");
    const scale = (value: boolean) => page.evaluate((large) => {
      for (const element of document.querySelectorAll<HTMLElement>(".savebar button, .savebar [data-page-save-state], .savebar [data-page-save-short]")) {
        element.style.fontSize = large ? (element.tagName === "BUTTON" ? "28px" : "24px") : "";
      }
    }, value);
    await scale(true);
    await expect.poll(async () => (await box(page.locator(".savebar"))).height).toBeGreaterThan(56);
    const bar = await box(page.locator(".savebar"));
    const parts = [] as Array<{ x: number; y: number; width: number; height: number }>;
    for (const locator of [page.locator("[data-page-save-short]"), page.locator("[data-page-discard]"), page.locator("[data-page-save]")]) {
      const rect = await box(locator);
      expect(rect.x).toBeGreaterThanOrEqual(bar.x);
      expect(rect.x + rect.width).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
      expect(rect.y).toBeGreaterThanOrEqual(bar.y);
      expect(rect.y + rect.height).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
      parts.push(rect);
    }
    for (let a = 0; a < parts.length; a++) for (let b = a + 1; b < parts.length; b++) {
      const one = parts[a]!, two = parts[b]!;
      const apart = one.x + one.width <= two.x + 0.5 || two.x + two.width <= one.x + 0.5 ||
        one.y + one.height <= two.y + 0.5 || two.y + two.height <= one.y + 0.5;
      expect(apart, `parts ${a} and ${b} overlap`).toBe(true);
    }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const ends = await page.evaluate(() => {
      const bottom = document.querySelector(".savebar")!.getBoundingClientRect().top;
      const last = [...document.querySelectorAll(".workspace-main *")].filter((element) => element.checkVisibility() &&
        getComputedStyle(element).position !== "fixed").reduce((max, element) => Math.max(max, element.getBoundingClientRect().bottom), 0);
      return bottom - last;
    });
    expect(ends).toBeGreaterThanOrEqual(20);
    await scale(false);
    await expect.poll(async () => (await box(page.locator(".savebar"))).height).toBe(56);
  });

  test("content ends above the lower save bar", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const gap = () => page.evaluate(async () => {
      const main = document.querySelector<HTMLElement>(".workspace-main");
      window.scrollTo(0, document.documentElement.scrollHeight);
      if (main) main.scrollTop = main.scrollHeight;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const bar = document.querySelector(".savebar")!.getBoundingClientRect();
      const top = bar.height > 0 ? bar.top : document.querySelector(".rail")!.getBoundingClientRect().top;
      const last = [...document.querySelectorAll(".workspace-main *")].filter((element) => element.checkVisibility() &&
        getComputedStyle(element).position !== "fixed").reduce((max, element) => Math.max(max, element.getBoundingClientRect().bottom), 0);
      return top - last;
    });
    // Gemessen wird erst der fertig geladene Bereich. Kommen Regeln oder Alerts erst nach dem Scrollen an, wächst die Seite
    // unter die Leiste weiter, und gemessen würde eine veraltete Scrollstellung statt des Seitenendes.
    const loaded = {
      rules: async () => {
        await expect(page.locator("[data-rule-revision]")).toHaveText(/Revision/);
        const row = page.locator("#rules .rule-info").first();
        if (await page.locator(".rules-line[data-pane=list]").isVisible() && await row.isVisible() &&
            await page.evaluate(() => innerWidth < 900)) await row.click();
        // Die Vorschau steckt bei 360 px im zugeklappten Bereich und ändert die Seitenhöhe nicht. Gewartet wird auf den
        // Regel-Editor mit geladener Alert-Auswahl, nicht auf die Szenenkonfiguration.
        const alert = page.locator("[data-action-alert]").first();
        await expect(alert).toBeVisible();
        await expect(alert).not.toContainText(/Unbekannter Alert|Alert wählen/);
      },
      media: async () => {
        // Der Fehlerzustand rendert ebenfalls .media-empty, hat aber den Knopf „Erneut laden“.
        await expect(page.locator("[data-media-list] :is(.media-tile, .media-empty:not(:has(button)))").first()).toBeVisible();
      }
    };
    for (const section of ["rules", "media"] as const) {
      await openSection(page, section);
      await loaded[section]();
      expect(await gap(), section).toBeGreaterThanOrEqual(20);
    }
    await openSection(page, "alerts");
    await page.locator("[data-alert-list] .alert-tile [data-alert-open]").first().click();
    await expect(page.locator(".editor-layout")).toBeVisible();
    const edges = await page.evaluate(() => ({
      bar: document.querySelector(".rail")!.getBoundingClientRect().top,
      main: document.querySelector(".workspace-main")!.getBoundingClientRect().bottom,
      layout: document.querySelector(".editor-layout")!.getBoundingClientRect().bottom
    }));
    // Der Editor reicht bis an die untere Leiste und nicht darunter.
    expect(Math.abs(edges.main - edges.bar)).toBeLessThanOrEqual(1);
    expect(edges.layout).toBeLessThanOrEqual(edges.bar + 1);
  });
});

test.describe("tab strips on narrow windows", () => {
  type PageT = import("@playwright/test").Page;
  const strips = { events: ".event-tabs" } as const;
  const tabsOf = (page: PageT, strip: keyof typeof strips) => page.locator(`${strips[strip]} [role=tab]`);
  const state = (page: PageT, strip: keyof typeof strips) => page.locator(strips[strip]).evaluate((element) => ({
    fade: element.getAttribute("data-scroll-fade"),
    left: element.scrollLeft,
    max: element.scrollWidth - element.clientWidth,
    mask: getComputedStyle(element).maskImage
  }));
  const scrollStrip = (page: PageT, strip: keyof typeof strips, to: "start" | "middle" | "end") =>
    page.locator(strips[strip]).evaluate((element, target) => {
      const max = element.scrollWidth - element.clientWidth;
      element.scrollLeft = target === "start" ? 0 : target === "end" ? max : Math.round(max / 2);
    }, to);
  // The active tab lies in the strip and not under a fade that is shown.
  const visibleActive = (page: PageT, strip: keyof typeof strips) => page.locator(strips[strip]).evaluate((element) => {
    const target = element.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')!;
    const box = element.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const fade = element.getAttribute("data-scroll-fade");
    const inset = (side: "start" | "end") => fade === "both" || fade === side ? 24 : 0;
    return rect.left >= box.left + inset("start") - 0.5 && rect.right <= box.right - inset("end") + 0.5;
  });
  const focusTab = (page: PageT, strip: keyof typeof strips, index: number) =>
    tabsOf(page, strip).nth(index).evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));

  for (const width of [360, 700]) {
    test(`tab strips fade only where they continue at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      for (const strip of ["events"] as const) {
        await scrollStrip(page, strip, "start");
        await expect.poll(() => state(page, strip).then((s) => s.fade), strip).toBe("end");
        await scrollStrip(page, strip, "middle");
        await expect.poll(() => state(page, strip).then((s) => s.fade), strip).toBe("both");
        await scrollStrip(page, strip, "end");
        await expect.poll(() => state(page, strip).then((s) => s.fade), strip).toBe("start");
        expect((await state(page, strip)).mask, strip).not.toBe("none");
      }
    });
  }

  test("tab strips fade only where they continue at 800 and 1440 px", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 740 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => state(page, "events").then((s) => s.fade)).toBeNull();
  });

  // Fertiger Zustand: Schrift geladen, Reiter mit Daten da.
  const settled = async (page: PageT) => {
    await page.evaluate(async () => { await document.fonts.load("13px \"Schibsted Grotesk\""); await document.fonts.ready; });
    await expect(page.locator(".event-tabs [role=tab]").first()).toBeVisible();
  };
  const rows = (page: PageT) => page.locator(".event-tabs").evaluate((element) => {
    const tops = new Set([...element.querySelectorAll<HTMLElement>("[role=tab]")].map((tab) => Math.round(tab.getBoundingClientRect().top)));
    return { rows: tops.size, scrolls: element.scrollWidth > element.clientWidth + 1, fade: element.getAttribute("data-scroll-fade"), overflowX: getComputedStyle(element).overflowX };
  });

  for (const [width, height] of [[1519, 739], [1024, 740], [900, 740]] as const) {
    test(`event tabs wrap instead of scrolling at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await settled(page);
      const result = await rows(page);
      expect(result.scrolls).toBe(false);
      expect(result.fade).toBeNull();
      expect(result.overflowX).toBe("visible");
      // Jeder Reiter liegt ganz in der Leiste.
      const inside = await page.locator(".event-tabs").evaluate((element) => {
        const box = element.getBoundingClientRect();
        return [...element.querySelectorAll<HTMLElement>("[role=tab]")].every((tab) => {
          const rect = tab.getBoundingClientRect();
          return rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5;
        });
      });
      expect(inside).toBe(true);
      const events = tabsOf(page, "events");
      await events.last().click();
      await expect(events.last()).toHaveAttribute("aria-selected", "true");
      expect((await rows(page)).scrolls).toBe(false);
    });
  }

  test("event tabs use more than one row at 1024 px and keep arrow keys working", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 740 });
    await settled(page);
    expect((await rows(page)).rows).toBeGreaterThan(1);
    const events = tabsOf(page, "events");
    await focusTab(page, "events", 0);
    await page.keyboard.press("ArrowLeft");
    await expect(events.last()).toBeFocused();
    await expect(events.last()).toHaveAttribute("aria-selected", "true");
  });

  test("event tab widths do not change when the selection moves", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 740 });
    await settled(page);
    const widths = () => page.locator(".event-tabs [role=tab]").evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().width));
    const before = await widths();
    const events = tabsOf(page, "events");
    for (const index of [1, before.length - 1, 0]) {
      await events.nth(index).click();
      await expect(events.nth(index)).toHaveAttribute("aria-selected", "true");
      expect(await widths()).toEqual(before);
    }
  });

  test("keyboard focus moving to another tab row is not hidden behind the header", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 740 });
    await settled(page);
    const events = tabsOf(page, "events");
    expect((await rows(page)).rows).toBeGreaterThan(1);
    await focusTab(page, "events", await events.count() - 1);
    // Nur die zweite Reiterzeile liegt noch unter der klebenden Navigation im Bild.
    await page.evaluate(() => {
      const tabs = [...document.querySelectorAll<HTMLElement>(".event-tabs [role=tab]")];
      const last = tabs.at(-1)!.getBoundingClientRect();
      const edge = document.querySelector(".channel-header")!.getBoundingClientRect().bottom;
      scrollTo({ top: scrollY + last.top - edge - 4, behavior: "instant" });
    });
    await page.keyboard.press("ArrowRight");
    await expect(events.first()).toBeFocused();
    await expect(events.first()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => page.evaluate(() => {
      const nav = document.querySelector(".channel-header")!.getBoundingClientRect().bottom;
      return document.querySelector(".event-tabs [role=tab]")!.getBoundingClientRect().top >= nav;
    })).toBe(true);
  });

  test("arrow keys on the single-row phone strip do not scroll the page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    await settled(page);
    const events = tabsOf(page, "events");
    await focusTab(page, "events", 0);
    const top = await page.evaluate(() => scrollY);
    await page.keyboard.press("ArrowLeft");
    await expect(events.last()).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(top);
  });

  test("event tabs still scroll sideways on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    await settled(page);
    const result = await rows(page);
    expect(result.rows).toBe(1);
    expect(result.scrolls).toBe(true);
    expect(result.overflowX).toBe("auto");
  });

  for (const width of [360, 700]) {
    test(`arrow keys wrap around both tab strips without moving the page at ${width} px`, async ({ page }) => {
      // Niedrig genug, dass die kurze Regelliste die Seite scrollbar macht.
      await page.setViewportSize({ width, height: 600 });
      const events = tabsOf(page, "events");
      const count = await events.count();
      // Start with the strip cut off at the top of the window: focusing a tab must not scroll the page.
      await page.evaluate(() => {
        const strip = document.querySelector(".event-tabs")!;
        window.scrollTo(0, Math.max(0, strip.getBoundingClientRect().top + window.scrollY + 10));
      });
      const before = await page.evaluate(() => window.scrollY);
      expect(before).toBeGreaterThan(0);
      await focusTab(page, "events", 0);
      await page.keyboard.press("ArrowLeft");
      await expect(events.nth(count - 1)).toHaveAttribute("aria-selected", "true");
      await expect(events.nth(count - 1)).toBeFocused();
      await expect.poll(() => visibleActive(page, "events")).toBe(true);
      expect(await page.evaluate(() => window.scrollY)).toBe(before);
      await page.keyboard.press("ArrowRight");
      await expect(events.nth(0)).toHaveAttribute("aria-selected", "true");
      await expect(events.nth(0)).toBeFocused();
      await expect.poll(() => visibleActive(page, "events")).toBe(true);
      expect(await page.evaluate(() => window.scrollY)).toBe(before);

    });
  }

  for (const strip of ["events"] as const) {
    test(`the event tab stays visible while the window shrinks step by step`, async ({ page }) => {
      await page.setViewportSize({ width: 700, height: 740 });
      await scrollStrip(page, strip, "start");
      // Der letzte Reiter, der am rechten Rand noch ganz sichtbar ist, wird aktiv und liegt dann nahe der Kante.
      const index = await page.locator(strips[strip]).evaluate((element) => {
        const box = element.getBoundingClientRect();
        const tabs = [...element.querySelectorAll<HTMLElement>("[role=tab]")];
        return tabs.reduce((last, tab, at) => (tab.getBoundingClientRect().right <= box.right - 24 ? at : last), -1);
      });
      expect(index).toBeGreaterThan(0);
      await tabsOf(page, strip).nth(index).click();
      await expect(tabsOf(page, strip).nth(index)).toHaveAttribute("aria-selected", "true");
      // Mit der Tastatur zum nächsten Reiter: Die Leiste scrollt und lässt 24 px Luft zur Kante.
      await focusTab(page, strip, index);
      await page.keyboard.press("ArrowRight");
      await expect(tabsOf(page, strip).nth(index + 1)).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => visibleActive(page, strip)).toBe(true);
      for (let width = 700; width >= 360; width -= 7) {
        await page.setViewportSize({ width, height: 740 });
        await expect.poll(() => visibleActive(page, strip), `${strip} at ${width} px`).toBe(true);
      }
    });
  }

  test("leaving deeply scrolled rules only clamps the page", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator("[data-new-rule]").click();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(200);
    // Das Pult ist in einem Schritt erreichbar; bis „Ereignisse“ sind es zwei, und der Klick in den Umschalter scrollt nach oben.
    await openView(page, "desk");
    // Wird die Seite beim Nachladen kürzer, begrenzt der Browser die Position erst im nächsten Bild.
    await expect.poll(() => page.evaluate((from) =>
      window.scrollY - Math.min(from, Math.max(0, document.documentElement.scrollHeight - innerHeight)), before)).toBe(0);
  });

  for (const strip of ["events"] as const) {
    test(`tapping a partly visible event tab selects and reveals it`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await scrollStrip(page, strip, "start");
      const cut = await page.locator(strips[strip]).evaluate((element) => {
        element.scrollLeft += 24;
        const box = element.getBoundingClientRect();
        const tabs = [...element.querySelectorAll<HTMLElement>("[role=tab]")];
        const index = tabs.findIndex((tab) => tab.getBoundingClientRect().right > box.right + 1);
        const rect = tabs[index]!.getBoundingClientRect();
        return { index, x: (rect.left + box.right) / 2, y: rect.top + rect.height / 2, visible: box.right - rect.left };
      });
      expect(cut.visible).toBeGreaterThan(4);
      await page.mouse.click(cut.x, cut.y);
      await expect(tabsOf(page, strip).nth(cut.index)).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => visibleActive(page, strip)).toBe(true);
    });
  }

  test("the active event tab stays visible after returning to rules", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const events = tabsOf(page, "events");
    await focusTab(page, "events", 0);
    await page.keyboard.press("ArrowLeft");
    await expect(events.last()).toHaveAttribute("aria-selected", "true");
    await openView(page, "lists");
    await expect(page.locator('[data-section="lists"]')).toHaveAttribute("aria-current", "page");
    await openView(page, "rules");
    await expect(page.locator('[data-section="rules"]')).toHaveAttribute("aria-current", "page");
    await expect(events.last()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => visibleActive(page, "events")).toBe(true);
  });

  test("the bottom rail stays opaque above scrolled content", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.evaluate(() => window.scrollTo(0, 300));
    const look = await page.locator(".rail").evaluate((element) => {
      const style = getComputedStyle(element);
      return { mask: style.maskImage, background: style.backgroundColor };
    });
    expect(look.mask).toBe("none");
    expect(look.background).not.toMatch(/rgba\(.*, ?0\)$|transparent/);
  });

  for (const strip of ["events"] as const) {
    test(`focus ring of the first and last ${strip} tab is not clipped by its strip`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      const tabs = tabsOf(page, strip);
      const count = await tabs.count();
      for (const [index, end] of [[0, "start"], [count - 1, "end"]] as const) {
        await scrollStrip(page, strip, end);
        // A key press first, so that :focus-visible applies to the scripted focus.
        await page.keyboard.press("Shift");
        await focusTab(page, strip, index);
        const room = await tabs.nth(index).evaluate((element, selector) => {
          const style = getComputedStyle(element);
          const grow = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
          const box = element.getBoundingClientRect();
          const clip = document.querySelector(selector)!;
          const bounds = clip.getBoundingClientRect();
          return {
            style: style.outlineStyle,
            top: box.top - grow - bounds.top,
            left: box.left - grow - bounds.left,
            right: bounds.left + clip.clientWidth - (box.right + grow),
            bottom: bounds.top + clip.clientHeight - (box.bottom + grow)
          };
        }, strips[strip]);
        expect(room.style, `${strip} ${index}`).toBe("solid");
        for (const side of ["top", "bottom"] as const) expect(room[side], `${strip} ${index} ${side}`).toBeGreaterThanOrEqual(-0.5);
        // The side towards the cut-off end is the one that is clipped; the fade covers the other.
        expect(room[end === "start" ? "left" : "right"], `${strip} ${index} ${end}`).toBeGreaterThanOrEqual(-0.5);
      }
    });
  }

  test("the connection link of the overlay warning opens and focuses its view", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator("[data-overlay-warning]").click();
    await page.locator("[data-overlay-popover]").getByRole("link", { name: "Verbindung und Status" }).click();
    const tab = page.locator('[data-section="connection"]');
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(tab).toBeFocused();
  });
});

test("Topfi hint under the switch reserves room only where its text wraps", async ({ page }) => {
  await openView(page, "topfi");
  const measure = () => page.evaluate(() => ({
    box: document.querySelector(".topfi-stable-hint")!.getBoundingClientRect().height,
    text: document.querySelector("[data-topfi-hint]")!.getBoundingClientRect().height
  }));
  for (const [width, lines] of [[1024, 1], [800, 1], [360, 2]] as const) {
    await page.setViewportSize({ width, height: 800 });
    const { box, text } = await measure();
    // Eine Zeile misst rund 17 px. Mehr Platz als der Text braucht nur der längere Hinweis, und der nur bei Umbruch.
    expect(box, `${width} px`).toBeLessThan(lines * 17.5 + 1);
    expect(box).toBeGreaterThanOrEqual(text);
  }
});

for (const width of [320, 360, 430]) {
  test(`Topfi page does not scroll sideways on a phone at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openView(page, "topfi");
    const panel = page.locator("[data-panel=topfi]");
    await expect(panel).toBeVisible();
    // .workspace-main can scroll on its own, so the document alone would not show the overflow.
    const overflow = () => page.evaluate(() => ["html", ".workspace-main"].map((selector) => {
      const element = document.querySelector(selector)!;
      return element.scrollWidth - element.clientWidth;
    }));
    const secrets = panel.locator("[data-topfi-secrets]");

    expect(await overflow(), "top").toEqual([0, 0]);
    await secrets.scrollIntoViewIfNeeded();
    if (await secrets.getAttribute("open") === null) await secrets.locator("summary").click();
    await expect(panel.getByLabel("API-URL", { exact: true })).toBeVisible();
    expect(await overflow(), "secrets").toEqual([0, 0]);

    // Topfi hat keine Seitenspalte mehr, die Vorschau steht auf der Seite unter den Einstellungen.
    await expect(page.locator("[data-settings-aside]")).toBeHidden();
    await expect(panel.locator("[data-topfi-scene-box]")).toBeVisible();
    const columns = await panel.locator(".ch-column").evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect()).map(({ left, right, top }) => ({ left, right, top })));
    expect(columns).toHaveLength(2);
    for (const [index, column] of columns.entries()) {
      expect(column.left).toBeGreaterThanOrEqual(0);
      expect(column.right).toBeLessThanOrEqual(width);
      if (index) expect(column.top).toBeGreaterThan(columns[index - 1]!.top);
    }
  });
}

for (const width of [900, 1024, 1280, 1440]) {
  test(`list names stay inside their buttons at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openView(page, "lists");
    const row = page.locator(".mt-names button", { hasText: "Sperrliste" });
    await expect(row).toBeVisible();
    const fit = await row.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [...element.children].map((child) => {
        const box = child.getBoundingClientRect();
        return {
          name: child.textContent,
          // Text breiter als sein Knopf ragt über den Rand hinaus.
          overflow: child.scrollWidth - child.clientWidth,
          outside: Math.max(bounds.left - box.left, box.right - bounds.right, 0)
        };
      });
    });
    for (const child of fit) {
      expect(child.overflow, `${child.name ?? ""} ragt aus seinem Feld`).toBeLessThanOrEqual(0);
      expect(child.outside, `${child.name ?? ""} ragt aus der Zeile`).toBeLessThanOrEqual(0.5);
    }
  });
}

test.describe("full-width sections", () => {
  const overflow = (page: Page) => page.evaluate(() => ["html", ".workspace-main"].map((selector) => {
    const element = document.querySelector(selector)!;
    return element.scrollWidth - element.clientWidth;
  }));

  async function openSection(page: Page, id: string): Promise<void> {
    await openView(page, id as ViewId);
    await expect(page.locator(`[data-panel=${id}]`)).toBeVisible();
  }

  for (const id of ["topfi", "voice", "connection", "team", "lists", "counters", "media", "widgets"]) {
    test(`changed sections fit a 360 px wide window: ${id}`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await openSection(page, id);
      await expect.poll(() => overflow(page)).toEqual([0, 0]);
    });
  }

  test("typing the test sentence keeps the column open on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await openSection(page, "voice");
    const sentence = page.locator("[data-voice-text]");
    await expect(sentence).toBeVisible();
    await sentence.fill("Ein kurzer Satz");
    await page.setViewportSize({ width: 360, height: 360 });
    await sentence.press("End");
    await sentence.pressSequentially(" zum Hören");
    await expect(sentence).toBeVisible();
    await expect(sentence).toBeFocused();
    await expect(sentence).toHaveValue("Ein kurzer Satz zum Hören");
  });

  test("places Topfi from the Topfi page", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSection(page, "topfi");
    const box = page.locator("[data-topfi-scene-box]");
    await expect(box).toBeVisible();
    const placeX = async () => Number.parseFloat(await box.evaluate((element) => (element as HTMLElement).style.left));
    const before = await placeX();
    const target = before > 45 ? 20 : 70;
    // Der Testkanal ist für alle Tests derselbe, die Lage wird deshalb am Ende zurückgesetzt.
    const original = await page.evaluate(async () => {
      const response = await fetch("/api/c/4567/topfi");
      const { x, y, sw } = ((await response.json()) as { scene_place: { x: number; y: number; sw: number } }).scene_place;
      return { x, y, sw };
    });

    try {
      await page.locator("[data-panel=topfi] [data-topfi-place]").click();
      await expect(page.locator("[data-panel=scene]")).toBeVisible();
      const field = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
      await field.fill(String(target));
      await field.press("Tab");
      await saveScene(page);
      // Der Server speichert die Lage auf Pixel gerundet, daher nur ungefähr gleich.
      await expect.poll(() => page.evaluate(async (wanted) => {
        const response = await fetch("/api/c/4567/topfi");
        const saved = ((await response.json()) as { scene_place?: { x: number } }).scene_place?.x;
        return saved !== undefined && Math.abs(saved - wanted) < 0.1;
      }, target)).toBe(true);

      await openSection(page, "topfi");
      await expect(box).toBeVisible();
      await expect.poll(async () => Math.abs(await placeX() - target) < 0.1).toBe(true);
    } finally {
      await placeTopfi(page, "main", original);
    }
  });

  test("lists and counters use the full width", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const id of ["lists", "counters"]) {
      await openSection(page, id);
      const panel = await page.locator(`[data-panel=${id}]`).boundingBox();
      const main = await page.locator(".workspace-main").boundingBox();
      // Die Karten füllen die Breite, es bleibt keine leere Spalte rechts davon.
      const cardsRight = await page.locator(`[data-panel=${id}] .mt-page`).evaluateAll((cards) =>
        Math.max(...cards.map((card) => card.getBoundingClientRect().right)));
      expect(cardsRight).toBeGreaterThanOrEqual(panel!.x + panel!.width - 1);
      expect(panel!.x + panel!.width).toBeGreaterThan(main!.x + main!.width - 60);
      const wide = await page.locator(`[data-panel=${id}] input:visible`).evaluateAll((inputs) =>
        inputs.map((input) => ({ width: input.getBoundingClientRect().width, type: (input as HTMLInputElement).type })));
      for (const input of wide) expect(input.width, `${id} ${input.type}`).toBeLessThanOrEqual(520.5);
    }
  });
});

test("a medium without its file can get a new one", async ({ page }) => {
  // Nur in den Antworten: eine fehlende Datei lässt sich im Browser nicht herstellen, die Route prüft der Worker-Test.
  await page.route("**/api/c/4567/media", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const data = await response.json() as { media: unknown[] };
    await route.fulfill({ response, json: { ...data, media: [{ id: 90_001, kind: "image", mime: "image/png", bytes: 8,
      duration_ms: null, name: "Verlorenes Bild", created_at: Date.now(), trim_start_ms: null, trim_end_ms: null,
      url: "/media/verloren", used_by: [], file_missing: true }, ...data.media] } });
  });
  const uploads: string[] = [];
  await page.route("**/api/c/4567/media/90001/file", async (route) => {
    uploads.push(route.request().headers()["content-type"] ?? "");
    await route.fulfill({ json: {} });
  });
  await openSettings(page);
  await openView(page, "media");
  await page.locator(".mt-pick", { hasText: "Verlorenes Bild" }).click();
  const detail = page.getByRole("complementary", { name: "Ausgewählte Datei" });
  await expect(detail.locator("[data-media-nofile]")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await detail.getByRole("button", { name: "Datei von Verlorenes Bild ersetzen" }).click();
  await (await chooser).setFiles({ name: "neu.png", mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) });
  await expect(page.getByText("Datei von „Verlorenes Bild“ ersetzt.")).toBeVisible();
  expect(uploads).toEqual(["image/png"]);

  // Passt der Zuschnitt nicht, wird mit der Tastatur entschieden, ohne die Datei erneut zu wählen.
  await page.unroute("**/api/c/4567/media/90001/file");
  const headers: Array<string | undefined> = [];
  await page.route("**/api/c/4567/media/90001/file", async (route) => {
    headers.push(route.request().headers()["x-aw-drop-trim"]);
    await route.fulfill(headers.length === 1 ? { status: 409, json: { error: "trim_exceeds_file" } } : { json: {} });
  });
  const again = page.waitForEvent("filechooser");
  await detail.getByRole("button", { name: "Datei von Verlorenes Bild ersetzen" }).click();
  await (await again).setFiles({ name: "kurz.png", mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) });
  const dialog = page.getByRole("dialog", { name: "Der Zuschnitt passt nicht" });
  await expect(dialog.getByRole("button", { name: "Andere Datei wählen" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => headers).toEqual([undefined, "1"]);
});

/** Viele Einträge nur in den Antworten, damit im gemeinsamen Testkanal nichts zurückbleibt. */
async function mockManyEntries(page: Page, count: number): Promise<void> {
  const many = <Item,>(item: (index: number) => Item) => Array.from({ length: count }, (_, index) => item(index));
  const extend = (url: string | RegExp, change: (data: Record<string, unknown[]>) => Record<string, unknown>) =>
    page.route(url, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const data = await response.json() as Record<string, unknown[]>;
      await route.fulfill({ response, json: { ...data, ...change(data) } });
    });
  const copy = (index: number) => ({ id: 9001 + index, record_id: `copy-${String(index)}`, name: `Kopie ${String(index + 1)}` });
  await extend(/\/api\/c\/4567\/rules\?event_type=/, ({ rules }) => ({ rules: [...many((index) => ({
    ...rules!.at(-1) as object, ...copy(index), position: index, is_fallback: false, is_legacy_fallback: false })), ...rules!] }));
  await extend("**/api/c/4567/alerts", ({ alerts }) => ({ alerts: [...alerts!, ...many((index) => ({ ...alerts![0] as object, ...copy(index) }))] }));
  await extend("**/api/c/4567/lists", ({ lists }) => ({ lists: [...lists!, ...many((index) => ({ ...copy(index), system: false, revision: 1 }))] }));
  await page.route(/\/lists\/\d+\/members/, (route) => route.fulfill({ json: { next_cursor: null, total: count,
    members: many((index) => ({ user_id: String(index + 1), login: `mitglied_mit_langem_namen_${String(index)}`,
      display_name: `Mitglied_mit_langem_Namen_${String(index)}` })) } }));
  await extend("**/api/c/4567/members", () => ({ members: many((index) => ({ user_id: String(index + 1),
    login: `manager_${String(index)}`, role: "manager" })) }));
}

/** Der Bereich, den weder Kopf noch Speicherblock oder untere Leiste verdecken. */
const freeArea = (page: Page) => page.evaluate(() => {
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const rail = box(".rail");
  const savebar = box(".savebar");
  // Unten liegen auf dem Telefon die Leiste und, mit Entwurf, der schwebende Speicherblock darüber.
  const floating = savebar.height > 0 && savebar.top > innerHeight / 2 ? savebar.top : innerHeight;
  return { top: box(".global-header").bottom, bottom: Math.min(floating, rail.top > 0 ? rail.top : innerHeight) };
});

test.describe("long lists", () => {
  for (const { width, height } of [{ width: 1280, height: 800 }, { width: 1280, height: 560 }, { width: 1519, height: 739 },
    { width: 360, height: 740 }]) {
    test(`rules, lists, members and managers scroll with the page at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 30);
      await page.reload();
      await openLine(page);

      for (const { section, list, last } of [
        { section: "rules", list: "#rules", last: "[data-rule-id]" },
        { section: "lists", list: "[data-list-items]", last: "li" },
        { section: "lists", list: ".mt-member-list", last: ".member-row" },
        { section: "team", list: "[data-manager-list]", last: ".member-row" }
      ]) {
        await openView(page, section as ViewId);
        await expect.poll(() => page.locator(`${list} ${last}`).count(), list).toBeGreaterThanOrEqual(30);
        const layout = await page.locator(list).evaluate((element, rows) => ({
          inner: element.scrollHeight - element.clientHeight, sideways: element.scrollWidth - element.clientWidth,
          bottom: element.getBoundingClientRect().bottom, last: [...element.querySelectorAll(rows)].at(-1)!.getBoundingClientRect().bottom,
          page: ["html", ".workspace-main"].map((selector) => {
            const target = document.querySelector(selector)!;
            return target.scrollWidth - target.clientWidth;
          })
        }), last);
        expect.soft(layout.inner, `${list}: kein senkrechter innerer Scroll`).toBeLessThanOrEqual(1);
        expect.soft(layout.last, `${list}: letzter Eintrag sichtbar`).toBeLessThanOrEqual(layout.bottom + 1);
        expect.soft(layout.sideways, `${list}: nichts ragt heraus`).toBeLessThanOrEqual(0);
        expect.soft(layout.page, `${list}: Seite scrollt nicht seitwärts`).toEqual([0, 0]);
      }
    });
  }

  for (const { width, height } of [{ width: 1519, height: 739 }, { width: 1024, height: 768 }, { width: 360, height: 740 }]) {
    test(`tabbing never leaves a control behind the fixed bars at ${String(width)} x ${String(height)}`, async ({ page }) => {
      test.slow();
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 8);
      await page.reload();
      await openLine(page);
      for (const { section, root } of [{ section: "rules", root: "#rules" }, { section: "rules", root: "#rule-form" },
        { section: "scene", root: ".scene-list" }, { section: "lists", root: ".mt-member-list" },
        { section: "team", root: "[data-manager-list]" }]) {
        if (section === "scene") await openScene(page);
        else await openView(page, section as ViewId);
        // Schmal steht die Werkbank erst nach der Wahl einer Regel da.
        if (root === "#rule-form" && !await page.locator(root).isVisible()) await page.locator("#rules .rule-info").first().click();
        const controls = page.locator(root).locator(
          "button:visible:enabled, a[href]:visible, input:visible:enabled, select:visible:enabled, summary:visible");
        await expect.poll(() => controls.count(), root).toBeGreaterThan(7);
        await page.evaluate(() => { window.scrollTo(0, 0); });
        await controls.first().evaluate((element) => { (element as HTMLElement).focus(); });
        const area = await freeArea(page);
        const hidden: string[] = [];
        let steps = 0;
        for (const key of ["Tab", "Shift+Tab"]) {
          for (let inside = true; inside && steps < 400; steps += 1) {
            await page.keyboard.press(key);
            const focus = await page.evaluate((selector) => {
              const element = document.activeElement as HTMLElement;
              const { top, bottom } = element.getBoundingClientRect();
              return { inside: element.closest(selector) !== null, top, bottom, main: element.closest(".workspace-main") !== null,
                name: element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.tagName };
            }, root);
            // Innere Scrollbereiche landen auf Bruchteilen eines Pixels genau an der Kante.
            if (focus.main && (focus.top < area.top - 0.5 || focus.bottom > area.bottom + 0.5)) {
              hidden.push(`${key} ${focus.name}: ${String(Math.round(focus.top))} bis ${String(Math.round(focus.bottom))}`);
            }
            inside = focus.inside;
          }
        }
        // Die Liste der Szene ist für die Tabulatortaste ein Ziel, durch ihre Zeilen gehen die Pfeile.
        expect(steps, root).toBeGreaterThan(section === "scene" ? 6 : 16);
        expect(steps, root).toBeLessThan(400);
        if (section === "scene") {
          const rows = page.locator(`${root} .scene-list-row`);
          const count = await rows.count();
          expect(count, root).toBeGreaterThan(7);
          await rows.first().focus();
          for (const key of ["ArrowDown", "ArrowUp"]) {
            for (let step = 1; step < count; step += 1) {
              await page.keyboard.press(key);
              const row = rows.nth(key === "ArrowDown" ? step : count - 1 - step);
              await expect(row).toBeFocused();
              const { top, bottom } = await row.evaluate((element) => element.getBoundingClientRect());
              if (top < area.top - 0.5 || bottom > area.bottom + 0.5) {
                hidden.push(`${key} Zeile ${String(step)}: ${String(Math.round(top))} bis ${String(Math.round(bottom))}`);
              }
            }
          }
        }
        expect.soft(hidden, `${root}: frei sind ${String(area.top)} bis ${String(area.bottom)}`).toEqual([]);
      }
    });
  }

  for (const { width, height } of [{ width: 1519, height: 739 }, { width: 360, height: 740 }]) {
    test(`three rules load into their reserved space at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      await page.route(/\/api\/c\/4567\/rules\?event_type=/, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const response = await route.fetch();
        const { rules } = await response.json() as { rules: object[] };
        // With a condition each: rules without one would carry the taller "Wird nie erreicht" hint.
        await gate;
        await route.fulfill({ response, json: { rules: [0, 1, 2].map((index) => ({ ...rules.at(-1), id: 9001 + index,
          record_id: `copy-${String(index)}`, position: index, name: `Kopie ${String(index + 1)}`, is_fallback: false,
          is_legacy_fallback: false, conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 30 - index }] }, choices: [], cooldown_s: 0, priority: 0,
          always_actions: [{ type: "ignore", count_as: null }] })) } });
      });
      await page.reload();
      await openLine(page);
      await expect(page.locator(".rules-skeleton-row")).toHaveCount(3);
      const editorTop = () => page.locator(".rule-editor").evaluate((element) => element.getBoundingClientRect().top);
      const before = await editorTop();
      release();
      await expect(page.locator("#rules [data-rule-id]")).toHaveCount(3);
      expect(Math.abs(await editorTop() - before), "der Editor bleibt stehen").toBeLessThanOrEqual(2);
    });
  }

  for (const { width, height, padding } of [{ width: 1519, height: 739, padding: "84px" }, { width: 1024, height: 768, padding: "84px" }]) {
    test(`focusing the sticky header and navigation does not move the page at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 12);
      await page.reload();
      // Ohne Mausklick in die Linie: Nach einem Klick rollt Chromium beim Fokussieren im klebenden Kopf.
      await page.locator('[data-open-line="channel.raid"]').evaluate((element) => { (element as HTMLElement).click(); });
      await expect.poll(() => page.locator("#rules [data-rule-id]").count()).toBeGreaterThan(12);
      const scrollY = () => page.evaluate(() => window.scrollY);
      await page.evaluate(() => { window.scrollTo(0, 400); });
      for (const control of [".rail [aria-current=page]", "[data-channel-identity]", ".global-header button:visible"]) {
        await page.locator(control).first().evaluate((element) => { (element as HTMLElement).focus(); });
        expect(await scrollY(), control).toBe(400);
      }
      // Mit Maus und Tastatur ebenso. Danach gilt der Abstand für Sprünge im Inhalt weiter.
      await page.locator(".rail [aria-current=page]").click();
      expect(await scrollY(), "Klick auf den Reiter").toBe(400);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe(padding);
      // In der Reihenfolge kommt der Kopf direkt nach dem letzten Eintrag der Leiste.
      await page.locator(".rail-search").evaluate((element) => { (element as HTMLElement).focus({ preventScroll: true }); });
      await page.keyboard.press("Tab");
      await expect(page.locator(".global-header :focus")).toHaveCount(1);
      expect(await scrollY(), "Tab in den Kopf").toBe(400);

      // Weiter vom Kopf in den Inhalt: Das erste Bedienelement liegt oben und darf nicht hinter dem Kopf landen.
      await page.locator(".global-header button:visible").last().focus();
      await page.keyboard.press("Tab");
      const focused = page.locator(".workspace-main :focus");
      await expect(focused).toHaveCount(1);
      expect((await focused.boundingBox())!.y, "Tab aus dem Kopf in den Inhalt").toBeGreaterThanOrEqual((await freeArea(page)).top);
    });
  }

  for (const { width, height, foreign } of [{ width: 1519, height: 739, foreign: false }, { width: 360, height: 740, foreign: false },
    { width: 1024, height: 768, foreign: true }]) {
    test(`the rule editor comes into view below a long list at ${String(width)} x ${String(height)}${foreign ? " in a foreign channel" : ""}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 15);
      // Ein anderes Konto: Der Kopf eines fremden Kanals ist unter 1100 px höher.
      if (foreign) await page.route("**/api/channels", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json() as object, user_id: "42" } });
      });
      await page.reload();
      await openLine(page);
      const row = page.locator('#rules [data-rule-id="9002"]');
      await expect(row).toBeVisible();
      await expect(page.locator(".app-shell[data-foreign]")).toHaveCount(foreign ? 1 : 0);
      const scrollY = () => page.evaluate(() => window.scrollY);
      const toList = async () => {
        // Auf dem Handy steht eine Ebene zur Zeit: erst zurück zur Liste.
        const back = page.locator("[data-pane-back]");
        if (await back.isVisible()) await back.click();
        await page.evaluate(() => { window.scrollTo(0, 120); });
      };
      const editorInView = async (title: string) => {
        // Ohne Animation: gleich nach dem Klick an Ort und Stelle.
        const area = await freeArea(page);
        const editor = await page.evaluate(() => {
          const head = document.querySelector(".satz-head")!.getBoundingClientRect();
          return { top: head.top, bottom: head.bottom, when: document.querySelector("#wann-heading")!.getBoundingClientRect().bottom,
            title: document.querySelector("[data-rule-editor-title]")!.textContent,
            focus: document.activeElement?.getAttribute("aria-label") };
        });
        expect(editor.title).toBe(title);
        expect(editor.top, title).toBeGreaterThanOrEqual(area.top);
        expect(editor.when, title).toBeLessThanOrEqual(area.bottom);
        expect(editor.focus, "Fokus steht am Kopf des Editors").toBe(title);
      };

      await toList();
      await row.locator(".rule-info").click();
      await expect(page.locator("[data-rule-editor-title]")).toHaveText("Regel „Kopie 2“");
      expect(await scrollY(), "Auswählen einer Zeile scrollt nicht").toBe(120);

      await toList();
      await page.locator('#rules [data-rule-id="9003"] .rule-menu>summary').click();
      await page.locator('#rules [data-rule-id="9003"]').locator(".rule-menu button", { hasText: "Bearbeiten" }).click();
      await editorInView("Regel „Kopie 3“");
      await page.keyboard.press("Tab");
      await expect(page.locator("#name"), "weiter geht es beim Namen").toBeFocused();
      const shown = await scrollY();

      // Der Kopf ist schon sichtbar: kein Sprung.
      await page.locator("[data-new-rule]").evaluate((element) => { (element as HTMLElement).click(); });
      await expect(page.locator("[data-rule-editor-title]")).toHaveText("Neue Regel");
      expect(await scrollY(), "sichtbarer Editor springt nicht").toBe(shown);

      await toList();
      await page.locator("[data-new-rule]").click();
      await editorInView("Neue Regel");

      // Ungespeicherte Änderungen bleiben an ihrer Regel: Kein Wechsel fragt nach (#205).
      await toList();
      await row.locator(".rule-menu>summary").click();
      await row.locator(".rule-menu button", { hasText: "Bearbeiten" }).click();
      await page.locator("#name").fill("Entwurf");
      const dialogs: string[] = [];
      page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
      const other = page.locator('#rules [data-rule-id="9003"]');
      await toList();
      await other.locator(".rule-menu>summary").click();
      await other.locator(".rule-menu button", { hasText: "Bearbeiten" }).click();
      await expect(page.locator("#name")).toHaveValue("Kopie 3");
      await expect(row.locator(".draft-mark")).toHaveCount(1);
      await toList();
      await row.locator(".rule-info").click();
      await expect(page.locator("#name")).toHaveValue("Entwurf");

      await toList();
      await page.locator("[data-rule-template]").click();
      await page.locator("[data-template-kind='Bot-Schutz']").click();
      expect(dialogs).toEqual([]);
      await editorInView("Neue Regel");
      await expect(page.locator("#name")).toHaveValue("Bot-Schutz");
    });
  }

  for (const { width, height } of [{ width: 1519, height: 739 }, { width: 360, height: 740 }]) {
    test(`adding members and blocked terms stays above a long member list at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 30);
      await page.reload();
      await openView(page, "lists");
      // Sperrbegriffe gibt es nur bei der Sperrliste.
      await page.getByRole("button", { name: "Sperrliste" }).click();
      await expect(page.locator("[data-member-items] .member-row")).toHaveCount(30);
      // Bis die Konfiguration da ist, sind die Blockbegriffe gesperrt und fehlen in der Tab-Reihenfolge.
      await expect(page.locator("[data-block-term-input]")).toBeEnabled();
      const boxes = await page.evaluate(() => ["[data-member-logins]", "[data-member-add]", "[data-block-term-input]", "[data-block-term-add]",
        "[data-member-search]", "[data-member-next]", ".mt-member-list"].map((selector) => {
        const { top, bottom, left, right } = document.querySelector(selector)!.getBoundingClientRect();
        return { selector, top, bottom, left, right };
      }));
      const table = boxes.pop()!;
      const card = (await page.locator(".mt-pane").boundingBox())!;
      for (const control of boxes) {
        // Einspaltig stehen die Konten zuerst, die Sperrbegriffe folgen unter der höhenbegrenzten Mitgliederliste.
        if (width < 900 && control.selector.includes("block-term")) {
          expect(control.top, `${control.selector} unter der Tabelle`).toBeGreaterThanOrEqual(table.bottom);
          expect(table.bottom - table.top, "Mitgliederliste bleibt begrenzt").toBeLessThanOrEqual(height / 2);
        } else expect(control.bottom, `${control.selector} über der Tabelle`).toBeLessThanOrEqual(table.top);
        expect(control.left, control.selector).toBeGreaterThanOrEqual(card.x);
        expect(control.right, control.selector).toBeLessThanOrEqual(card.x + card.width + 0.5);
      }
      await page.locator("[data-member-logins]").focus();
      const order: string[] = [];
      for (let step = 0; step < 2; step += 1) {
        await page.keyboard.press("Tab");
        order.push(await page.evaluate(() => Object.keys((document.activeElement as HTMLElement).dataset)[0] ?? document.activeElement!.textContent!));
      }
      expect(order).toEqual(["memberAdd", "memberSearch"]);
    });
  }
});

test("quick search jumps to a setting by mouse and keyboard", async ({ page }) => {
  await page.getByRole("button", { name: "Schnellsuche öffnen" }).first().click();
  const input = page.getByRole("combobox", { name: /suchen/u });
  await input.fill("geschenk-filter");
  await input.press("Enter");
  await expect(page).toHaveURL(/#material\/listen$/u);
  await expect(page.locator("[data-gift-filters]")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await input.fill("warteschlange");
  await input.press("Enter");
  await expect(page.getByRole("heading", { name: "Grenzen" })).toBeFocused();
  await expect(page.getByRole("dialog", { name: "Schnellsuche" })).toHaveCount(0);
});

for (const [width, height, bars] of [[1519, 739, 48], [390, 844, 24]] as const) {
  test(`event timeline narrows the list without moving it at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/events/timeline?*", async (route) => { await held; await route.continue(); });
    await openView(page, "event-log");
    const list = page.locator("[data-event-log-list]");
    await expect(list.locator("button[data-event-seq]").first()).toBeVisible();
    const top = async () => (await list.boundingBox())!.y;
    const before = await top();
    release();
    const group = page.getByRole("group", { name: "Ereignisse je Zeitabschnitt" });
    await expect(group.getByRole("button")).toHaveCount(bars);
    const filled = group.getByRole("button", { name: /: [1-9][0-9]* Ereignis/u }).last();
    const count = Number(/: (\d+) Ereignis/u.exec((await filled.getAttribute("aria-label"))!)![1]);
    await filled.focus();
    await page.keyboard.press("Enter");
    await expect(filled).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-log-count]")).toContainText(String(count));
    expect(await top()).toBeCloseTo(before, 0);
    await page.getByRole("button", { name: "Ganzer Zeitraum" }).click();
    expect(await top()).toBeCloseTo(before, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
  });
}

test("event timeline and list show the same events of the server", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const send = () => page.evaluate(async () => {
    const response = await fetch("/api/c/4567/test", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.hype_train.progress" }) });
    if (!response.ok) throw new Error(`test event: ${String(response.status)}`);
  });
  const newest = () => page.evaluate(async () => (await (await fetch(
    "/api/c/4567/events?type=channel.hype_train.progress&limit=1")).json() as
    { events: Array<{ seq: number; received_at: number }> }).events[0]!);
  await send();
  const first = await newest();
  await send();
  // Der Abstand bringt das dritte Ereignis in einen anderen Abschnitt: Zwei Minuten ergeben 2,5 s je Abschnitt.
  await page.waitForTimeout(6_000);
  await send();

  await openView(page, "event-log");
  const [from, to] = await page.evaluate((at) => [at, at + 60_000].map((ms) =>
    new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)), first.received_at);
  await page.locator("[data-log-type]").selectOption("channel.hype_train.progress");
  await page.locator("[data-log-period]").selectOption("custom");
  await page.locator("[data-log-from]").fill(from!);
  await page.locator("[data-log-to]").fill(to!);
  // Sonst liegt das Fenster je nach Uhrzeit über dem Balken, der gleich angeklickt wird.
  await page.locator("[data-log-to]").press("Escape");
  await expect(page.locator("[data-log-custom-range]")).toBeHidden();

  const rows = page.locator("[data-event-log-list] button[data-event-seq]");
  const bars = page.getByRole("group", { name: "Ereignisse je Zeitabschnitt" }).getByRole("button");
  const barCounts = () => bars.evaluateAll((buttons) => buttons.map((button) =>
    Number(/: (\d+) Ereignis/u.exec(button.getAttribute("aria-label")!)?.[1] ?? 0)));
  const total = async () => (await barCounts()).reduce((sum, count) => sum + count, 0);
  const seqs = () => rows.evaluateAll((buttons) => buttons.map((button) => Number(button.getAttribute("data-event-seq"))));
  await expect(rows).toHaveCount(3);
  await expect.poll(total).toBe(3);
  const all = await seqs();

  const filled = (await barCounts()).flatMap((count, index) => count ? [{ count, index }] : []);
  expect(filled.length).toBeGreaterThan(1);
  const seen: number[] = [];
  for (const { count, index } of filled) {
    await bars.nth(index).click();
    await expect(bars.nth(index)).toHaveAttribute("aria-pressed", "true");
    await expect(rows).toHaveCount(count);
    await expect(page.locator("[data-log-count]")).toContainText(String(count));
    expect((await barCounts())[index]).toBe(count);
    await expect(page.locator("[data-toast]")).not.toContainText(/Ereignisse|Keine passenden/u);
    seen.push(...await seqs());
  }
  expect(seen.sort()).toEqual([...all].sort());

  await page.getByRole("button", { name: "Ganzer Zeitraum" }).click();
  await expect(rows).toHaveCount(3);

  await send();
  await openView(page, "desk");
  await openView(page, "event-log");
  await expect(rows).toHaveCount(4);
  await expect.poll(total).toBe(4);

  // Die Felder des eigenen Zeitraums bleiben am Handy im Bild und schließen mit dem Fokus.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("[data-log-period]").selectOption("custom");
  const range = page.locator("[data-log-custom-range]");
  await expect(range).toBeVisible();
  const box = (await range.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.locator("[data-log-from]").focus();
  await page.locator("[data-log-user]").click();
  await expect(range).toBeHidden();
});

test("event log keeps the older button above the phone navigation", async ({ page }) => {
  await openView(page, "event-log");
  await page.evaluate(async () => {
    for (let index = 0; index < 55; index += 1) {
      const response = await fetch("/api/c/4567/test", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ event_type: "channel.shoutout.create" }) });
      if (!response.ok) throw new Error(`test event: ${String(response.status)}`);
    }
  });
  // „Shoutout gestartet“ spielt ab Werk nichts: Stünden 55 Alerts an, spielten sie in die nächsten Tests hinein.
  expect(await page.evaluate(async () => (await (await fetch(
    "/api/c/4567/events?type=channel.shoutout.create&status=queued&limit=1")).json() as { events: unknown[] }).events.length)).toBe(0);
  const more = page.locator("[data-log-more]");
  const list = page.locator("[data-event-log-list]");
  for (const [width, height] of [[390, 844], [360, 640], [844, 390], [1519, 739]] as const) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await openView(page, "event-log");
    await expect(more).toBeVisible();
    await expect(page.locator("[data-log-count]")).toHaveText("50+ Ereignisse");
    // Am großen Handy und am Rechner passt alles ohne Scrollen, sonst reicht die Seite bis über die Leiste.
    if (height < 700) await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const floor = width < 900 ? (await page.locator(".rail").boundingBox())!.y : height;
    const box = (await more.boundingBox())!;
    expect(box.y, `${String(width)}x${String(height)}`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${String(width)}x${String(height)}`).toBeLessThanOrEqual(floor);
    await more.click({ trial: true });
    // Die Liste nutzt die Breite, auch quer.
    const view = (await page.locator(".event-log-panel").boundingBox())!;
    expect(view.width, `${String(width)}x${String(height)}`).toBeGreaterThan(width - 160);

    const last = list.locator("button[data-event-seq]").last();
    await last.scrollIntoViewIfNeeded();
    const row = (await last.boundingBox())!;
    expect(row.y + row.height, `${String(width)}x${String(height)}`).toBeLessThanOrEqual(floor);
  }
});

test("every floating window closes on a click beside it and nothing jumps", async ({ page }) => {

  // Eine freie Stelle: kein Bedienelement, kein Fenster und nichts, was zum offenen Fenster gehört.
  const beside = () => page.evaluate(() => {
    for (let y = innerHeight - 90; y > 70; y -= 23) {
      for (let x = 120; x < innerWidth - 10; x += 37) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !hit.closest("a,button,input,select,textarea,summary,label,dialog,.float,[data-window-scope]," +
          ".rule-template-control,.channel-switch,.channel-header,[data-scene-stage],.canvas-stage-area,.rule-row,.alert-tile,tr")) {
          return { x, y };
        }
      }
    }
    throw new Error("no free spot");
  });
  async function check(name: string, open: () => Promise<unknown>, floating: Locator): Promise<void> {
    await open();
    await expect(floating, name).toBeVisible();
    const trigger = page.locator("main:visible, body").first();
    const before = { box: await trigger.boundingBox(), scroll: await page.evaluate(() => scrollY) };
    const spot = await beside();
    await page.mouse.click(spot.x, spot.y);
    await expect(floating, name).toBeHidden();
    expect({ box: await trigger.boundingBox(), scroll: await page.evaluate(() => scrollY) }, name).toEqual(before);
  }

  // Das Zeilenmenü gibt es nur bei eigenen Regeln.
  await page.locator("[data-new-rule]").click();
  await page.locator("#name").fill("Fenster");
  // Einzelheiten gibt es nur bei einer Regel mit Bedingungen.
  await page.locator("#add-condition").click();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Regel gespeichert.");
  const result = page.locator(".test-pop");
  await expect(page.locator("[data-rule-answer]")).toHaveAttribute("aria-busy", "false");
  await check("test result", () => page.locator("[data-rule-check]").click(), result);
  // Das Fenster selbst lässt es offen, der Schließen-Knopf gibt den Fokus zurück.
  await page.locator("[data-rule-check]").click();
  await expect(page.locator("[data-rule-verdict]")).toBeFocused();
  await result.locator("[data-rule-results]").click();
  await expect(page.locator("[data-rule-verdict]")).toBeVisible();
  await result.getByRole("button", { name: "Schließen" }).click();
  await expect(result).toBeHidden();
  await expect(page.locator("[data-rule-check]")).toBeFocused();

  await check("rule menu", () => page.locator("#rules .rule-menu>summary").first().click(),
    page.locator("#rules .rule-menu .float").first());
  await check("templates", () => page.locator("[data-rule-template]").click(), page.locator("[data-rule-template-menu]"));
  await check("channel menu", () => page.locator("[data-channel-identity]").click(), page.locator(".channel-menu"));
  await check("overlay", () => page.locator("[data-overlay-warning]").click(), page.locator("[data-overlay-popover]"));
  await check("rail", () => page.locator('.rail [data-place="live"]').hover(), page.locator(".rail-menu"));

  await openScene(page);
  await check("scene help", () => page.locator("[data-scene-help]>summary").click(), page.locator(".scene-help-popover"));

  await openView(page, "event-log");
  await check("custom range", () => page.locator("[data-log-period]").selectOption("custom"),
    page.locator(".event-log-custom-fields"));

  await openView(page, "alerts");
  await page.locator("[data-alert-list] .alert-tile [data-alert-open]").first().click();
  await check("frame", () => page.locator("[data-frame-settings]>summary").click(), page.locator(".frame-settings-popover"));
  await check("alert box", () => page.locator(".box-settings-editor>summary").click(), page.locator(".editor-box-summary"));
  await check("blocks", () => page.locator(".layer-add-menu summary").click(), page.locator(".layer-menu-popover"));
  await page.locator("[data-layer-list] [data-layer-id]").first().click();
  await check("align", () => page.locator(".toolbar-align>summary").click(), page.locator(".toolbar-align .float"));

  await page.evaluate(async () => {
    const { rules } = await (await fetch("/api/c/4567/rules?event_type=channel.raid")).json() as
      { rules: Array<{ id: number; name: string; record_id: string; revision: number }> };
    for (const rule of rules.filter((item) => item.name === "Fenster")) {
      await fetch(`/api/c/4567/rules/${String(rule.id)}`, { method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id }) });
    }
  });});

for (const [width, height] of [[1519, 739], [1519, 860], [1100, 739], [1100, 860], [1280, 900], [1920, 1080], [390, 844], [360, 740]] as const) {
  test(`the test pads break no word at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openView(page, "desk");
    await expect(page.locator("[data-test-pad]").first()).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    const broken = await page.locator("[data-test-pad] span").evaluateAll((labels) => labels.flatMap((label) => {
      const node = label.firstChild!;
      return [...node.textContent!.matchAll(/[^ -]+/gu)].filter(({ 0: word, index }) => {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + word.length);
        return range.getClientRects().length > 1;
      }).map(({ 0: word }) => word);
    }));
    expect(broken).toEqual([]);
    expect((await layoutOf(page)).sideways).toEqual([]);
  });
}
