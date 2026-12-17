import { expect, test } from "@playwright/test";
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
          logout: rect(links.find((element) => element.textContent === "Abmelden") ?? null),
          scrollWidth: document.documentElement.scrollWidth,
          viewport: innerWidth
        };
      });
      for (const key of ["popover", "chip", "channels", "logout"] as const) {
        const box = boxes[key]!;
        expect(box, key).toBeTruthy();
        expect(box.left, `${key} left at ${String(width)}`).toBeGreaterThanOrEqual(0);
        expect(box.right, `${key} right at ${String(width)}`).toBeLessThanOrEqual(width);
      }
      expect(boxes.scrollWidth).toBeLessThanOrEqual(boxes.viewport);
      // Keine Überlappung im Kopf: Chip, "Kanäle", "Abmelden" nebeneinander.
      expect(boxes.chip!.right).toBeLessThanOrEqual(boxes.channels!.left);
      expect(boxes.channels!.right).toBeLessThanOrEqual(boxes.logout!.left);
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
  const restoreConfig = (page: PageT, baseline: unknown) => page.evaluate(async (state) => {
    const base = state as { config: { alert_box: unknown; scene_bg?: unknown; block_terms: unknown } };
    const current = await fetch("/api/c/4567/config").then((response) => response.json()) as { revision: number };
    await fetch("/api/c/4567/config", { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: current.revision, alert_box: base.config.alert_box,
        scene_bg: base.config.scene_bg ?? { kind: "checker" }, block_terms: base.config.block_terms }) });
  }, baseline);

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
    await page.route("**/api/c/4567/config", async (route) => {
      if (route.request().method() !== "PUT") { await route.continue(); return; }
      await gate;
      await route.continue();
    });
    try {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.locator("[data-page-save]").click();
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
    for (const section of ["rules", "media"]) {
      await openSection(page, section);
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
