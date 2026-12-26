import { openLine, openView } from "./navigation";
import { pickFormat } from "./scene-controls";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";

// 25 Zeichen, so lang darf ein Twitch-Name höchstens sein.
const LONG_NAME = "Beispielkanal_Langer_Name";
const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

/** Die Testsitzung besitzt Kanal 4567. Für einen fremden Kanal meldet die Kanalliste ein anderes Konto. */
async function open(page: Page, options: { foreign?: boolean; name?: string; status?: string; role?: string } = {}): Promise<void> {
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
        status: options.status ?? "active", role: options.role ?? (options.foreign ? "manager" : "owner") }
    ]
  } }));
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
  await openLine(page);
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
      // Der Linienplan passt ins Fenster und hat keine Spalte mehr; gescrollt wird auf „Verbindung“.
      await openView(page, "connection");
      await expect(page.locator("[data-panel=connection]")).toBeVisible();
      await page.evaluate(() => { document.body.style.minHeight = "3000px"; });
      // In einem Schritt messen: Lädt dazwischen Inhalt nach, verschiebt sich der Inhalt auch ohne Scrollen.
      const contentMoved = await page.locator("[data-panel=connection]").evaluate((element) => {
        const before = element.getBoundingClientRect().top;
        scrollTo({ top: 200, behavior: "instant" });
        return before - element.getBoundingClientRect().top;
      });
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(200);
      expect(await onTop(page)).toBe(true);

      const edges = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return { header: box(".channel-header"), nav: box(".rail"), height: innerHeight };
      });
      expect(edges.header.top).toBe(0);
      // Die Leiste klebt links neben dem Kopf, auf dem Telefon unten.
      if (width >= 900) expect([edges.nav.top, edges.nav.right <= edges.header.left]).toEqual([0, true]);
      else expect(edges.nav.bottom).toBe(edges.height);
      // Nur Kopf und Navigation kleben, der Inhalt scrollt mit der Seite.
      expect(contentMoved).toBeCloseTo(200, 0);
    });
  }
}

for (const width of [1440, 390]) {
  test(`keyboard focus is not hidden behind the header at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, { foreign: true });
    await openView(page, "topfi");
    await page.setViewportSize({ width, height: 500 });
    for (const target of [page.getByLabel("Untertitel"), page.getByLabel("Overlay-URL", { exact: true })]) {
      // Ein gesperrtes Feld nimmt keinen Fokus an, „Untertitel“ ist es bis zum Laden der Einstellungen.
      await expect(target).toBeEnabled();
      // Das Feld liegt zuerst oben im Fenster, also hinter dem klebenden Rand.
      await target.evaluate((element) => scrollTo({ top: element.getBoundingClientRect().top + scrollY - 10, behavior: "instant" }));
      await target.focus();
      const [header, rail] = await edges(page, ".channel-header", ".rail");
      const box = (await target.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(header!.bottom);
      if (width < 900) expect(box.y + box.height).toBeLessThanOrEqual(rail!.top);
    }
  });
}

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`all four stations of the event track have a circle at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await openView(page, "connection");
    const stations = await page.getByRole("list", { name: "Weg eines Ereignisses" }).locator("li").evaluateAll((items) =>
      items.map((item) => {
        const circle = item.querySelector(".ch-node")!.getBoundingClientRect();
        const label = item.querySelector("strong")!.getBoundingClientRect();
        const { x, y, width: size } = circle;
        return { size, x, y: Math.round(y), above: y + size <= label.top, before: x + size <= label.left };
      }));
    expect(stations.map((station) => station.size)).toEqual([28, 28, 28, 28]);
    // Breit liegen die Kreise nebeneinander über ihrer Beschriftung, auf dem Telefon untereinander davor.
    if (width > 600) {
      expect(new Set(stations.map((station) => station.y)).size).toBe(1);
      expect(stations.every((station) => station.above)).toBe(true);
    } else {
      expect(new Set(stations.map((station) => station.x)).size).toBe(1);
      expect(stations.every((station) => station.before)).toBe(true);
    }
  });
}

test("a long foreign name fits a phone without sideways scrolling", async ({ page }) => {
  await open(page, { foreign: true, name: LONG_NAME });
  // Der dritte Knopf, die Overlay-Warnung, kommt erst mit dem Verbindungsstatus.
  await expect(page.locator("[data-overlay-warning]")).toBeVisible();
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(channelName(page), String(width)).toBeVisible();
    expect(await sideways(page), String(width)).toBeLessThanOrEqual(0);
    const boxes = await page.locator(".channel-header a, .channel-header button").evaluateAll((elements) => elements
      .map((element) => element.getBoundingClientRect()).filter((box) => box.width > 0)
      .map(({ left, right }) => ({ left, right })));
    // Name, „Zurück“, Overlay-Warnung, „Änderungen“ und die Schnellsuche.
    expect(boxes).toHaveLength(5);
    for (const [index, box] of boxes.entries()) {
      expect(box.left, String(width)).toBeGreaterThanOrEqual(index ? boxes[index - 1]!.right : 0);
      expect(box.right, String(width)).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await channelName(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await openView(page, "topfi");
  await expect(page.locator("[data-topfi-save-secrets]")).toHaveText(`Zugangsdaten für ${LONG_NAME} speichern`);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

for (const [label, options] of Object.entries({
  own: {}, foreign: { foreign: true }, "foreign (super-admin)": { foreign: true, role: "admin" }
})) {
  test(`nothing in the header overlaps the ${label} channel with every chip visible`, async ({ page }) => {
    await page.route("**/api/c/4567/status", (route) => route.fulfill({ json: { configured: {}, unconfigured: [], queue_size: 0,
      overlay_socket: { connected: true, count: 2, ready: true }, live_since: Date.now() } }));
    await open(page, { ...options, name: LONG_NAME });
    for (const width of [601, 700, 761, 899, 900, 960, 1024, 1100, 1200, 1279, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator("[data-shell-status]")).toHaveText("Overlay verbunden · 2");
      await expect(page.locator("[data-live-status]")).toBeVisible();
      // Der eigene Name darf gekürzt werden. Vom fremden Kanal bleiben Name und Rolle ganz zu lesen.
      const cut = await page.locator(".channel-ownership, .channel-identity-name").evaluateAll((elements) =>
        elements.map((element) => element.scrollWidth - element.clientWidth));
      expect(label === "own" ? cut.slice(0, 1) : cut, String(width)).toEqual(label === "own" ? [0] : [0, 0]);
      expect(await onTop(page), String(width)).toBe(true);
      expect(await sideways(page), String(width)).toBeLessThanOrEqual(0);
      const overlaps = await page.evaluate(() => {
        const parts = [...document.querySelectorAll<HTMLElement>([".live-block", ".channel-ownership", ".channel-identity-name",
          ".channel-back", ".global-status > *"].map((part) => `.channel-header ${part}`).join())].map((element) => {
          const box = element.getBoundingClientRect();
          return { name: element.className || element.textContent, left: box.left, right: box.right, top: box.top, bottom: box.bottom };
        }).filter((box) => box.right > box.left);
        return parts.flatMap((first, index) => parts.slice(index + 1).filter((second) =>
          first.left < second.right && second.left < first.right && first.top < second.bottom && second.top < first.bottom)
          .map((second) => `${first.name} / ${second.name}`)).concat(parts.filter((box) => box.right > innerWidth || box.left < 0)
          .map((box) => `${box.name} / window`));
      });
      expect(overlaps, String(width)).toEqual([]);
    }
  });
}

const edges = (page: Page, ...selectors: string[]) => page.evaluate((list) => list.map((selector) => {
  const { top, bottom, left, right } = document.querySelector(selector)!.getBoundingClientRect();
  return { top, bottom, left, right };
}), selectors);

for (const [width, height] of [[390, 844], [768, 900], [1024, 768], [1440, 900]] as const) {
  test(`a lasting conflict toast leaves channel, tabs and save bar free at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // Speichern geht erst, wenn die Topfi-Einstellungen da sind.
    const loaded = page.waitForResponse((response) => response.url().endsWith("/api/c/4567/topfi") && response.request().method() === "GET");
    await open(page, { foreign: true, name: LONG_NAME });
    await (await loaded).finished();
    await page.route("**/api/c/4567/topfi", (route) => route.request().method() === "PUT"
      ? route.fulfill({ status: 409, json: { error: "revision_conflict" } }) : route.continue());
    await openView(page, "topfi");
    await page.getByLabel("Untertitel").click();
    await page.locator("[data-page-save]").click();
    const reload = page.locator("[data-toast]").getByRole("button", { name: "Neu laden" });
    await expect(reload).toBeVisible();
    const [toast, nav, savebar, name] = await edges(page, "[data-toast]", ".rail", ".savebar", ".channel-identity-name");
    const apart = (other: typeof toast) => toast!.left >= other!.right || toast!.right <= other!.left
      || toast!.top >= other!.bottom || toast!.bottom <= other!.top;
    expect([apart(nav), apart(savebar), apart(name)]).toEqual([true, true, true]);
    // Der Toast bleibt stehen, die Reiter darüber und sein eigener Knopf müssen trotzdem erreichbar sein.
    await openView(page, "voice", { timeout: 2_000 });
    await openView(page, "topfi", { timeout: 2_000 });
    await reload.click({ timeout: 2_000 });
    await expect(page.locator("[data-page-save-state]")).not.toHaveText("Ungespeicherte Änderungen");
  });
}

test("a toast does not cover the open overlay popover on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, { foreign: true });
  await page.locator("[data-overlay-warning]").click();
  await page.getByRole("button", { name: "Overlay-URL kopieren" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Overlay-URL");
  const [toast, popover, nav] = await edges(page, "[data-toast]", "[data-overlay-popover]", ".rail");
  expect(toast!.top).toBeGreaterThanOrEqual(popover!.bottom);
  expect(toast!.bottom).toBeLessThanOrEqual(nav!.top);
});

async function expectHintClearOfToolbar(page: Page) {
  const result = await page.evaluate(() => {
    const notes = [...document.querySelectorAll<HTMLElement>("[data-editor-notes] > *")];
    const others = [...document.querySelectorAll(".editor-toolbar button, .editor-toolbar select, .editor-toolbar input, .canvas-tools button, .canvas-tools select, [data-canvas-stage]")];
    // sichtbarer Teil: das Rechteck des Elements, beschnitten durch jeden scrollenden Vorfahren
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      let { left, right, top, bottom } = r;
      for (let a = el.parentElement; a; a = a.parentElement) {
        if (getComputedStyle(a).overflowY === "visible") continue;
        const c = a.getBoundingClientRect();
        left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
      }
      return right > left && bottom > top ? { left, right, top, bottom } : null;
    };
    const hit = (a: { left: number; right: number; top: number; bottom: number }, b: { left: number; right: number; top: number; bottom: number }) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return notes.map((note) => {
      const r = note.getBoundingClientRect();
      const mid = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      let clipped = false;
      for (let el = note.parentElement; el; el = el.parentElement) {
        const overflow = getComputedStyle(el).overflowY;
        if (overflow === "visible") continue;
        const c = el.getBoundingClientRect();
        if (r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5) clipped = true;
      }
      return {
        text: note.textContent, overlaps: others.filter((el) => { const v = visible(el); return v !== null && hit(r, v); }).map((el) => el.getAttribute("aria-label") ?? el.getAttribute("data-canvas-stage") ?? el.textContent),
        inViewport: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, onTop: mid !== null && note.contains(mid), clipped, textFits: note.scrollWidth <= Math.ceil(r.width),
      };
    });
  });
  expect(result.map((r) => r.text)).toEqual(["Szenengröße noch nicht gespeichert", "Gespielt wird die gespeicherte Fassung"]);
  for (const r of result) expect(r, r.text ?? "").toMatchObject({ overlaps: [], inViewport: true, onTop: true, clipped: false, textFits: true });
}

for (const [width, height] of [[390, 844], [1024, 768], [1440, 900], [1519, 739], [390, 600]] as const) {
  test(`scene size hint covers no toolbar button in the alert editor at ${width} × ${height} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { name: LONG_NAME });
    await openView(page, "scene");
    await pickFormat(page, "9:16");
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("[data-scene-open]").first().click();
    await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
    await expect(page.locator("[data-scene-size-draft-hint]")).toBeVisible();
    await page.locator("[data-alert-name]").fill("Standard 2");
    await expect(page.locator("[data-editor-test-hint]")).toBeVisible();
    await expectHintClearOfToolbar(page);
    if (width >= 900) expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  });
}

for (const [width, height] of [[390, 844], [1024, 768]] as const) {
  test(`toast and scene size hint stay clear of the band in the alert editor at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { foreign: true, name: LONG_NAME });
    await openView(page, "scene");
    await pickFormat(page, "9:16");
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("[data-scene-open]").first().click();
    await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
    await expect(page.locator("[data-scene-size-draft-hint]")).toBeVisible();
    const [hint, nav] = await edges(page, "[data-scene-size-draft-hint]", ".rail");
    expect(width < 900 ? hint!.bottom <= nav!.top : hint!.left >= nav!.right).toBe(true);

    await page.route("**/api/c/4567/test", (route) => route.fulfill({ json: {} }));
    await page.locator("[data-editor-test-send]").click();
    await expect(page.locator("[data-toast]")).toContainText("Test gesendet.");
    const [toast, header, undo] = await edges(page, "[data-toast]", ".channel-header", "[data-editor-undo]");
    expect(toast!.top).toBeGreaterThanOrEqual(header!.bottom);
    expect(toast!.top >= undo!.bottom || toast!.bottom <= undo!.top).toBe(true);
  });
}

for (const [width, height] of [[390, 844], [1024, 768]] as const) {
  for (const foreign of [false, true]) {
    test(`the open alert editor keeps a band with the ${foreign ? "foreign" : "own"} channel at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, { foreign, name: LONG_NAME });
      await openView(page, "alerts");
      await page.locator("[data-panel=alerts] [data-alert-open]").first().click();
      await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
      await expect(page.getByText(foreign ? "Fremder Kanal" : "Dein Kanal", { exact: true })).toBeInViewport();
      expect(await onTop(page)).toBe(true);
      const edges = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return { header: box(".channel-header"), nav: box(".rail"), editor: box("[data-editor-workspace]"), savebar: box(".savebar") };
      });
      expect(edges.editor.top).toBe(edges.header.bottom);
      if (width < 900) expect(edges.editor.bottom).toBeLessThanOrEqual(edges.nav.top + 1);
      else expect([edges.editor.left, edges.savebar.bottom <= edges.header.bottom]).toEqual([edges.nav.right, true]);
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
  await openView(page, "topfi");
  await page.getByLabel("Untertitel").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Ungespeicherte Änderungen");
  const before = page.url();
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss(); });
  for (const [index, name] of ["Zurück zu deinem Kanal", "Alle Kanäle"].entries()) {
    if (index) await page.locator("[data-channel-identity]").click();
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
  await page.locator("[data-channel-identity]").click();
  await page.getByRole("link", { name: "Alle Kanäle" }).click();
  await page.waitForURL(/\/channels$/u);
  const logout = page.getByRole("button", { name: "Abmelden" });
  await expect(logout).toBeInViewport();
  expect((await logout.boundingBox())!.height).toBeGreaterThanOrEqual(32);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`a running stream asks once before a test at ${width} px; cancelling keeps focus`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/api/c/4567/status", (route) => route.fulfill({ json: { configured: {}, unconfigured: [], queue_size: 0,
      overlay_socket: { connected: true, count: 2, ready: true }, live_since: Date.now() - 94 * 60_000 } }));
    let sent = 0;
    await page.route("**/api/c/4567/test", (route) => { sent += 1; return route.fulfill({ json: {} }); });
    await open(page);
    await openView(page, "connection");
    await expect(page.locator("[data-live-status]")).toHaveAttribute("data-state", "live");

    const send = page.locator("[data-test-send]");
    const dialog = page.locator("[data-live-ask]");
    await send.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Der Test erscheint sofort im Stream von Beispielkanal.");
    await expect(dialog.getByRole("button", { name: "Abbrechen" })).toBeFocused();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/live-ask-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(send).toBeFocused();
    expect(sent).toBe(0);

    await send.click();
    await dialog.getByRole("button", { name: "Trotzdem testen" }).click();
    await expect(page.locator("[data-toast]")).toContainText("Test gesendet.");
    expect(sent).toBe(1);
  });
}

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`the connection line runs from the first to the last station without a gap at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    for (const view of ["connection", "topfi"] as const) {
      await openView(page, view);
      const stations = page.locator(".ch-track:visible li");
      await expect(stations).toHaveCount(4);
      // Alle offen, gemischt, und nur der Weg hakt: die Zustände setzen, wie `Station` sie schreibt.
      for (const [states, link] of [["broken broken broken broken", "broken"], ["ok broken unknown ok", "broken"],
        ["ok ok ok ok", "broken"], ["ok ok ok ok", "unknown"], ["ok ok ok ok", "ok"]] as const) {
        const line = await page.locator(".ch-track:visible").evaluate((track, [states, link]) => {
          const list = [...track.querySelectorAll<HTMLElement>("li")];
          const values = states.split(" ");
          list.forEach((li, index) => {
            li.dataset.station = values[index]!;
            if (index === list.length - 1) return;
            li.dataset.next = values[index + 1]!;
            li.dataset.link = link;
          });
          const narrow = list[1]!.offsetTop > list[0]!.offsetTop;
          const center = (li: HTMLElement) => {
            const node = li.querySelector(".ch-node")!.getBoundingClientRect();
            return narrow ? node.top + node.height / 2 : node.left + node.width / 2;
          };
          return list.slice(0, -1).map((li, index) => {
            const style = getComputedStyle(li, "::before");
            const box = li.getBoundingClientRect();
            const start = narrow ? box.top + Number.parseFloat(style.top) : box.left + Number.parseFloat(style.left);
            const end = start + Number.parseFloat(narrow ? style.height : style.width);
            return { startGap: start - center(li), endGap: center(list[index + 1]!) - end,
              paint: style.backgroundImage === "none" ? style.backgroundColor : style.backgroundImage };
          });
        }, [states, link] as const);
        expect(line).toHaveLength(3);
        for (const part of line) {
          expect(part.startGap, `${view} ${states} ${link}`).toBeLessThanOrEqual(0.5);
          expect(part.endGap, `${view} ${states} ${link}`).toBeLessThanOrEqual(0.5);
          expect(part.paint).not.toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
        }
      }
    }
  });
}
