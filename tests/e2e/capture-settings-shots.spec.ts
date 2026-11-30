import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.skip(!process.env.CAPTURE_SETTINGS_SHOTS, "Set CAPTURE_SETTINGS_SHOTS=1 to capture layout artboards.");

async function seedEventLogDemoEvent(page: Page): Promise<void> {
  const setup = await page.evaluate(async () => {
    const alertsResponse = await fetch("/api/c/4567/alerts");
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.raid", name: "Mara willkommen heißen",
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }],
        choices: [], expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id?: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string } };
    return { ruleStatus: ruleResponse.status, ruleId: rule.id, overlay: links.links?.overlay };
  });
  expect(setup.ruleStatus).toBe(201);
  expect(setup.ruleId).toBeTruthy();
  expect(setup.overlay).toBeTruthy();

  const overlay = await page.context().newPage();
  await overlay.goto(setup.overlay!);
  await page.waitForTimeout(200);
  const sent = await page.evaluate(async (ruleId) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "channel.raid", force_rule_id: ruleId,
        fields: { broadcaster_user_id: "4567", broadcaster_user_login: "alertwerk_demo", broadcaster_user_name: "Alertwerk Kanal",
          to_broadcaster_user_id: "4567", to_broadcaster_user_login: "alertwerk_demo", to_broadcaster_user_name: "Alertwerk Kanal",
          from_broadcaster_user_id: "301", from_broadcaster_user_login: "mara_morgen", from_broadcaster_user_name: "Mara", viewers: 24 }, run_fx: false })
    });
    return { status: response.status, body: await response.json() as { error?: string; message_id?: string } };
  }, setup.ruleId!);
  expect(sent.status, sent.body.error).toBe(202);
  await expect.poll(async () => page.evaluate(async (messageId) => {
    const list = await fetch("/api/c/4567/events?type=channel.raid&test=test&limit=100").then((response) => response.json()) as {
      events: Array<{ seq: number; message_id: string }>;
    };
    const event = list.events.find((entry) => entry.message_id === messageId);
    if (!event) return false;
    const detail = await fetch(`/api/c/4567/events/${String(event.seq)}`).then((response) => response.json()) as {
      playback?: { scene?: unknown };
    };
    return Boolean(detail.playback?.scene);
  }, sent.body.message_id), { timeout: 15_000 }).toBe(true);
  await overlay.close();
}

async function expectEditorContentUnclipped(page: Page, width: number, checkEditorContent = true): Promise<void> {
  const clipped = await page.evaluate(() => {
    const boxes = ["[data-layer-list]", "[data-properties]", "[data-timeline]"]
      .flatMap((selector) => [...document.querySelectorAll<HTMLElement>(selector)].map((container) => ({ selector, container })))
      .flatMap(({ selector, container }) => {
        const bounds = container.getBoundingClientRect();
        return [...container.querySelectorAll<HTMLElement>("button,input,select,textarea,summary,h2,h3,p,.layer-row,.timeline-row")]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 || rect.right <= bounds.left || rect.left >= bounds.right ||
                rect.bottom <= bounds.top || rect.top >= bounds.bottom) return false;
            return rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
              rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1;
          })
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return `${selector}: ${element.className || element.tagName} (${rect.left.toFixed(1)}, ${rect.top.toFixed(1)}, ${rect.right.toFixed(1)}, ${rect.bottom.toFixed(1)}; box ${bounds.left.toFixed(1)}, ${bounds.top.toFixed(1)}, ${bounds.right.toFixed(1)}, ${bounds.bottom.toFixed(1)})`;
          });
      });
    const savebar = document.querySelector<HTMLElement>(".savebar")?.getBoundingClientRect();
    const obscured = [...document.querySelectorAll<HTMLElement>(
      ".editor-workspace,.editor-column,.timeline-panel,.layer-row,.property-field,.timeline-row,.alert-tile,.alert-tile-actions,.aside-card"
    )].filter((element) => {
      if (element.closest("[hidden]")) return false;
      const rect = element.getBoundingClientRect();
      const scrollHost = element.closest<HTMLElement>(".editor-column-scroll,.aside-content");
      const visibleBottom = scrollHost ? Math.min(rect.bottom, scrollHost.getBoundingClientRect().bottom) : rect.bottom;
      const visibleTop = scrollHost ? Math.max(rect.top, scrollHost.getBoundingClientRect().top) : rect.top;
      return rect.width > 0 && rect.height > 0 && savebar !== undefined &&
        visibleBottom > savebar.top + 1 && visibleTop < savebar.bottom - 1;
    }).map((element) => element.className || element.tagName);
    const layerNameWidths = [...document.querySelectorAll<HTMLElement>("[data-layer-list] .layer-row .layer-select")]
      .filter((element) => element.getBoundingClientRect().width > 0)
      .map((element) => element.getBoundingClientRect().width);
    const numberInputs = [...document.querySelectorAll<HTMLInputElement>("[data-properties] .property-value-grid input[type=number]")]
      .filter((element) => element.getBoundingClientRect().width > 0)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const context = document.createElement("canvas").getContext("2d");
        if (!context) return false;
        context.font = style.font;
        const textWidth = context.measureText(element.value).width;
        return textWidth <= rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1;
      });
    const emptyButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter((button) => {
      const rect = button.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || button.closest("[hidden]")) return false;
      if (button.matches(".resize-handle,.rule-toggle,.timeline-playhead,.timeline-bar")) return false;
      const text = button.textContent?.trim() ?? "";
      const content = (pseudo: "::before" | "::after") => {
        const value = getComputedStyle(button, pseudo).content;
        return value !== "none" && value !== "normal" && value !== '""';
      };
      return !text && !button.querySelector("svg,img,canvas") && !content("::before") && !content("::after");
    }).map((button) => button.className || button.getAttribute("aria-label") || "button");
    const selectedRow = document.querySelector<HTMLElement>("[data-layer-list] .layer-row.is-selected");
    const layerOrder = selectedRow ? {
      row: selectedRow.querySelector<HTMLElement>("[data-layer-drag-handle]")?.textContent?.trim(),
      property: document.querySelector<HTMLInputElement>('[data-properties] [data-property="z"]')?.value
    } : null;
    const tools = document.querySelector<HTMLElement>(".canvas-tools");
    const toolControls = [
      { name: "dimensions", element: tools?.querySelector<HTMLElement>("[data-canvas-dimensions]") },
      { name: "zoom", element: tools?.querySelector<HTMLElement>("[data-canvas-zoom]") },
      { name: "Alert-Box", element: tools?.querySelector<HTMLElement>(".box-settings-editor>summary") }
    ].flatMap(({ name, element }) => {
      if (!element) return [];
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 ? [{ name, rect }] : [];
    });
    const canvasToolsOverlaps: string[] = [];
    for (let left = 0; left < toolControls.length; left++) for (let right = left + 1; right < toolControls.length; right++) {
      const first = toolControls[left]!;
      const second = toolControls[right]!;
      if (first.rect.left < second.rect.right - 1 && first.rect.right > second.rect.left + 1 &&
          first.rect.top < second.rect.bottom - 1 && first.rect.bottom > second.rect.top + 1) {
        canvasToolsOverlaps.push(`${first.name}/${second.name}`);
      }
    }
    const toolsBounds = tools?.getBoundingClientRect();
    const canvasToolsClipped = toolsBounds ? toolControls.filter(({ rect }) => rect.left < toolsBounds.left - 1 ||
      rect.right > toolsBounds.right + 1 || rect.top < toolsBounds.top - 1 || rect.bottom > toolsBounds.bottom + 1)
      .map(({ name }) => name) : ["canvas-tools"];
    return { clipped: boxes, obscured, layerNameWidths, numberInputs, emptyButtons, layerOrder,
      canvasToolsOverlaps, canvasToolsClipped };
  });
  if (checkEditorContent) {
    expect(clipped.clipped, `clipped editor content at ${width}px`).toEqual([]);
    expect(clipped.obscured, `content under the save bar at ${width}px`).toEqual([]);
    const minimumNameWidth = width >= 1280 ? 100 : width >= 900 ? 78 : 65;
    expect(Math.min(...clipped.layerNameWidths), `layer name cell width at ${width}px`).toBeGreaterThanOrEqual(minimumNameWidth);
    expect(clipped.numberInputs, `numeric geometry inputs fit at ${width}px`).not.toContain(false);
    expect(clipped.emptyButtons, `visible buttons have text or an icon at ${width}px`).toEqual([]);
    expect(clipped.layerOrder?.row, `layer list order matches the property value at ${width}px`)
      .toBe(clipped.layerOrder?.property?.padStart(2, "0"));
  }
  expect(clipped.canvasToolsOverlaps, `canvas toolbar controls do not overlap at ${width}px`).toEqual([]);
  expect(clipped.canvasToolsClipped, `canvas toolbar controls stay inside their row at ${width}px`).toEqual([]);
}

async function expectAsideBelowMain(page: Page, width: number): Promise<void> {
  if (width >= 1280) return;
  const overlap = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>(".section-layout > .sections");
    const aside = document.querySelector<HTMLElement>(".section-layout > .section-aside");
    if (!main || !aside || getComputedStyle(aside).display === "none") return false;
    const mainRect = main.getBoundingClientRect();
    const asideRect = aside.getBoundingClientRect();
    return asideRect.width > 0 && asideRect.top < mainRect.bottom - 1;
  });
  expect(overlap, `settings aside stays below the main column at ${width}px`).toBe(false);
}

async function expectEventLogStatusFits(page: Page, width: number): Promise<void> {
  const chip = page.locator("[data-event-log-list] .status-chip").first();
  const fullStatus = "Wird abgespielt · Wiederholung · Test";
  await chip.evaluate((element, value) => {
    element.textContent = value;
    element.setAttribute("title", value);
    element.closest("td")?.setAttribute("title", value);
  }, fullStatus);
  const layout = await page.locator("[data-event-log-list]").evaluate((list) => {
    const table = list.querySelector("table");
    const status = list.querySelector(".status-chip");
    const cell = status?.closest("td");
    const listRect = list.getBoundingClientRect();
    const tableRect = table?.getBoundingClientRect();
    const chipRect = status?.getBoundingClientRect();
    const cellRect = cell?.getBoundingClientRect();
    return {
      listWidth: list.clientWidth,
      tableWidth: table?.scrollWidth ?? Number.POSITIVE_INFINITY,
      tableRight: tableRect?.right ?? Number.POSITIVE_INFINITY,
      listRight: listRect.right,
      chipRight: chipRect?.right ?? Number.POSITIVE_INFINITY,
      cellRight: cellRect?.right ?? 0,
      title: status?.getAttribute("title"),
      text: status?.textContent,
      width: chipRect?.width ?? 0
    };
  });
  expect(layout.tableWidth, `Event-Log table width at ${width}px`).toBeLessThanOrEqual(layout.listWidth);
  expect(layout.tableRight, `Event-Log table right edge at ${width}px`).toBeLessThanOrEqual(layout.listRight + 1);
  expect(layout.chipRight, `Event-Log status chip right edge at ${width}px`).toBeLessThanOrEqual(layout.cellRight + 1);
  expect(layout.width, `Event-Log status chip visible at ${width}px`).toBeGreaterThan(0);
  expect(layout.title, `Event-Log status tooltip at ${width}px`).toBe(fullStatus);
  expect(layout.text, `Event-Log status text retained at ${width}px`).toBe(fullStatus);
}

async function expectCompositionWarningHasItsOwnRow(page: Page, width: number): Promise<void> {
  const bounds = await page.evaluate(() => {
    const column = document.querySelector<HTMLElement>(".editor-properties");
    const scroll = column?.querySelector<HTMLElement>("[data-properties]");
    const warning = column?.querySelector<HTMLElement>("[data-composition-warning-inline]");
    if (!column || !scroll || !warning) return null;
    const scrollRect = scroll.getBoundingClientRect();
    const warningRect = warning.getBoundingClientRect();
    const columnRect = column.getBoundingClientRect();
    return { scrollBottom: scrollRect.bottom, warningTop: warningRect.top, warningBottom: warningRect.bottom,
      columnBottom: columnRect.bottom, warningHeight: warningRect.height };
  });
  expect(bounds, `composition warning row exists at ${width}px`).not.toBeNull();
  expect(bounds!.warningHeight, `composition warning has reserved height at ${width}px`).toBeGreaterThanOrEqual(18);
  expect(bounds!.warningTop, `composition warning follows the properties scroll area at ${width}px`)
    .toBeGreaterThanOrEqual(bounds!.scrollBottom - 1);
  expect(bounds!.warningBottom, `composition warning fits inside its column at ${width}px`)
    .toBeLessThanOrEqual(bounds!.columnBottom + 1);
}

async function expectAsideAndTileContentUnclipped(page: Page, width: number): Promise<void> {
  const clipped = await page.evaluate(() => {
    const aside = document.querySelector<HTMLElement>("[data-settings-aside]");
    const asideScroll = aside?.querySelector<HTMLElement>(".aside-content");
    const asideBounds = asideScroll?.getBoundingClientRect();
    const savebar = document.querySelector<HTMLElement>(".savebar")?.getBoundingClientRect();
    const tileScroll = document.querySelector<HTMLElement>(".alert-tiles");
    const tileBounds = tileScroll?.getBoundingClientRect();
    const partial = asideScroll && asideBounds
      ? [...asideScroll.querySelectorAll<HTMLElement>(".aside-card,button,input,select")].filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.right > asideBounds.left && rect.left < asideBounds.right &&
          rect.bottom > asideBounds.top && rect.top < asideBounds.bottom &&
          (rect.left < asideBounds.left - 1 || rect.right > asideBounds.right + 1 ||
            rect.top < asideBounds.top - 1 || rect.bottom > asideBounds.bottom + 1);
      }).map((element) => element.className || element.tagName) : [];
    const partialTiles = tileScroll && tileBounds
      ? [...tileScroll.querySelectorAll<HTMLElement>(".alert-tile")].filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.right > tileBounds.left && rect.left < tileBounds.right &&
          rect.bottom > tileBounds.top && rect.top < tileBounds.bottom &&
          (rect.left < tileBounds.left - 1 || rect.right > tileBounds.right + 1 ||
            rect.top < tileBounds.top - 1 || rect.bottom > tileBounds.bottom + 1);
      }).map((element) => element.className) : [];
    const underSavebar = [...document.querySelectorAll<HTMLElement>(".alert-tile,.alert-tile-actions")].filter((element) => {
      const rect = element.getBoundingClientRect();
      const scrollHost = element.closest<HTMLElement>(".alert-tiles");
      const visibleBottom = scrollHost ? Math.min(rect.bottom, scrollHost.getBoundingClientRect().bottom) : rect.bottom;
      const visibleTop = scrollHost ? Math.max(rect.top, scrollHost.getBoundingClientRect().top) : rect.top;
      return rect.width > 0 && rect.height > 0 && savebar !== undefined &&
        visibleBottom > savebar.top + 1 && visibleTop < savebar.bottom - 1;
    }).map((element) => element.className || element.tagName);
    return { partial, partialTiles, underSavebar };
  });
  expect(clipped.partial, `partly clipped aside content at ${width}px`).toEqual([]);
  expect(clipped.partialTiles, `partly clipped alert tiles at ${width}px`).toEqual([]);
  expect(clipped.underSavebar, `alert tile under the save bar at ${width}px`).toEqual([]);
}

test("captures every settings section, Event-Log list and detail, alert overview, and Raid editor", async ({ page }) => {
  const response = await page.context().request.post("/__test/session", {
    headers: { origin: "http://localhost:22175" }
  });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: "https://localhost:22175", secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const session = JSON.parse(body) as { settings: string };
  const settingsUrl = new URL(session.settings, "http://localhost:22175").toString();
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });

  const viewports = [
    { width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1280, height: 800 },
    { width: 1024, height: 768 }, { width: 800, height: 900 }
  ];
  let eventLogDemoReady = false;

  for (const viewport of viewports) {
    const capturePage = await page.context().newPage();
    await capturePage.setViewportSize(viewport);
    await capturePage.goto(settingsUrl);
    await expect(capturePage.locator("[data-current-section]")).toHaveText("Regeln");
    const browserSourceUrl = capturePage.locator("[data-overlay-url]");
    await expect(browserSourceUrl).toHaveValue(/\/o\//u);
    await expect(capturePage.locator("[data-shell-status]")).not.toHaveText("Verbindung wird geladen");
    if (!eventLogDemoReady) {
      await seedEventLogDemoEvent(capturePage);
      eventLogDemoReady = true;
    }
    await browserSourceUrl.evaluate((input) => {
      (input as HTMLInputElement).value = "https://overlay.example/o/demo";
    });
    await capturePage.evaluate(async () => { await document.fonts.ready; });
    const sections = await capturePage.locator("[role=tab][data-section]").evaluateAll((tabs) =>
      tabs.map((tab) => ({ key: tab.getAttribute("data-section"), label: tab.textContent?.trim() ?? "" }))
        .filter((item): item is { key: string; label: string } => item.key !== null));

    for (const section of sections.filter((item) => item.key !== "alerts" && item.key !== "event-log")) {
      await capturePage.locator(`[role=tab][data-section="${section.key}"]`).click();
      await expect(capturePage.locator(`[role=tab][data-section="${section.key}"]`)).toHaveAttribute("aria-selected", "true");
      await expect(capturePage.locator('[role=tab][data-section][aria-selected="true"]')).toHaveCount(1);
      await capturePage.waitForTimeout(200);
      await expect(capturePage.locator(`[data-panel="${section.key}"]`)).toBeVisible();
      const dimensions = await capturePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
      expect(dimensions.scroll, `${section.key} at ${viewport.width}px`).toBeLessThanOrEqual(dimensions.viewport);
      await expectAsideBelowMain(capturePage, viewport.width);
      if (section.key === "connection") {
        await expect(capturePage.locator("[data-page-discard]")).toBeHidden();
        await expect(capturePage.locator("[data-page-save]")).toBeHidden();
      }
      if (section.key === "lists") {
        const emptyTermChipHeight = await capturePage.locator("[data-block-term-chips]:empty").evaluate((element) =>
          element.getBoundingClientRect().height);
        expect(emptyTermChipHeight, `empty blocked-term chips leave no blank band at ${viewport.width}px`)
          .toBeLessThanOrEqual(1);
      }
      await capturePage.mouse.move(0, 0);
      await capturePage.mouse.move(0, 0);
    await capturePage.screenshot({ path: resolve(output, `settings-${section.key}-${viewport.width}x${viewport.height}.png`) });
    }

    await capturePage.locator('[role=tab][data-section="event-log"]').click();
    await expect(capturePage.locator('[role=tab][data-section="event-log"]')).toHaveAttribute("aria-selected", "true");
    await expect(capturePage.locator('[data-panel="event-log"]')).toBeVisible();
    await expect(capturePage.locator("[data-log-period]")).toHaveValue("today");
    await capturePage.locator("[data-log-type]").selectOption("channel.raid");
    await capturePage.locator("[data-log-origin]").selectOption("test");
    await capturePage.locator("[data-log-user]").fill("Mara");
    await capturePage.locator("[data-log-user]").press("Tab");
    const eventLogRow = capturePage.locator("[data-event-log-list] .event-log-row").first();
    await expect(eventLogRow).toBeVisible();
    await expect(capturePage.locator("[data-log-count]")).toHaveText("1 Ereignis");
    await expectEventLogStatusFits(capturePage, viewport.width);
    await capturePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
    const listAreaBefore = await capturePage.locator(".event-log-column").first().boundingBox();
    const listDimensions = await capturePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(listDimensions.scroll, `Event-Log list at ${viewport.width}px`).toBeLessThanOrEqual(listDimensions.viewport);
    await capturePage.mouse.move(0, 0);
    await capturePage.screenshot({ path: resolve(output, `settings-event-log-list-${viewport.width}x${viewport.height}.png`) });

    await eventLogRow.click();
    await expect(capturePage.locator("[data-event-log-detail]")).toContainText("Routing");
    await expect(capturePage.locator("[data-event-log-detail]")).toContainText("Aktionen");
    await expect(capturePage.locator("[data-log-count]")).toHaveText("1 Ereignis");
    await expect(capturePage.locator("[data-page-discard]")).toBeHidden();
    await expect(capturePage.locator("[data-page-save]")).toBeHidden();
    const listAreaAfter = await capturePage.locator(".event-log-column").first().boundingBox();
    expect(listAreaAfter?.x).toBe(listAreaBefore?.x);
    expect(listAreaAfter?.y).toBe(listAreaBefore?.y);
    expect(listAreaAfter?.width).toBe(listAreaBefore?.width);
    expect(listAreaAfter?.height).toBe(listAreaBefore?.height);
    const eventLogText = await capturePage.locator('[data-panel="event-log"]').innerText();
    expect(eventLogText).not.toMatch(/channel\.[a-z.]+|not_authorized/u);
    expect(eventLogText).toContain("Mara");
    expect(eventLogText).not.toMatch(/Fixture|Screenshot Event|Test 2/u);
    if (viewport.width < 900) {
      const overlay = await capturePage.locator(".event-log-layout > .event-log-column:last-child").evaluate((element) =>
        getComputedStyle(element).position === "fixed");
      expect(overlay, "Event-Log detail opens as a sheet at narrow widths").toBe(true);
      await expect(capturePage.locator(".event-log-layout > .event-log-column:first-child")).toBeVisible();
    }
    const detailDimensions = await capturePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(detailDimensions.scroll, `Event-Log detail at ${viewport.width}px`).toBeLessThanOrEqual(detailDimensions.viewport);
    await capturePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
    await capturePage.mouse.move(0, 0);
    await capturePage.screenshot({ path: resolve(output, `settings-event-log-detail-${viewport.width}x${viewport.height}.png`) });

    await capturePage.locator('[role=tab][data-section="alerts"]').click();
    await expect(capturePage.locator('[role=tab][data-section="alerts"]')).toHaveAttribute("aria-selected", "true");
    await expect(capturePage.locator('[role=tab][data-section][aria-selected="true"]')).toHaveCount(1);
    await capturePage.waitForTimeout(200);
    const raidTile = capturePage.locator("[data-alert-list] .alert-tile").filter({
      has: capturePage.getByRole("button", { name: "Raid öffnen" })
    });
    await expect(raidTile).toBeVisible();
    const alertNames = await capturePage.locator("[data-alert-list] .alert-tile-name").allTextContents();
    expect(alertNames.join(" ")).not.toMatch(/Fixture|Screenshot Event|Test 2/u);
    const raidPanel = raidTile.locator(".alert-preview-canvas .aw-layer[data-layer-id='panel']");
    await expect(raidPanel).toHaveCount(1);
    const previewPosition = await raidPanel.evaluate((layer) => {
      const layerTop = layer.getBoundingClientRect().top;
      const previewTop = layer.parentElement!.getBoundingClientRect().top;
      const previewHeight = layer.parentElement!.getBoundingClientRect().height;
      return (layerTop - previewTop) / previewHeight;
    });
    expect(previewPosition, `Raid preview panel position at ${viewport.width}px`).toBeGreaterThan(0.55);
    const overviewDimensions = await capturePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(overviewDimensions.scroll, `alerts overview at ${viewport.width}px`).toBeLessThanOrEqual(overviewDimensions.viewport);
    await capturePage.mouse.move(0, 0);
    await capturePage.screenshot({ path: resolve(output, `settings-alerts-overview-${viewport.width}x${viewport.height}.png`) });
    await expectAsideAndTileContentUnclipped(capturePage, viewport.width);

    await capturePage.getByRole("button", { name: "Raid öffnen" }).click();
    await expect(capturePage.locator("[data-editor-workspace]")).toBeVisible();
    await expect(capturePage.locator("[data-alert-name]")).toHaveValue("Raid");
    await expect(capturePage.locator('[data-canvas] [data-layer-id="panel"]')).toBeVisible();
    await capturePage.evaluate(() => {
      const menu = document.querySelector<HTMLDetailsElement>(".layer-add-menu details");
      if (menu) menu.open = false;
      const toast = document.querySelector<HTMLElement>("[data-toast]");
      if (toast) toast.hidden = true;
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    });
    await capturePage.evaluate(async () => { await document.fonts.ready; });
    const editorDimensions = await capturePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth,
      pageHeight: document.documentElement.scrollHeight, viewportHeight: innerHeight }));
    expect(editorDimensions.scroll, `editor at ${viewport.width}px`).toBeLessThanOrEqual(editorDimensions.viewport);
    expect(editorDimensions.pageHeight, `editor vertical fit at ${viewport.width}px`)
      .toBeLessThanOrEqual(editorDimensions.viewportHeight);
    const stage = await capturePage.locator(".canvas-frame").boundingBox();
    expect(stage, `editor stage at ${viewport.width}px`).not.toBeNull();
    if (viewport.width === 1920) { expect(stage!.width).toBeGreaterThanOrEqual(900); expect(stage!.height).toBeGreaterThanOrEqual(500); }
    if (viewport.width === 1440) { expect(stage!.width).toBeGreaterThanOrEqual(640); expect(stage!.height).toBeGreaterThanOrEqual(360); }
    if (viewport.width === 1280) { expect(stage!.width).toBeGreaterThanOrEqual(550); expect(stage!.height).toBeGreaterThanOrEqual(309); }
    if (viewport.width === 1024) { expect(stage!.width).toBeGreaterThanOrEqual(480); expect(stage!.height).toBeGreaterThanOrEqual(270); }
    if (viewport.width === 800) { expect(stage!.width).toBeGreaterThanOrEqual(320); expect(stage!.height).toBeGreaterThanOrEqual(180); }
    await capturePage.mouse.move(0, 0);
    await capturePage.screenshot({ path: resolve(output, `settings-alerts-editor-raid-${viewport.width}x${viewport.height}.png`) });
    await expectCompositionWarningHasItsOwnRow(capturePage, viewport.width);
    await expectEditorContentUnclipped(capturePage, viewport.width);
    await capturePage.close();
  }

  const phonePage = await page.context().newPage();
  await phonePage.setViewportSize({ width: 360, height: 740 });
  await phonePage.goto(settingsUrl);
  await expect(phonePage.locator("[data-current-section]")).toHaveText("Regeln");
  const phoneTabs = phonePage.locator("[data-rule-tabs]");
  const lastRuleTab = phoneTabs.locator('[role="tab"]').last();
  await expect(lastRuleTab).toBeAttached();
  const tabScroll = await phoneTabs.evaluate((element) => {
    const style = getComputedStyle(element);
    return { overflowX: style.overflowX, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
  });
  expect(tabScroll.overflowX).toMatch(/auto|scroll/u);
  expect(tabScroll.scrollWidth).toBeGreaterThan(tabScroll.clientWidth);
  await phoneTabs.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
  await lastRuleTab.click();
  await expect(lastRuleTab).toHaveAttribute("aria-selected", "true");
  await phonePage.mouse.move(0, 0);
  await phonePage.screenshot({ path: resolve(output, "settings-rules-360x740.png") });

  await phonePage.locator('[role=tab][data-section="connection"]').click();
  await expect(phonePage.locator('[data-panel="connection"]')).toBeVisible();
  const connectionWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(connectionWidth.scroll).toBeLessThanOrEqual(connectionWidth.viewport);
  await phonePage.mouse.move(0, 0);
  await phonePage.screenshot({ path: resolve(output, "settings-connection-360x740.png") });

  await phonePage.locator('[role=tab][data-section="event-log"]').click();
  await expect(phonePage.locator('[data-panel="event-log"]')).toBeVisible();
  await phonePage.locator("[data-log-type]").selectOption("channel.raid");
  await phonePage.locator("[data-log-origin]").selectOption("test");
  await phonePage.locator("[data-log-user]").fill("Mara");
  await phonePage.locator("[data-log-user]").press("Tab");
  await expect(phonePage.locator("[data-event-log-list] .event-log-row").first()).toBeVisible();
  const eventLogWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(eventLogWidth.scroll).toBeLessThanOrEqual(eventLogWidth.viewport);
  await phonePage.mouse.move(0, 0);
  await phonePage.screenshot({ path: resolve(output, "settings-event-log-list-360x740.png") });

  await phonePage.locator('[role=tab][data-section="alerts"]').click();
  await expect(phonePage.locator('[role=tab][data-section="alerts"]')).toHaveAttribute("aria-selected", "true");
  await expect(phonePage.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
  const overviewWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(overviewWidth.scroll).toBeLessThanOrEqual(overviewWidth.viewport);
  await phonePage.mouse.move(0, 0);
  await phonePage.screenshot({ path: resolve(output, "settings-alerts-overview-360x740.png") });
  await phonePage.getByRole("button", { name: "Raid öffnen" }).click();
  await expect(phonePage.locator("[data-editor-workspace]")).toBeVisible();
  await expect(phonePage.locator('[data-canvas] [data-layer-id="panel"]')).toBeVisible();
  const phoneStage = await phonePage.locator(".canvas-frame").boundingBox();
  expect(phoneStage?.width, "composition canvas remains usable at 360px").toBeGreaterThan(250);
  expect(phoneStage?.height, "composition canvas keeps its aspect ratio at 360px").toBeGreaterThan(160);
  const phoneLayerList = await phonePage.locator("[data-layer-list]").boundingBox();
  expect(phoneLayerList?.width, "stacked layer controls remain available at 360px").toBeGreaterThan(300);
  expect(phoneLayerList?.height, "stacked layer controls keep a reserved row at 360px").toBeGreaterThan(30);
  const phoneProperties = await phonePage.locator("[data-properties]").boundingBox();
  expect(phoneProperties?.width, "stacked property controls remain available at 360px").toBeGreaterThan(300);
  expect(phoneProperties?.height, "stacked property controls keep a reserved row at 360px").toBeGreaterThan(70);
  const phoneToolbar = phonePage.locator(".editor-toolbar");
  const toolbarScroll = await phoneToolbar.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(toolbarScroll.scrollWidth).toBeLessThanOrEqual(toolbarScroll.clientWidth + 1);
  const phoneToolbarBounds = await phoneToolbar.boundingBox();
  expect(phoneToolbarBounds?.height, "mobile toolbar reserves two stable control rows").toBeGreaterThanOrEqual(76);
  for (const selector of ["[data-preview-type]", '[data-preview-state="normal"]', "[data-editor-test-send]"]) {
    const locator = phonePage.locator(selector);
    const control = await locator.boundingBox();
    expect(control?.width, `${selector} remains available at 360px`).toBeGreaterThan(0);
    expect(control?.height, `${selector} remains available at 360px`).toBeGreaterThan(0);
    expect(control!.x, `${selector} is reachable within the mobile toolbar`).toBeGreaterThanOrEqual(phoneToolbarBounds!.x - 1);
    expect(control!.x + control!.width, `${selector} is not clipped by the mobile toolbar`)
      .toBeLessThanOrEqual(phoneToolbarBounds!.x + phoneToolbarBounds!.width + 1);
  }
  await expectCompositionWarningHasItsOwnRow(phonePage, 360);
  await expectEditorContentUnclipped(phonePage, 360, false);
  const phoneDimensions = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(phoneDimensions.scroll, "phone editor does not create horizontal page overflow").toBeLessThanOrEqual(phoneDimensions.viewport);
  await phonePage.mouse.move(0, 0);
  await phonePage.screenshot({ path: resolve(output, "settings-alerts-editor-raid-360x740.png") });
  await phonePage.close();
});
