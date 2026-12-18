import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2ESession } from "./session";

test.beforeEach(async ({ page }) => {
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
  await page.goto(session.settings);
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
});

test("SPA shell keeps its frame and fixed save bar in place while tabs change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const channelLink = page.getByRole("link", { name: "Kanäle" });
  await expect(channelLink).toHaveAttribute("href", "/channels");
  const sections = [
    { id: "rules", name: "Regeln" },
    { id: "alerts", name: "Alerts" },
    { id: "scene", name: "Szene" },
    { id: "lists", name: "Listen" },
    { id: "counters", name: "Zähler" },
    { id: "media", name: "Medien" },
    { id: "voice", name: "Stimme" },
    { id: "topfi", name: "Topfi" },
    { id: "connection", name: "Verbindung und Status" },
    { id: "event-log", name: "Event-Log" }
  ];
  const tabs = page.getByRole("tablist", { name: "Einstellungsbereiche" }).getByRole("tab");
  await expect(tabs).toHaveCount(sections.length);
  await expect(tabs).toHaveText(sections.map(({ name }) => name));
  await expect(page.locator("[data-panel]")).toHaveCount(sections.length);
  const sideNav = page.locator(".side-nav");
  const sideNavBefore = await sideNav.boundingBox();
  const savebar = page.locator(".savebar");
  const before = await savebar.boundingBox();
  expect(await savebar.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");

  for (const { id, name } of sections) {
    const tab = page.getByRole("tab", { name });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`[data-panel="${id}"]`)).toBeVisible();
    await expect(page.locator("[data-current-section]")).toHaveText(name);
    await expect(channelLink).toHaveAttribute("href", "/channels");

    const sideNavAfter = await sideNav.boundingBox();
    expect(sideNavAfter?.x).toBe(sideNavBefore?.x);
    expect(sideNavAfter?.y).toBe(sideNavBefore?.y);
    expect(sideNavAfter?.width).toBe(sideNavBefore?.width);
    expect(sideNavAfter?.height).toBe(sideNavBefore?.height);
    const after = await savebar.boundingBox();
    expect(after?.x).toBe(before?.x);
    expect(after?.y).toBe(before?.y);
    expect(after?.width).toBe(before?.width);
    expect(after?.height).toBe(before?.height);
  }

  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByRole("link", { name: "Kanäle" })).toBeVisible();
  const mobile = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    savebarY: document.querySelector(".savebar")!.getBoundingClientRect().y,
    savebarHeight: document.querySelector(".savebar")!.getBoundingClientRect().height
  }));
  expect(mobile.width).toBeLessThanOrEqual(mobile.viewport);
  expect(mobile.savebarY + mobile.savebarHeight).toBe(800);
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
        const links = [...document.querySelectorAll(".global-status a, .global-status button")];
        return {
          popover: rect(document.querySelector("[data-overlay-popover]")),
          chip: rect(document.querySelector("[data-overlay-warning]")),
          channels: rect(links.find((element) => element.textContent === "Kanäle") ?? null),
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
      // Keine Überlappung im Kopf: Chip und "Kanäle" nebeneinander. "Abmelden" steht am Handy nur in der Kanalliste.
      expect(boxes.chip!.right).toBeLessThanOrEqual(boxes.channels!.left);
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

  test("shrinking the window below 1280 px with an open editor closes the popover", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("tab", { name: "Alerts" }).click();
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
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(popover(page)).toHaveCount(0);
    await expect(page.locator("[data-alert-back]")).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(popover(page)).toHaveCount(0);
  });

  test("connected chip stays hidden on a phone", async ({ page, context }) => {
    const url = await overlayUrl(page);
    expect(url).toBeTruthy();
    await page.setViewportSize({ width: 360, height: 740 });
    const overlay = await context.newPage();
    try {
      await overlay.goto(url!);
      await expect(page.locator("[data-shell-status]")).toContainText("Overlay verbunden", { timeout: 20_000 });
      await expect(page.locator("[data-shell-status]")).toBeHidden();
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
        const card = await box(page.locator(".rules-list"));
        const title = await box(page.locator("[data-rule-event-label]"));
        const template = await box(page.locator("[data-rule-template]"));
        const add = await box(page.locator("[data-new-rule]"));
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
      const savebar = await box(page.locator(".savebar"));
      const nav = await box(page.locator(".side-nav"));
      return item.y >= Math.max(menuNow.y, nav.y + nav.height) && item.y + item.height <= menuNow.y + menuNow.height &&
        item.y + item.height <= savebar.y;
    };
    // Wheel over the part of the menu that is visible between navigation and save bar: first the menu scrolls, then the page.
    const visibleBand = async () => page.evaluate(() => {
      const nav = document.querySelector(".side-nav")!.getBoundingClientRect();
      const bar = document.querySelector(".savebar")!.getBoundingClientRect();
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

  test("open template menu stays below the sticky navigation", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator("[data-rule-template]").click();
    const menu = page.locator("[data-rule-template-menu]");
    await expect(menu).toBeVisible();
    const menuTop = await menu.evaluate((element) => element.getBoundingClientRect().top + scrollY);
    await page.evaluate((top) => scrollTo(0, top - 10), menuTop);
    const result = await page.evaluate(() => {
      const header = document.querySelector(".global-header")!.getBoundingClientRect();
      const nav = document.querySelector(".side-nav")!.getBoundingClientRect();
      const menu = document.querySelector("[data-rule-template-menu]")!.getBoundingClientRect();
      const x = menu.left + 20;
      const hit = (y: number, selector: string) => !!document.elementFromPoint(x, y)?.closest(selector);
      return {
        menuTop: menu.top, menuBottom: menu.bottom, navBottom: nav.bottom,
        headerHit: hit(header.top + header.height / 2, ".global-header"),
        navHit: hit(nav.top + nav.height / 2, ".side-nav"),
        menuHit: hit(nav.bottom + 8, "[data-rule-template-menu]")
      };
    });
    expect(result.menuTop).toBeLessThan(result.navBottom);
    expect(result.menuBottom).toBeGreaterThan(result.navBottom + 8);
    expect(result.headerHit).toBe(true);
    expect(result.navHit).toBe(true);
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
    await page.locator(`[role="tab"][data-section="${section}"]`).click();
    await expect(page.locator(`[role="tab"][data-section="${section}"]`)).toHaveAttribute("aria-selected", "true");
  };
  // A changed scene format makes a draft that is unsaved, but belongs to another section once Listen is open.
  const sceneDraft = async (page: PageT) => {
    await openSection(page, "scene");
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
      await sceneDraft(page);
      await openSection(page, "lists");
      const bar = await box(page.locator(".savebar"));
      expect(bar.height).toBe(56);
      expect(bar.y + bar.height).toBe(740);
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
    await sceneDraft(page);
    await openSection(page, "lists");
    const bar = await box(page.locator(".savebar"));
    expect(bar.height).toBe(69);
    const state = page.locator("[data-page-save-state]");
    await expect(state).toHaveText(longText);
    const rect = await box(state);
    const discard = await box(page.locator("[data-page-discard]"));
    // At 601 px the sentence may need a second line; it must stay whole and inside the 69 px bar.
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
    await page.route("**/api/c/4567/config", async (route) => {
      if (route.request().method() !== "PUT") { await route.continue(); return; }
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
      await page.unroute("**/api/c/4567/config");
      await restoreConfig(page, baseline);
    }
  });

  test("save bar grows with larger text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await sceneDraft(page);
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
      const top = document.querySelector(".savebar")!.getBoundingClientRect().top;
      const last = [...document.querySelectorAll(".workspace-main *")].filter((element) => element.checkVisibility() &&
        getComputedStyle(element).position !== "fixed").reduce((max, element) => Math.max(max, element.getBoundingClientRect().bottom), 0);
      return top - last;
    });
    // Gemessen wird erst der fertig geladene Bereich. Kommen Regeln oder Alerts erst nach dem Scrollen an, wächst die Seite
    // unter die Leiste weiter, und gemessen würde eine veraltete Scrollstellung statt des Seitenendes.
    const loaded = {
      rules: async () => {
        await expect(page.locator("[data-rule-revision]")).toHaveText(/Revision/);
        // Die Vorschau steckt bei 360 px im zugeklappten Bereich und ändert die Seitenhöhe nicht. Gewartet wird auf den
        // Regel-Editor mit geladener Alert-Auswahl, nicht auf die Szenenkonfiguration.
        const alert = page.locator("[data-action-alert]").first();
        await expect(alert).toBeVisible();
        await expect(alert).not.toContainText(/Unbekannter Alert|Alert wählen/);
      },
      media: async () => {
        // Der Fehlerzustand rendert ebenfalls .media-empty, hat aber den Knopf „Erneut laden“.
        await expect(page.locator("[data-media-list] :is(.media-card, .media-empty:not(:has(button)))").first()).toBeVisible();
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
      bar: document.querySelector(".savebar")!.getBoundingClientRect().top,
      shell: document.querySelector(".app-shell")!.getBoundingClientRect().bottom,
      layout: document.querySelector(".editor-layout")!.getBoundingClientRect().bottom
    }));
    expect(Math.abs(edges.shell - edges.bar)).toBeLessThanOrEqual(1);
    expect(edges.layout).toBeLessThanOrEqual(edges.bar + 1);
  });
});

test.describe("tab strips on narrow windows", () => {
  type PageT = import("@playwright/test").Page;
  const strips = { nav: ".side-nav-scroll", events: ".event-tabs" } as const;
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
      for (const strip of ["nav", "events"] as const) {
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
    await expect.poll(() => state(page, "nav").then((s) => s.fade)).toBeNull();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => state(page, "nav").then((s) => s.fade)).toBeNull();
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

  test("keyboard focus moving to another tab row is not hidden behind the navigation", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 740 });
    await settled(page);
    const events = tabsOf(page, "events");
    expect((await rows(page)).rows).toBeGreaterThan(1);
    await focusTab(page, "events", await events.count() - 1);
    // Nur die zweite Reiterzeile liegt noch unter der klebenden Navigation im Bild.
    await page.evaluate(() => {
      const tabs = [...document.querySelectorAll<HTMLElement>(".event-tabs [role=tab]")];
      const last = tabs.at(-1)!.getBoundingClientRect();
      const edge = document.querySelector(".side-nav")!.getBoundingClientRect().bottom;
      scrollTo({ top: scrollY + last.top - edge - 4, behavior: "instant" });
    });
    await page.keyboard.press("ArrowRight");
    await expect(events.first()).toBeFocused();
    await expect(events.first()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => page.evaluate(() => {
      const nav = document.querySelector(".side-nav")!.getBoundingClientRect().bottom;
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
      await page.setViewportSize({ width, height: 740 });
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

      await page.evaluate(() => window.scrollTo(0, 0));
      const nav = tabsOf(page, "nav");
      const sections = await nav.count();
      await focusTab(page, "nav", 0);
      await page.keyboard.press("ArrowLeft");
      await expect(nav.nth(sections - 1)).toHaveAttribute("aria-selected", "true");
      await expect(nav.nth(sections - 1)).toBeFocused();
      await expect.poll(() => visibleActive(page, "nav")).toBe(true);
      await page.keyboard.press("ArrowRight");
      await expect(nav.nth(0)).toHaveAttribute("aria-selected", "true");
      await expect(nav.nth(0)).toBeFocused();
      await expect.poll(() => visibleActive(page, "nav")).toBe(true);
    });
  }

  test("the last section tab stays visible when the fonts arrive late", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 740 });
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/fonts/**", async (route) => { await held; await route.continue(); });
    await page.reload({ waitUntil: "domcontentloaded" });
    await focusTab(page, "nav", 0);
    await page.keyboard.press("ArrowLeft");
    await expect(tabsOf(page, "nav").last()).toBeFocused();
    await expect.poll(() => visibleActive(page, "nav")).toBe(true);
    const before = await state(page, "nav");
    release();
    // Mit der richtigen Schrift werden die Reiter breiter, die Leiste muss nachziehen.
    await expect.poll(() => state(page, "nav").then((s) => s.max)).not.toBe(before.max);
    await expect.poll(() => visibleActive(page, "nav")).toBe(true);
  });

  for (const strip of ["nav", "events"] as const) {
    test(`the ${strip === "nav" ? "section" : "event"} tab stays visible while the window shrinks step by step`, async ({ page }) => {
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
    await focusTab(page, "nav", 0);
    await page.keyboard.press("ArrowLeft");
    const last = tabsOf(page, "nav").last();
    await expect(last).toHaveAttribute("aria-selected", "true");
    const after = await page.evaluate(() => ({ y: window.scrollY, max: document.documentElement.scrollHeight - innerHeight }));
    expect(after.y).toBe(Math.min(before, Math.max(0, after.max)));
    await expect(last).toBeFocused();
    await expect.poll(() => visibleActive(page, "nav")).toBe(true);
  });

  for (const strip of ["nav", "events"] as const) {
    test(`tapping a partly visible ${strip === "nav" ? "section" : "event"} tab selects and reveals it`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await scrollStrip(page, strip, "start");
      const cut = await page.locator(strips[strip]).evaluate((element) => {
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
    await page.locator('[role=tab][data-section="lists"]').click();
    await expect(page.locator('[role=tab][data-section="lists"]')).toHaveAttribute("aria-selected", "true");
    await page.locator('[role=tab][data-section="rules"]').click();
    await expect(page.locator('[role=tab][data-section="rules"]')).toHaveAttribute("aria-selected", "true");
    await expect(events.last()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => visibleActive(page, "events")).toBe(true);
  });

  test("section tabs stay opaque above scrolled content", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.evaluate(() => window.scrollTo(0, 300));
    const look = await page.locator(".side-nav").evaluate((element) => {
      const style = getComputedStyle(element);
      return { mask: style.maskImage, background: style.backgroundColor };
    });
    expect(look.mask).toBe("none");
    expect(look.background).not.toMatch(/rgba\(.*, ?0\)$|transparent/);
  });

  for (const strip of ["nav", "events"] as const) {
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

  test("the connection link of the overlay warning reveals its tab", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator("[data-overlay-warning]").click();
    await page.locator("[data-overlay-popover]").getByRole("link", { name: "Verbindung und Status" }).click();
    const tab = page.locator('[role=tab][data-section="connection"]');
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(tab).toBeFocused();
    await expect.poll(() => visibleActive(page, "nav")).toBe(true);
  });
});

test("Topfi hint under the switch reserves room only where its text wraps", async ({ page }) => {
  await page.locator('[role=tab][data-section="topfi"]').click();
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
    await page.locator('[role=tab][data-section="topfi"]').click();
    const panel = page.locator("[data-panel=topfi]");
    await expect(panel).toBeVisible();
    // .workspace-main can scroll on its own, so the document alone would not show the overflow.
    const overflow = () => page.evaluate(() => ["html", ".workspace-main"].map((selector) => {
      const element = document.querySelector(selector)!;
      return element.scrollWidth - element.clientWidth;
    }));
    const secrets = panel.getByRole("heading", { name: "Zugangsdaten" });
    const summary = page.locator("[data-settings-aside] summary");

    expect(await overflow(), "top").toEqual([0, 0]);
    await secrets.scrollIntoViewIfNeeded();
    expect(await overflow(), "secrets").toEqual([0, 0]);

    await summary.click();
    await expect(page.locator("[data-topfi-scene-box]")).toBeVisible();
    expect(await overflow(), "open column").toEqual([0, 0]);
    const cards = await page.locator("[data-aside-slot=topfi] .aside-card").evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect()).map(({ left, right, top }) => ({ left, right, top })));
    expect(cards).toHaveLength(3);
    for (const [index, card] of cards.entries()) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(width);
      if (index) expect(card.top).toBeGreaterThan(cards[index - 1]!.top);
    }
  });
}

for (const width of [900, 1024, 1280, 1440]) {
  test(`list names stay inside their buttons at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("tab", { name: "Listen" }).click();
    const row = page.locator("[data-list-items] .list-row", { hasText: "Sperrliste" });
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

test.describe("side column and full-width sections", () => {
  const overflow = (page: Page) => page.evaluate(() => ["html", ".workspace-main"].map((selector) => {
    const element = document.querySelector(selector)!;
    return element.scrollWidth - element.clientWidth;
  }));

  async function openSection(page: Page, id: string): Promise<void> {
    await page.locator(`[role=tab][data-section="${id}"]`).click();
    await expect(page.locator(`[data-panel=${id}]`)).toBeVisible();
  }

  for (const [id, hasColumn] of [
    ["topfi", true], ["voice", true], ["connection", true], ["lists", false], ["counters", false], ["media", false]
  ] as const) {
    test(`changed sections fit a 360 px wide window: ${id}`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await openSection(page, id);
      const aside = page.locator("[data-settings-aside]");
      if (!hasColumn) {
        await expect(aside).toBeHidden();
        expect(await overflow(page), "closed").toEqual([0, 0]);
        return;
      }
      await expect(aside).toBeVisible();
      const details = aside.locator("details");
      if (await details.getAttribute("open") === null) await aside.locator("summary").click();
      await expect(details).toHaveAttribute("open", "");
      // Layout und Bilder brauchen einen Moment, vor allem die Vorschau der Szene.
      await expect.poll(() => overflow(page), { message: "open column" }).toEqual([0, 0]);
      const cards = await aside.locator(".aside-card:visible").evaluateAll((elements) => elements.map((element) => {
        const { left, right, top } = element.getBoundingClientRect();
        return { left, right, top };
      }));
      expect(cards.length).toBeGreaterThan(0);
      for (const [index, card] of cards.entries()) {
        expect(card.left).toBeGreaterThanOrEqual(0);
        expect(card.right).toBeLessThanOrEqual(360);
        if (index) expect(card.top, "Karten stehen untereinander").toBeGreaterThan(cards[index - 1]!.top);
      }
    });
  }

  test("typing the test sentence keeps the column open on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    // Topfi startet zugeklappt. Der Nutzer klappt auf, dann ändert sich die Höhe wie bei einer Bildschirmtastatur.
    await openSection(page, "topfi");
    const topfiDetails = page.locator("[data-settings-aside] details");
    await expect(topfiDetails).not.toHaveAttribute("open", "");
    await page.locator("[data-settings-aside] summary").click();
    await expect(topfiDetails).toHaveAttribute("open", "");
    await page.setViewportSize({ width: 360, height: 360 });
    await page.setViewportSize({ width: 360, height: 740 });
    await expect(topfiDetails).toHaveAttribute("open", "");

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
    await expect(page.locator("[data-settings-aside] details")).toHaveAttribute("open", "");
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
      await page.locator("[data-settings-aside] [data-topfi-place]").click();
      await expect(page.locator("[data-panel=scene]")).toBeVisible();
      const field = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
      await field.fill(String(target));
      await field.press("Tab");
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
      const restored = await page.evaluate(async (place) => {
        const response = await fetch("/api/c/4567/topfi", { method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ scene_place: place }) });
        return response.status;
      }, original);
      expect(restored).toBe(200);
    }
  });

  test("lists and counters use the full width", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const id of ["lists", "counters"]) {
      await openSection(page, id);
      await expect(page.locator("[data-settings-aside]")).toBeHidden();
      const panel = await page.locator(`[data-panel=${id}]`).boundingBox();
      const main = await page.locator(".workspace-main").boundingBox();
      // Die Karten füllen die Breite, es bleibt keine leere Spalte rechts davon.
      const cardsRight = await page.locator(`[data-panel=${id}] .card`).evaluateAll((cards) =>
        Math.max(...cards.map((card) => card.getBoundingClientRect().right)));
      expect(cardsRight).toBeGreaterThanOrEqual(panel!.x + panel!.width - 1);
      expect(panel!.x + panel!.width).toBeGreaterThan(main!.x + main!.width - 60);
      const wide = await page.locator(`[data-panel=${id}] input:visible`).evaluateAll((inputs) =>
        inputs.map((input) => ({ width: input.getBoundingClientRect().width, type: (input as HTMLInputElement).type })));
      for (const input of wide) expect(input.width, `${id} ${input.type}`).toBeLessThanOrEqual(520.5);
    }
  });

  const columnSections = ["rules", "topfi", "voice", "connection"];

  /** Lage der ersten Karten in Inhalt und Spalte, des letzten Bedienelements der Spalte und der Speichern-Leiste. */
  const columnLayout = (page: Page) => page.evaluate(() => {
    const visible = (root: Element, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)]
      .filter((element) => element.getClientRects().length > 0);
    const aside = document.querySelector<HTMLElement>("[data-settings-aside]")!;
    return {
      content: visible(document.querySelector("[data-panel]:not([hidden])")!, ".card")[0]?.getBoundingClientRect().top ?? null,
      column: visible(aside, ".aside-card")[0]!.getBoundingClientRect().top,
      lastBottom: visible(aside, "button,a[href]").at(-1)!.getBoundingClientRect().bottom,
      savebar: document.querySelector(".savebar")!.getBoundingClientRect().top,
      overflowY: getComputedStyle(aside).overflowY, inner: aside.scrollHeight - aside.clientHeight
    };
  });
  const scrollPage = (page: Page, to: number) => page.evaluate((top) => { window.scrollTo(0, top); }, to);
  const pageEnd = 100_000;
  const setStyle = (page: Page, selector: string, property: string, value: string) => page.locator(selector)
    .evaluate((element, [name, next]) => { (element as HTMLElement).style.setProperty(name!, next!); }, [property, value]);

  for (const { width, height } of [{ width: 1280, height: 800 }, { width: 1280, height: 560 }, { width: 1519, height: 739 }]) {
    for (const id of columnSections) test(`content and column scroll together: ${id} at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openSection(page, id);
      await expect(page.locator("[data-settings-aside] .aside-card").locator("visible=true").first()).toBeVisible();
      const start = await columnLayout(page);
      expect(start.overflowY).toBe("visible");
      expect(start.inner, "kein eigener Scrollbereich").toBe(0);
      expect(Math.abs(start.column - start.content!), "Oberkanten bündig").toBeLessThanOrEqual(1);

      const card = `:nth-match([data-panel=${id}] .card, 1)`;
      // Genug Höhe zum Scrollen, unabhängig vom Inhalt des gemeinsamen Testkanals.
      await setStyle(page, card, "min-height", "3000px");
      const before = await columnLayout(page);
      await scrollPage(page, 200);
      const after = await columnLayout(page);
      expect(before.content! - after.content!).toBeCloseTo(200, 0);
      expect(before.column - after.column, "die Spalte klebt nicht").toBeCloseTo(200, 0);

      await setStyle(page, card, "min-height", "0");
      await scrollPage(page, pageEnd);
      const end = await columnLayout(page);
      expect(end.lastBottom, "letzter Knopf über der Leiste").toBeLessThan(end.savebar);
    });
  }

  test("first cards stay level when the page header wraps or grows", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const id of columnSections) {
      await openSection(page, id);
      const before = await columnLayout(page);
      const intro = page.locator(`[data-panel=${id}] .panel-intro`);
      const text = await intro.textContent();
      await intro.evaluate((element) => { element.textContent = `${element.textContent ?? ""} `.repeat(8); });
      await setStyle(page, `[data-panel=${id}] .panel-title`, "font-size", "48px");
      const after = await columnLayout(page);
      expect(after.content! - before.content!, `${id}: Kopf ist gewachsen`).toBeGreaterThan(20);
      expect(Math.abs(after.column - after.content!), id).toBeLessThanOrEqual(1);
      await intro.evaluate((element, original) => { element.textContent = original; }, text);
    }
  });

  test("the column layout stays clickable after visiting alerts", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Nach dem Besuch bleibt die leere Hülle des Alert-Editors neben den Bereichen stehen.
    await openSection(page, "alerts");
    await expect(page.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
    for (const [id, control] of [["rules", "[data-new-rule]"], ["topfi", "[data-topfi-preview-image]"],
      ["voice", "[data-default-voice]"], ["connection", "[data-refresh-connection]"]] as const) {
      await openSection(page, id);
      await page.locator(control).click({ trial: true, timeout: 5_000 });
      const { content, column } = await columnLayout(page);
      expect(Math.abs(column - content!), id).toBeLessThanOrEqual(1);
    }
  });

  test("the page reaches the end of a column taller than the content", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await openSection(page, "rules");
    await expect(page.locator("[data-rule-test-send]")).toBeVisible();
    await setStyle(page, "[data-panel=rules] .rule-layout", "display", "none");
    expect((await columnLayout(page)).lastBottom, "ohne Scrollen verdeckt").toBeGreaterThan((await columnLayout(page)).savebar);
    await scrollPage(page, pageEnd);
    const end = await columnLayout(page);
    expect(end.lastBottom).toBeLessThan(end.savebar);
  });

  test("keyboard focus shows the controls of a tall column in full", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await openSection(page, "rules");
    await expect(page.locator("[data-rule-test-send]")).toBeEnabled();
    // So niedrig, dass der letzte Knopf ohne Scrollen noch im Fenster, aber hinter der Leiste liegt.
    await page.setViewportSize({ width: 1280, height: Math.ceil((await columnLayout(page)).lastBottom) + 10 });
    expect((await columnLayout(page)).lastBottom).toBeGreaterThan((await columnLayout(page)).savebar);
    const controls = page.locator("[data-settings-aside]").locator("button:visible:enabled, a:visible, select:visible:enabled, input:visible:enabled");
    const count = await controls.count();
    expect(count).toBeGreaterThan(1);
    await controls.first().evaluate((element) => { (element as HTMLElement).focus({ preventScroll: true }); });
    for (const key of ["Tab", "Shift+Tab"]) for (let step = 1; step < count; step += 1) {
      await page.keyboard.press(key);
      await expect.poll(() => page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        const { top, bottom } = element.getBoundingClientRect();
        return element.closest("[data-settings-aside]") !== null && top >= document.querySelector(".global-header")!.getBoundingClientRect().bottom &&
          bottom <= document.querySelector(".savebar")!.getBoundingClientRect().top;
      }), `${key} ${String(step)}`).toBe(true);
    }
  });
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

/** Der Bereich, den weder Kopf und Reiterleiste noch die Speichern-Leiste verdecken. */
const freeArea = (page: Page) => page.evaluate(() => {
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const nav = box(".side-nav");
  return { top: nav.right > box(".workspace-main").left ? nav.bottom : box(".global-header").bottom, bottom: document.querySelector(".savebar")!.getBoundingClientRect().top };
});

test.describe("long lists", () => {
  for (const { width, height } of [{ width: 1280, height: 800 }, { width: 1280, height: 560 }, { width: 1519, height: 739 },
    { width: 360, height: 740 }]) {
    test(`rules, lists, members and managers scroll with the page at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 30);
      await page.reload();

      for (const { section, list, last } of [
        { section: "rules", list: "#rules", last: "[data-rule-id]" },
        { section: "lists", list: "[data-list-items]", last: ".list-row" },
        { section: "lists", list: ".member-table-scroll", last: ".member-row" },
        { section: "connection", list: "[data-manager-list]", last: ".member-row" }
      ]) {
        await page.locator(`[role=tab][data-section="${section}"]`).click();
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
        if (list !== ".member-table-scroll") expect.soft(layout.sideways, `${list}: nichts ragt heraus`).toBeLessThanOrEqual(0);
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
      for (const { section, root } of [{ section: "rules", root: "#rules" }, { section: "rules", root: "#rule-form" },
        { section: "scene", root: ".scene-list" }, { section: "lists", root: ".member-table-scroll" },
        { section: "connection", root: "[data-manager-list]" }]) {
        await page.locator(`[role=tab][data-section="${section}"]`).click();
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
            if (focus.main && (focus.top < area.top || focus.bottom > area.bottom)) {
              hidden.push(`${key} ${focus.name}: ${String(Math.round(focus.top))} bis ${String(Math.round(focus.bottom))}`);
            }
            inside = focus.inside;
          }
        }
        expect(steps, root).toBeGreaterThan(16);
        expect(steps, root).toBeLessThan(400);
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
      await expect(page.locator(".rules-skeleton-row")).toHaveCount(3);
      const editorTop = () => page.locator(".rule-editor").evaluate((element) => element.getBoundingClientRect().top);
      const before = await editorTop();
      release();
      await expect(page.locator("#rules [data-rule-id]")).toHaveCount(3);
      expect(Math.abs(await editorTop() - before), "der Editor bleibt stehen").toBeLessThanOrEqual(2);
    });
  }

  for (const { width, height, padding } of [{ width: 1519, height: 739, padding: "92px" }, { width: 1024, height: 768, padding: "144px" }]) {
    test(`focusing the sticky header and navigation does not move the page at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 12);
      await page.reload();
      await expect.poll(() => page.locator("#rules [data-rule-id]").count()).toBeGreaterThan(12);
      const scrollY = () => page.evaluate(() => window.scrollY);
      await page.evaluate(() => { window.scrollTo(0, 400); });
      for (const control of [".side-nav [aria-selected=true]", ".global-header a:visible", "[data-page-discard]"]) {
        await page.locator(control).first().evaluate((element) => { (element as HTMLElement).focus(); });
        expect(await scrollY(), control).toBe(400);
      }
      // Mit Maus und Tastatur ebenso. Danach gilt der Abstand für Sprünge im Inhalt weiter.
      await page.locator(".side-nav [aria-selected=true]").click();
      expect(await scrollY(), "Klick auf den Reiter").toBe(400);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe(padding);
      await page.keyboard.press("Tab");
      await expect(page.locator(".global-header :focus")).toHaveCount(1);
      expect(await scrollY(), "Tab in den Kopf").toBe(400);

      // Weiter vom Kopf in den Inhalt: Das erste Bedienelement liegt oben und darf nicht hinter dem Kopf landen.
      await page.locator("[data-logout]").focus();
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
      const row = page.locator('#rules [data-rule-id="9002"]');
      await expect(row).toBeVisible();
      await expect(page.locator(".app-shell[data-foreign]")).toHaveCount(foreign ? 1 : 0);
      const scrollY = () => page.evaluate(() => window.scrollY);
      const toList = () => page.evaluate(() => { window.scrollTo(0, 120); });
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

      await page.locator('#rules [data-rule-id="9003"]').getByRole("button", { name: "Bearbeiten", exact: true }).click();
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

      // Ungespeicherte Änderungen: Wer den Wechsel abbricht, bleibt an seiner Stelle.
      await row.getByRole("button", { name: "Bearbeiten", exact: true }).click();
      await page.locator("#name").fill("Entwurf");
      const answers: ("accept" | "dismiss")[] = ["dismiss", "dismiss", "accept"];
      page.on("dialog", (dialog) => { void dialog[answers.shift()!](); });
      for (const control of [page.locator('#rules [data-rule-id="9003"]').getByRole("button", { name: "Bearbeiten", exact: true }),
        page.locator("[data-new-rule]")]) {
        await toList();
        await control.scrollIntoViewIfNeeded();
        const before = await scrollY();
        await control.click();
        expect(await scrollY(), "Abbruch scrollt nicht").toBe(before);
        await expect(page.locator("#name")).toHaveValue("Entwurf");
      }

      await page.locator("[data-rule-template]").click();
      await page.locator("[data-template-kind='Bot-Schutz']").click();
      expect(answers, "jeder Wechsel hat nachgefragt").toEqual([]);
      await editorInView("Neue Regel");
      await expect(page.locator("#name")).toHaveValue("Bot-Schutz");
    });
  }

  for (const { width, height } of [{ width: 1519, height: 739 }, { width: 360, height: 740 }]) {
    test(`adding members and blocked terms stays above a long member list at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockManyEntries(page, 30);
      await page.reload();
      await page.locator("[role=tab][data-section=lists]").click();
      await expect(page.locator("[data-member-items] .member-row")).toHaveCount(30);
      // Bis die Konfiguration da ist, sind die Blockbegriffe gesperrt und fehlen in der Tab-Reihenfolge.
      await expect(page.locator("[data-block-term-input]")).toBeEnabled();
      const boxes = await page.evaluate(() => ["[data-member-logins]", "[data-member-add]", "[data-block-term-input]", "[data-block-term-add]",
        "[data-member-search]", "[data-member-next]", ".member-table"].map((selector) => {
        const { top, bottom, left, right } = document.querySelector(selector)!.getBoundingClientRect();
        return { selector, top, bottom, left, right };
      }));
      const table = boxes.pop()!;
      const card = (await page.locator(".list-layout > .card").nth(1).locator(".card-head").boundingBox())!;
      for (const control of boxes) {
        expect(control.bottom, `${control.selector} über der Tabelle`).toBeLessThanOrEqual(table.top);
        expect(control.left, control.selector).toBeGreaterThanOrEqual(card.x);
        expect(control.right, control.selector).toBeLessThanOrEqual(card.x + card.width + 0.5);
      }
      await page.locator("[data-member-logins]").focus();
      const order: string[] = [];
      for (let step = 0; step < 4; step += 1) {
        await page.keyboard.press("Tab");
        order.push(await page.evaluate(() => Object.keys((document.activeElement as HTMLElement).dataset)[0] ?? document.activeElement!.textContent!));
      }
      expect(order).toEqual(["memberAdd", "blockTermInput", "blockTermAdd", "memberSearch"]);
    });
  }
});

test("without subgrid the column stands beside the content and covers nothing", async ({ page }) => {
  // Ein Browser ohne Subgrid verwirft den Wert; hier ersetzt ihn ein unbekanntes Wort.
  await page.route("**/*.css", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replaceAll("subgrid", "unbekannt") });
  });
  await page.setViewportSize({ width: 1519, height: 739 });
  await page.reload();
  for (const id of ["rules", "topfi", "voice", "connection"]) {
    await page.locator(`[role=tab][data-section="${id}"]`).click();
    await expect(page.locator("[data-settings-aside] .aside-card").locator("visible=true").first()).toBeVisible();
    const { panel, aside } = await page.evaluate((section) => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return { panel: box(`[data-panel=${section}]`), aside: box("[data-settings-aside]") };
    }, id);
    expect(panel.right, id).toBeLessThanOrEqual(aside.left);
    expect(panel.width, id).toBeGreaterThan(800);
    expect(aside.width, id).toBeGreaterThanOrEqual(300);
    expect(aside.top, `${id}: neben dem Inhalt`).toBeLessThan(panel.bottom);
  }
});
