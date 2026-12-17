import { expect, test, type Page } from "@playwright/test";
import type { E2ESession } from "./session";

// 25 Zeichen, so lang darf ein Twitch-Name höchstens sein.
const LONG_NAME = "Beispielkanal_Langer_Name";
const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

/** Die Testsitzung besitzt Kanal 4567. Für einen fremden Kanal meldet die Kanalliste ein anderes Konto. */
async function open(page: Page, options: { foreign?: boolean; name?: string; status?: string } = {}): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.route("**/api/channels", (route) => route.fulfill({ json: {
    user_id: options.foreign ? "42" : "4567",
    channels: [
      { channelId: "42", login: "deinkanal", displayName: "DeinKanal", status: "active", role: "owner" },
      { channelId: "4567", login: "beispielkanal", displayName: options.name ?? "Beispielkanal",
        status: options.status ?? "active", role: options.foreign ? "manager" : "owner" }
    ]
  } }));
  await page.goto((JSON.parse(await response.text()) as E2ESession).settings);
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
}

const channelName = (page: Page) => page.locator("[data-channel-identity] strong");

/** Ist der Text an seiner Stelle wirklich zu sehen, also weder weggescrollt noch verdeckt? */
const onTop = (page: Page) => channelName(page).evaluate((element) => {
  const box = element.getBoundingClientRect();
  return document.elementFromPoint(box.left + 4, box.top + box.height / 2) === element;
});

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  for (const foreign of [false, true]) {
    test(`the ${foreign ? "foreign" : "own"} channel stays visible while scrolling at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, { foreign });
      await expect(channelName(page)).toBeInViewport();
      await page.evaluate(() => scrollTo({ top: 300, behavior: "instant" }));
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(300);
      expect(await onTop(page)).toBe(true);

      const edges = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return { header: box(".channel-header"), nav: box(".side-nav"), aside: box("[data-settings-aside]") };
      });
      expect(edges.header.top).toBe(0);
      expect(edges.nav.top).toBe(edges.header.bottom);
      if (width >= 1280) expect(edges.aside.top).toBe(edges.header.bottom + 24);
    });
  }
}

for (const width of [1440, 390]) {
  test(`keyboard focus is not hidden behind the header at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, { foreign: true });
    await page.getByRole("tab", { name: "Topfi" }).click();
    await page.setViewportSize({ width, height: 500 });
    for (const target of [page.getByLabel("Untertitel"), page.getByLabel("Overlay-URL", { exact: true })]) {
      // Das Feld liegt zuerst oben im Fenster, also hinter dem klebenden Rand.
      await target.evaluate((element) => scrollTo({ top: element.getBoundingClientRect().top + scrollY - 10, behavior: "instant" }));
      await target.focus();
      const edge = await page.evaluate(() => (innerWidth >= 1280 ? document.querySelector(".channel-header")!
        : document.querySelector(".side-nav")!).getBoundingClientRect().bottom);
      expect((await target.boundingBox())!.y).toBeGreaterThanOrEqual(edge);
    }
  });
}

test("a long foreign name fits a phone without sideways scrolling", async ({ page }) => {
  await open(page, { foreign: true, name: LONG_NAME });
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(channelName(page)).toBeVisible();
    expect(await sideways(page), String(width)).toBeLessThanOrEqual(0);
    const boxes = await page.locator(".channel-header a, .channel-header button").evaluateAll((elements) => elements
      .map((element) => element.getBoundingClientRect()).filter((box) => box.width > 0)
      .map(({ left, right }) => ({ left, right })));
    expect(boxes).toHaveLength(3);
    for (const [index, box] of boxes.entries()) {
      expect(box.left, String(width)).toBeGreaterThanOrEqual(index ? boxes[index - 1]!.right : 0);
      expect(box.right, String(width)).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await channelName(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await page.getByRole("tab", { name: "Topfi" }).click();
  await expect(page.locator("[data-topfi-save-secrets]")).toHaveText(`Zugangsdaten für ${LONG_NAME} speichern`);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

for (const foreign of [false, true]) {
  test(`every chip in the header leaves room for the ${foreign ? "foreign" : "own"} channel name`, async ({ page }) => {
    await page.route("**/api/c/4567/status", (route) => route.fulfill({ json: { configured: {}, unconfigured: [], queue_size: 0,
      overlay_socket: { connected: true, count: 2, ready: true }, live_since: Date.now() } }));
    await open(page, { foreign, name: LONG_NAME });
    for (const width of [601, 700, 761, 899, 900, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator("[data-shell-status]")).toHaveText("Overlay verbunden · 2");
      await expect(page.locator("[data-live-status]")).toBeVisible({ visible: width > 760 });
      expect((await channelName(page).boundingBox())!.width, String(width)).toBeGreaterThan(110);
      expect(await onTop(page), String(width)).toBe(true);
      expect(await sideways(page), String(width)).toBeLessThanOrEqual(0);
      const status = (await page.locator(".channel-header .global-status").boundingBox())!;
      expect(status.x + status.width, String(width)).toBeLessThanOrEqual(width);
    }
  });
}

for (const [width, height] of [[390, 844], [1024, 768]] as const) {
  for (const foreign of [false, true]) {
    test(`the open alert editor keeps a band with the ${foreign ? "foreign" : "own"} channel at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, { foreign, name: LONG_NAME });
      await page.getByRole("tab", { name: "Alerts" }).click();
      await page.locator("[data-panel=alerts] .alert-tile button").first().click();
      await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
      await expect(page.getByText(foreign ? "Fremder Kanal" : "Dein Kanal", { exact: true })).toBeInViewport();
      expect(await onTop(page)).toBe(true);
      const edges = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return { header: box(".channel-header"), nav: box(".side-nav"), editor: box("[data-editor-workspace]"), savebar: box(".savebar") };
      });
      expect(edges.header.height).toBe(32);
      expect(edges.nav.top).toBe(edges.header.bottom);
      expect(edges.editor.top).toBe(edges.nav.bottom);
      expect(edges.editor.bottom).toBeLessThanOrEqual(edges.savebar.top + 1);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    });
  }
}

for (const width of [1440, 390]) {
  test(`an invited foreign channel shows the notice below the header at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, { foreign: true, status: "invited" });
    const notice = page.getByText("Noch nicht autorisiert: Twitch-Funktionen");
    await expect(notice).toBeInViewport();
    const edges = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return { header: box(".channel-header"), notice: box(".invited-banner"), title: box("[data-panel=rules]") };
    });
    expect(edges.notice.top).toBeGreaterThanOrEqual(edges.header.bottom);
    expect(edges.notice.bottom).toBeLessThanOrEqual(edges.title.top);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
}

test("leaving for the own channel warns about unsaved changes", async ({ page }) => {
  await open(page, { foreign: true });
  await page.getByRole("tab", { name: "Topfi" }).click();
  await page.getByLabel("Untertitel").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Ungespeicherte Änderungen");
  const before = page.url();
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss(); });
  for (const [index, name] of ["Zu deinem Kanal", "Kanäle"].entries()) {
    await page.getByRole("link", { name }).click({ noWaitAfter: true });
    await expect.poll(() => dialogs.length).toBe(index + 1);
    expect(page.url()).toBe(before);
  }
  expect(dialogs).toEqual(["beforeunload", "beforeunload"]);
});

test("logging out on a phone goes through the channel list", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.getByRole("button", { name: "Abmelden" })).toBeHidden();
  await page.getByRole("link", { name: "Kanäle" }).click();
  await page.waitForURL(/\/channels$/u);
  const logout = page.getByRole("button", { name: "Abmelden" });
  await expect(logout).toBeInViewport();
  expect((await logout.boundingBox())!.height).toBeGreaterThanOrEqual(32);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});
