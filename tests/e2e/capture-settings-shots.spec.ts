import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { settingsPath, type E2ESession } from "./session";

test.skip(!process.env.CAPTURE_SETTINGS_SHOTS, "Set CAPTURE_SETTINGS_SHOTS=1 to capture layout artboards.");

interface CaptureApiRule { id: number; record_id: string; revision: number }
interface CaptureApiAlert {
  id: number;
  record_id: string;
  revision: number;
  name: string;
  doc: Record<string, unknown>;
}
interface CaptureApiTopfi {
  enabled: boolean;
  preview_media_id: number | null;
  embed: { subtitles: boolean };
  scene_place: { x: number; y: number; sw: number };
}
interface CaptureApiState { alerts: CaptureApiAlert[]; rules: CaptureApiRule[]; topfi: CaptureApiTopfi }

const captureStateByPage = new WeakMap<Page, CaptureApiState>();

async function captureSettingsState(page: Page): Promise<void> {
  const state = await page.evaluate(async () => {
    const [alertsResponse, rulesResponse, topfiResponse] = await Promise.all([
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/rules"), fetch("/api/c/4567/topfi")
    ]);
    if (!alertsResponse.ok || !rulesResponse.ok || !topfiResponse.ok) throw new Error("Could not capture settings screenshot state.");
    const [alerts, rules, topfi] = await Promise.all([alertsResponse.json(), rulesResponse.json(), topfiResponse.json()]) as [
      { alerts: CaptureApiAlert[] }, { rules: CaptureApiRule[] }, CaptureApiTopfi
    ];
    return { alerts: alerts.alerts, rules: rules.rules, topfi };
  });
  captureStateByPage.set(page, state);
}

async function restoreSettingsState(page: Page): Promise<void> {
  const baseline = captureStateByPage.get(page);
  if (!baseline || page.isClosed() || !new URL(page.url()).pathname.startsWith("/settings/")) return;
  captureStateByPage.delete(page);
  await page.evaluate(async (state) => {
    const checked = async (response: Response): Promise<void> => {
      if (!response.ok) throw new Error(`Could not restore settings screenshot state: ${response.status} ${await response.text()}`);
    };
    const [alertsResponse, rulesResponse, topfiResponse] = await Promise.all([
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/rules"), fetch("/api/c/4567/topfi")
    ]);
    await checked(alertsResponse);
    await checked(rulesResponse);
    await checked(topfiResponse);
    const [alerts, rules, topfi] = await Promise.all([alertsResponse.json(), rulesResponse.json(), topfiResponse.json()]) as [
      { alerts: CaptureApiAlert[] }, { rules: CaptureApiRule[] }, CaptureApiTopfi
    ];
    const originalRules = new Set(state.rules.map((rule) => rule.id));
    for (const rule of rules.rules) {
      if (originalRules.has(rule.id)) continue;
      await checked(await fetch(`/api/c/4567/rules/${String(rule.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
      }));
    }
    for (const alert of alerts.alerts) {
      const original = state.alerts.find((item) => item.id === alert.id);
      if (original) {
        if (alert.name === original.name && JSON.stringify(alert.doc) === JSON.stringify(original.doc)) continue;
        await checked(await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: original.name, doc: original.doc, expected_revision: alert.revision,
            expected_record_id: alert.record_id })
        }));
      } else {
        await checked(await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
          method: "DELETE", headers: { "content-type": "application/json" },
          body: JSON.stringify({ expected_revision: alert.revision, expected_record_id: alert.record_id })
        }));
      }
    }
    if (topfi.enabled !== state.topfi.enabled || topfi.preview_media_id !== state.topfi.preview_media_id ||
        JSON.stringify(topfi.embed) !== JSON.stringify(state.topfi.embed) ||
        JSON.stringify(topfi.scene_place) !== JSON.stringify(state.topfi.scene_place)) {
      await checked(await fetch("/api/c/4567/topfi", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ preview_media_id: state.topfi.preview_media_id })
      }));
    }
  }, baseline);
}

test.afterEach(async ({ page }) => restoreSettingsState(page));

async function seedEventLogDemoEvent(page: Page): Promise<void> {
  const setup = await page.evaluate(async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [eventsResponse, rulesResponse, alertsResponse, linksResponse] = await Promise.all([
      fetch(`/api/c/4567/events?type=channel.raid&test=test&user=Mara&from=${String(today.getTime())}&limit=100`),
      fetch("/api/c/4567/rules"),
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/links")
    ]);
    const [eventsPayload, rulesPayload, alertsPayload, linksPayload] = await Promise.all([
      eventsResponse.json(), rulesResponse.json(), alertsResponse.json(), linksResponse.json()
    ]) as [
      { events?: Array<{ user_name?: string | null; replay_of?: number | null }> },
      { rules?: Array<{ id: number; name: string }> }, { alerts?: Array<{ id: number }> },
      { links?: { overlay?: string } }
    ];
    const eventSeeded = eventsPayload.events?.some((event) => event.user_name === "Mara" && event.replay_of == null) ?? false;
    let ruleId = rulesPayload.rules?.find((rule) => rule.name === "Mara willkommen heißen")?.id;
    let ruleStatus: number | null = null;
    if (ruleId === undefined) {
      const ruleResponse = await fetch("/api/c/4567/rules", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ event_type: "channel.raid", name: "Mara willkommen heißen",
          enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
          cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
          choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertsPayload.alerts?.[0]?.id }] }],
          expected_revision: 0 })
      });
      const rule = await ruleResponse.json() as { id?: number };
      ruleId = rule.id;
      ruleStatus = ruleResponse.status;
    }
    return { ruleStatus, ruleId, overlay: linksPayload.links?.overlay, eventSeeded };
  });
  if (setup.ruleStatus !== null) expect(setup.ruleStatus).toBe(201);
  expect(setup.ruleId).toBeTruthy();
  expect(setup.overlay).toBeTruthy();
  if (setup.eventSeeded) return;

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

async function expectSceneContentUnclipped(page: Page, width: number): Promise<void> {
  const layout = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    const stageWrap = document.querySelector<HTMLElement>(".scene-stage-wrap");
    const list = document.querySelector<HTMLElement>(".scene-list");
    const savebar = document.querySelector<HTMLElement>(".savebar");
    const boxSettings = document.querySelector<HTMLElement>('[data-panel="scene"] [data-box-settings]');
    const background = document.querySelector<HTMLElement>('[data-panel="scene"] [data-scene-bg-control]');
    if (!stage || !stageWrap || !list || !savebar || !boxSettings || !background) return null;
    const rect = (element: HTMLElement) => {
      const bounds = element.getBoundingClientRect();
      return { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
    };
    const stageBounds = rect(stage);
    const wrapBounds = rect(stageWrap);
    const listBounds = rect(list);
    const controls = [rect(boxSettings), rect(background)];
    const conflictSlot = boxSettings.querySelector<HTMLElement>(".box-conflict-slot")?.getBoundingClientRect();
    const overlap = controls[0]!.left < controls[1]!.right - 1 && controls[0]!.right > controls[1]!.left + 1 &&
      controls[0]!.top < controls[1]!.bottom - 1 && controls[0]!.bottom > controls[1]!.top + 1;
    const frames = [...document.querySelectorAll<HTMLElement>("[data-scene-alert],[data-scene-topfi]")].map((element) => {
      const bounds = element.getBoundingClientRect();
      return { label: element.getAttribute("aria-label") ?? "Szenenelement", left: bounds.left, top: bounds.top,
        right: bounds.right, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
    });
    const outsideStage = frames.filter((frame) => frame.width > 0 && frame.height > 0 &&
      (frame.left < stageBounds.left - 1 || frame.top < stageBounds.top - 1 ||
        frame.right > stageBounds.right + 1 || frame.bottom > stageBounds.bottom + 1)).map((frame) => frame.label);
    return { stageBounds, wrapBounds, listBounds, savebarBounds: rect(savebar), overlap, outsideStage,
      boxSettingsHeight: rect(boxSettings).height, conflictSlotHeight: conflictSlot?.height ?? 0 };
  });
  expect(layout, `scene stage, list, and controls render at ${width}px`).not.toBeNull();
  expect(layout!.stageBounds.width, `scene stage has width at ${width}px`).toBeGreaterThan(0);
  expect(layout!.stageBounds.height, `scene stage has height at ${width}px`).toBeGreaterThan(0);
  expect(Math.abs((layout!.stageBounds.left + layout!.stageBounds.right) / 2 -
    (layout!.wrapBounds.left + layout!.wrapBounds.right) / 2), `scene canvas is centered in its column at ${width}px`)
    .toBeLessThanOrEqual(1);
  expect(layout!.stageBounds.width / layout!.stageBounds.height, `scene canvas keeps its configured ratio at ${width}px`)
    .toBeCloseTo(1920 / 1080, 2);
  expect(layout!.conflictSlotHeight, `hidden conflict space collapses at ${width}px`).toBeLessThanOrEqual(1);
  if (width >= 900) {
    expect(layout!.boxSettingsHeight, `Alert-Box card stays compact at ${width}px`).toBeLessThanOrEqual(100);
    expect(layout!.listBounds.bottom, `scene placement panel fits above the save bar at ${width}px`)
      .toBeLessThanOrEqual(layout!.savebarBounds.top + 1);
  }
  expect(layout!.stageBounds.left, `scene stage stays inside its card at ${width}px`).toBeGreaterThanOrEqual(layout!.wrapBounds.left - 1);
  expect(layout!.stageBounds.right, `scene stage stays inside its card at ${width}px`).toBeLessThanOrEqual(layout!.wrapBounds.right + 1);
  expect(layout!.overlap, `Alert-Box and background controls do not overlap at ${width}px`).toBe(false);
  expect(layout!.outsideStage, `alert and Topfi boxes stay on the scene stage at ${width}px`).toEqual([]);
  if (width >= 900) {
    expect(layout!.stageBounds.right, `scene stage and placement list do not overlap at ${width}px`)
      .toBeLessThanOrEqual(layout!.listBounds.left + 1);
  } else {
    expect(layout!.listBounds.top, `placement list follows the scene stage at ${width}px`)
      .toBeGreaterThanOrEqual(layout!.wrapBounds.bottom - 1);
  }
}

async function settleCapture(page: Page, editorSaveState?: "clean" | "dirty"): Promise<void> {
  for (const frame of page.frames()) {
    await frame.evaluate(async () => {
      const sample = document.body?.innerText ?? "Alertwerk 0123 4567 89 äöüÄÖÜ";
      await Promise.all([
        document.fonts.load('400 14px "Schibsted Grotesk"', sample),
        document.fonts.load('500 14px "Schibsted Grotesk"', sample),
        document.fonts.load('600 14px "Schibsted Grotesk"', sample),
        document.fonts.load('700 14px "Schibsted Grotesk"', sample),
        document.fonts.load('800 14px "Schibsted Grotesk"', sample),
        document.fonts.load('400 12px "Commit Mono"', sample),
        document.fonts.load('500 12px "Commit Mono"', sample),
        document.fonts.load('700 12px "Commit Mono"', sample)
      ]);
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
  }

  if (await page.locator("[data-editor-workspace]").isVisible()) {
    const play = page.locator("[data-editor-play]");
    if (await play.innerText() === "Stoppen") await play.click();
    await expect(play).toHaveText("Abspielen");
    const playhead = page.locator("[data-timeline-playhead]");
    if (await playhead.getAttribute("aria-valuenow") !== "0") {
      await playhead.focus();
      await playhead.press("Home");
      await playhead.evaluate((element) => element.blur());
    }
    await expect(playhead).toHaveAttribute("aria-valuenow", "0");

    const save = page.locator("[data-page-save]");
    await expect(save).toHaveAttribute("data-active-section", "alerts");
    await expect(save).toHaveAttribute("data-save-ready", "true");
    if (editorSaveState === "clean") {
      await expect(save).toHaveAttribute("data-settings-dirty", "false");
      await expect(save).toHaveAttribute("data-editor-dirty", "false");
      await expect(save).toBeDisabled();
    } else if (editorSaveState === "dirty") {
      await expect(save).toHaveAttribute("data-settings-dirty", "true");
      await expect(save).toHaveAttribute("data-editor-dirty", "true");
      await expect(save).toBeEnabled();
    }
  }

  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function takeScreenshot(page: Page, options: Parameters<Page["screenshot"]>[0]): Promise<Buffer> {
  return page.screenshot({ ...options, animations: "disabled", caret: "hide" });
}

async function captureAndCompare(page: Page, output: string, name: string,
  editorSaveState?: "clean" | "dirty"): Promise<void> {
  await settleCapture(page, editorSaveState);
  await page.mouse.move(0, 0);
  const buffer = await takeScreenshot(page, {
    path: resolve(output, name),
    mask: [
      page.locator('[data-connection-details] input[data-connection-overlay-url], [data-connection-details] input[data-stage-url], [data-connection-details] input[data-goal-url]'),
      page.locator("[data-event-log-list] .event-log-time .event-log-row"),
      page.locator("[data-event-log-detail] dt").filter({ hasText: /^(Empfangen|Ereigniszeit)$/u })
        .locator("xpath=following-sibling::dd[1]")
    ]
  });
  expect(buffer).toMatchSnapshot(name, { maxDiffPixelRatio: 0.002 });
}

async function captureFocusedHiddenScene(page: Page, output: string, name: string): Promise<void> {
  const rows = page.locator('.scene-list-row[data-target-id]:not([data-target-id="topfi"])');
  expect(await rows.count(), "the scene screenshot needs two alert placements").toBeGreaterThanOrEqual(2);
  const focused = rows.first();
  const hidden = rows.nth(1);
  await focused.click();
  await expect(focused).toHaveAttribute("aria-current", "true");
  await hidden.getByRole("button", { name: /in der Szene ausblenden$/u }).click();
  await expect(hidden.getByRole("button", { name: /in der Szene einblenden$/u })).toHaveAttribute("aria-pressed", "true");
  const stage = page.locator("[data-scene-stage]");
  await expect(stage.locator(`[data-scene-alert="${await hidden.getAttribute("data-target-id")}"]`)).toHaveCount(0);
  await stage.evaluate((element) => element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  await page.mouse.move(0, 0);
  await takeScreenshot(page, { path: resolve(output, name) });
}
test("captures rules loading without moving the new-rule editor", async ({ page }) => {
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
  const settingsUrl = new URL(settingsPath(session), `http://localhost:${process.env.E2E_PORT ?? 22175}`).toString();
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 740 }]) {
    const capturePage = await page.context().newPage();
    await capturePage.setViewportSize(viewport);
    let releaseRules!: () => void;
    const rulesGate = new Promise<void>((resolveGate) => { releaseRules = resolveGate; });
    let signalIntercept!: () => void;
    const intercepted = new Promise<void>((resolveIntercept) => { signalIntercept = resolveIntercept; });
    let held = false;
    const rulesRoute = /\/api\/c\/[^/]+\/rules(?:\?.*)?$/u;
    await capturePage.route(rulesRoute, async (route) => {
      if (route.request().method() !== "GET" || held) {
        await route.continue();
        return;
      }
      held = true;
      signalIntercept();
      await rulesGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ rules: [701, 702, 703].map((id, position) => ({
          id, record_id: `loading-${id}`, event_type: "channel.raid", position, enabled: true,
          name: `Loading rule ${String(position + 1)}`, conditions: { v: 1, all: [] }, text_override: null,
          cooldown_s: 0, cooldown_scope: "rule", priority: 0, is_fallback: false,
          always_actions: [{ type: "ignore", count_as: null }], choices: [], needs_remote: false,
          tts_user_text: null, updated_at: 0, revision: 1
        })) })
      });
    });
    try {
      await capturePage.goto(settingsUrl);
      await expect(capturePage.locator("[data-current-section]")).toHaveText("Regeln");
      await intercepted;
      await expect(capturePage.locator(".rules-skeleton-row")).toHaveCount(3);
      const editorTopWhileLoading = await capturePage.locator(".rule-editor").evaluate((element) => element.getBoundingClientRect().top);
      const rulesHeightWhileLoading = await capturePage.locator("#rules").evaluate((element) => element.getBoundingClientRect().height);
      await takeScreenshot(capturePage, {
        path: resolve(output, `settings-rules-loading-${viewport.width}x${viewport.height}.png`), fullPage: true
      });

      releaseRules();
      await expect(capturePage.locator("#rules")).toHaveAttribute("aria-busy", "false");
      await expect(capturePage.locator("#rules [data-rule-id]")).toHaveCount(3);
      const editorTopAfterLoading = await capturePage.locator(".rule-editor").evaluate((element) => element.getBoundingClientRect().top);
      const rulesHeightAfterLoading = await capturePage.locator("#rules").evaluate((element) => element.getBoundingClientRect().height);
      expect(Math.abs(rulesHeightAfterLoading - rulesHeightWhileLoading), `rules list height change at ${viewport.width}px`)
        .toBeLessThanOrEqual(2);
      expect(Math.abs(editorTopAfterLoading - editorTopWhileLoading), `new-rule editor movement at ${viewport.width}px`)
        .toBeLessThanOrEqual(2);
      await takeScreenshot(capturePage, {
        path: resolve(output, `settings-rules-loaded-${viewport.width}x${viewport.height}.png`), fullPage: true
      });
    } finally {
      releaseRules();
      await capturePage.unroute(rulesRoute);
      await capturePage.close();
    }
  }
});

test("captures the three-variant rule editor at desktop and phone sizes", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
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
  const settingsUrl = new URL(settingsPath(session), `http://localhost:${process.env.E2E_PORT ?? 22175}`).toString();
  await page.goto(settingsUrl);
  await captureSettingsState(page);
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });

  const seeded = await page.evaluate(async () => {
    const alertsResponse = await fetch("/api/c/4567/alerts");
    const { alerts } = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const alertId = alerts[0]?.id;
    if (!alertId) throw new Error("The variant screenshot needs an alert to select.");
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Drei gewichtete Varianten", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
        tts_user_text: null, always_actions: [{ type: "counter", counter: "chat_gesamt", delta: 1 }],
        choices: [
          { weight_pct: 30, actions: [
            { type: "alert", alert_id: alertId }, { type: "counter", counter: "sub_30", delta: 1 }
          ] },
          { weight_pct: 50, actions: [
            { type: "alert", alert_id: alertId }, { type: "counter", counter: "sub_50", delta: 1 }
          ] },
          { weight_pct: 20, actions: [{ type: "ignore", count_as: null }] }
        ], expected_revision: 0
      })
    });
    return { status: ruleResponse.status, rule: await ruleResponse.json() as { id?: number } };
  });
  expect(seeded.status).toBe(201);
  expect(seeded.rule.id).toBeTruthy();

  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
  await page.locator('[data-rule-tabs] [data-event="alertwerk.sub"]').click();
  const rule = page.locator(`#rules [data-rule-id="${String(seeded.rule.id)}"]`);
  await expect(rule).toBeVisible();
  await rule.locator(".rule-info").click();
  await expect(page.locator("[data-choice-row]")).toHaveCount(3);
  await expect(page.locator("[data-choice-row]").first().locator("[data-action-row]")).toHaveCount(2);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(viewport);
    await page.locator("[data-choices]").evaluate((element, width) => {
      if (width === 360) {
        const navBottom = document.querySelector(".side-nav")?.getBoundingClientRect().bottom ?? 0;
        const targetTop = navBottom + 32;
        const currentTop = element.getBoundingClientRect().top + window.scrollY;
        window.scrollTo({ top: Math.max(0, currentTop - targetTop), behavior: "instant" });
        return;
      }
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }, viewport.width);
    await page.evaluate(() => {
      const toast = document.querySelector<HTMLElement>("[data-toast]");
      if (toast) toast.hidden = true;
    });
    const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(dimensions.scroll, `variant editor at ${viewport.width}px`).toBeLessThanOrEqual(dimensions.viewport);
    const firstVariant = page.locator("[data-choice-row]").first();
    const title = await firstVariant.locator("[data-choice-title]").boundingBox();
    const weight = await firstVariant.locator("[data-choice-weight-group]").boundingBox();
    const action = await firstVariant.locator("[data-action-row]").first().boundingBox();
    const actionType = await firstVariant.locator("[data-action-row]").first().locator('[aria-label="Aktion"]').boundingBox();
    const actionRemove = await firstVariant.locator("[data-action-row]").first().getByRole("button", { name: "Aktion entfernen" }).boundingBox();
    const actionConfig = await firstVariant.locator("[data-action-row]").first().locator(".action-config").boundingBox();
    const addAction = await firstVariant.locator("[data-add-action]").boundingBox();
    const remove = await firstVariant.getByRole("button", { name: "Variante 1 entfernen" }).boundingBox();
    const row = await firstVariant.boundingBox();
    expect(title).not.toBeNull();
    expect(weight).not.toBeNull();
    expect(action).not.toBeNull();
    expect(actionType).not.toBeNull();
    expect(actionRemove).not.toBeNull();
    expect(actionConfig).not.toBeNull();
    expect(addAction).not.toBeNull();
    expect(remove).not.toBeNull();
    expect(row).not.toBeNull();
    if (viewport.width === 360) {
      expect(Math.abs((title!.y + title!.height / 2) - (remove!.y + remove!.height / 2)),
        "mobile variant trash aligns with the title").toBeLessThanOrEqual(1);
      expect(weight!.y, "mobile weight sits below the variant title").toBeGreaterThan(title!.y);
      expect(actionType!.y, "mobile action trash stays beside its type select").toBe(actionRemove!.y);
      expect(Math.abs(actionType!.x + actionType!.width + 8 - actionRemove!.x),
        "mobile action type fills the first line before its remove button").toBeLessThanOrEqual(1);
      expect(actionConfig!.y, "mobile action configuration sits below the first line").toBeGreaterThan(actionType!.y);
      expect(Math.abs(actionConfig!.x - actionType!.x), "mobile action configuration uses the full row width")
        .toBeLessThanOrEqual(1);
      expect(Math.abs(actionConfig!.width - (row!.width - 26)), "mobile action configuration spans the card content width")
        .toBeLessThanOrEqual(1);
      expect(Math.abs(remove!.x + remove!.width - (row!.x + row!.width - 12)), "mobile remove button sits at the card's right edge")
        .toBeLessThanOrEqual(1);
    } else {
      expect(Math.abs((title!.y + title!.height / 2) - (weight!.y + weight!.height / 2)),
        "desktop title and weight share the card header row").toBeLessThanOrEqual(2);
      expect(Math.abs((title!.y + title!.height / 2) - (remove!.y + remove!.height / 2)),
        "desktop trash stays at the right of the card header").toBeLessThanOrEqual(1);
      expect(action!.y, "desktop actions sit below the card header").toBeGreaterThan(title!.y);
      expect(actionType!.y, "desktop action controls share a row").toBe(actionRemove!.y);
      expect(actionType!.y, "desktop action configuration shares the row").toBe(actionConfig!.y);
      expect(addAction!.y, "desktop add-action stays after the action list").toBeGreaterThan(action!.y);
      expect(remove!.x + remove!.width, "desktop variant trash stays at the card's right edge")
        .toBeLessThanOrEqual(row!.x + row!.width - 12);
      expect(actionRemove!.x - (actionConfig!.x + actionConfig!.width), "desktop remove stays after the config fields")
        .toBeLessThanOrEqual(14);
    }
    await page.mouse.move(0, 0);
    await captureAndCompare(page, output, `settings-rules-variants-${viewport.width}x${viewport.height}.png`);
  }
});

test("captures the unauthenticated login screen at phone and desktop sizes", async ({ page }) => {
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });

  for (const viewport of [{ width: 360, height: 740 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/channels");
    await expect(page.getByRole("heading", { name: "Anmelden" })).toBeVisible();
    await expect(page.getByText("Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Mit Twitch anmelden" })).toHaveAttribute("href", "/auth/login");
    const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(dimensions.scroll, `login screen at ${viewport.width}px`).toBeLessThanOrEqual(dimensions.viewport);
    await takeScreenshot(page, { path: resolve(output, `login-screen-${viewport.width}x${viewport.height}.png`) });
  }
});

async function configureTopfiPreview(page: Page): Promise<void> {
  const previewImage = page.locator('[data-panel="topfi"] [data-topfi-preview-image]');
  await expect(previewImage).toHaveCount(1);
  await expect(previewImage).toBeEnabled();
  const firstImage = await previewImage.locator("option").nth(1).getAttribute("value");
  expect(firstImage).toBeTruthy();
  if (await previewImage.inputValue() !== firstImage) {
    await previewImage.selectOption(firstImage!);
    await page.locator("[data-page-save]").click();
    await expect(page.locator("[data-page-save]")).toBeDisabled();
  }
}

async function expectTopfiPreviewLoaded(page: Page): Promise<void> {
  const preview = page.locator("[data-scene-topfi] [data-topfi-preview-image]");
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((image) => {
    const element = image as HTMLImageElement;
    return element.complete && element.naturalWidth > 0;
  })).toBe(true);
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
  test.setTimeout(90_000);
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
  const settingsUrl = new URL(settingsPath(session), `http://localhost:${process.env.E2E_PORT ?? 22175}`).toString();
  await page.goto(settingsUrl);
  await captureSettingsState(page);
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
    await capturePage.locator('[role="tab"][data-section="connection"]').click();
    const browserSourceUrl = capturePage.locator('[data-panel="connection"] [data-connection-overlay-url]');
    await expect(browserSourceUrl).toHaveValue(/\/o\//u);
    await expect(capturePage.locator("[data-shell-status]")).toHaveText("Overlay getrennt");
    await expect(capturePage.locator("[data-topfi-status]")).toHaveText("Nicht eingerichtet");
    if (!eventLogDemoReady) {
      await seedEventLogDemoEvent(capturePage);
      eventLogDemoReady = true;
    }
    await browserSourceUrl.evaluate((input) => {
      (input as HTMLInputElement).value = "https://overlay.example/o/demo";
    });
    await capturePage.locator('[role="tab"][data-section="rules"]').click();
    await capturePage.evaluate(async () => { await document.fonts.ready; });
    const sections = await capturePage.locator("[role=tab][data-section]").evaluateAll((tabs) =>
      tabs.map((tab) => ({ key: tab.getAttribute("data-section"), label: tab.textContent?.trim() ?? "" }))
        .filter((item): item is { key: string; label: string } => item.key !== null));

    for (const section of sections.filter((item) =>
      item.key !== "alerts" && item.key !== "scene" && item.key !== "event-log")) {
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
      if (section.key === "topfi") {
        await configureTopfiPreview(capturePage);
      }
      await capturePage.mouse.move(0, 0);
      await capturePage.mouse.move(0, 0);
      await captureAndCompare(capturePage, output, `settings-${section.key}-${viewport.width}x${viewport.height}.png`);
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
    await captureAndCompare(capturePage, output, `settings-event-log-list-${viewport.width}x${viewport.height}.png`);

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
    await captureAndCompare(capturePage, output, `settings-event-log-detail-${viewport.width}x${viewport.height}.png`);

    await capturePage.locator('[role=tab][data-section="alerts"]').click();
    await expect(capturePage.locator('[role=tab][data-section="alerts"]')).toHaveAttribute("aria-selected", "true");
    await expect(capturePage.locator('[role=tab][data-section][aria-selected="true"]')).toHaveCount(1);
    await capturePage.waitForTimeout(200);
    const raidTile = capturePage.locator("[data-alert-list] .alert-tile").filter({
      has: capturePage.getByRole("button", { name: "Raid öffnen" })
    });
    await expect(raidTile).toBeVisible();
    const topfiTile = capturePage.locator("[data-topfi-tile]");
    await expect(topfiTile).toBeVisible();
    await expect(topfiTile.locator(".alert-tile-name")).toHaveText("Topfi");
    await expect(topfiTile.locator(".topfi-tile-tagline")).toHaveText("Feste Box · in der Szene platzierbar");
    await expect(topfiTile.locator("[data-topfi-preview-image]")).toBeVisible();
    await topfiTile.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(topfiTile).toBeInViewport();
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
    await expectAsideAndTileContentUnclipped(capturePage, viewport.width);
    await capturePage.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await capturePage.mouse.move(0, 0);
    await captureAndCompare(capturePage, output, `settings-alerts-overview-${viewport.width}x${viewport.height}.png`);

    const sceneView = capturePage.locator('[role="tab"][data-section="scene"]');
    await expect(sceneView).toHaveCount(1);
    await sceneView.click();
    await expect(capturePage.locator("[data-scene-stage]")).toBeVisible();
    await capturePage.waitForTimeout(200);
    await expect(capturePage.locator("[data-scene-alert]").first()).toBeVisible();
    await expect(capturePage.locator("[data-scene-topfi]")).toBeVisible();
    await capturePage.locator('[data-target-id="topfi"]').click();
    await expectTopfiPreviewLoaded(capturePage);
    await capturePage.locator(".scene-list-scroll").evaluate((element) => { element.scrollTop = 0; });
    const sceneDimensions = await capturePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(sceneDimensions.scroll, `scene view at ${viewport.width}px`).toBeLessThanOrEqual(sceneDimensions.viewport);
    await expectSceneContentUnclipped(capturePage, viewport.width);
    await capturePage.mouse.move(0, 0);
    await captureAndCompare(capturePage, output, `settings-scene-${viewport.width}x${viewport.height}.png`);
    if (viewport.width === 1440) {
      await captureFocusedHiddenScene(capturePage, output, "settings-scene-focus-hidden-1440x900.png");
    }
    await capturePage.locator('[role="tab"][data-section="alerts"]').click();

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
    await captureAndCompare(capturePage, output, `settings-alerts-editor-raid-${viewport.width}x${viewport.height}.png`, "clean");
    await expectCompositionWarningHasItsOwnRow(capturePage, viewport.width);
    await expectEditorContentUnclipped(capturePage, viewport.width);
    const frameSettings = capturePage.locator("[data-frame-settings] summary");
    await expect(frameSettings).toHaveCount(1);
    const stableCanvas = await capturePage.locator(".canvas-frame").boundingBox();
    await frameSettings.click();
    await capturePage.locator("[data-frame-preset]").selectOption("banner");
    await expect(capturePage.locator("[data-canvas-dimensions]")).toContainText("Rahmen 800 × 200");
    const framedCanvas = await capturePage.locator(".canvas-frame").boundingBox();
    expect(framedCanvas?.x).toBeCloseTo(stableCanvas!.x, 0);
    expect(framedCanvas?.y).toBeCloseTo(stableCanvas!.y, 0);
    expect(framedCanvas?.width).toBeCloseTo(stableCanvas!.width, 0);
    expect(framedCanvas?.height).toBeCloseTo(stableCanvas!.height, 0);
    await expectEditorContentUnclipped(capturePage, viewport.width);
    await capturePage.mouse.move(0, 0);
    await captureAndCompare(capturePage, output, `settings-alerts-editor-frame-${viewport.width}x${viewport.height}.png`, "dirty");
    await capturePage.close();
  }
});

test("captures mobile settings and editor layouts", async ({ page }) => {
  test.setTimeout(90_000);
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
  const settingsUrl = new URL(settingsPath(session), `http://localhost:${process.env.E2E_PORT ?? 22175}`).toString();
  await page.goto(settingsUrl);
  await captureSettingsState(page);
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });
  const phonePage = await page.context().newPage();
  await phonePage.setViewportSize({ width: 360, height: 740 });
  await phonePage.goto(settingsUrl);
  await seedEventLogDemoEvent(phonePage);
  await expect(phonePage.locator("[data-current-section]")).toHaveText("Regeln");
  await phonePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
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
  await captureAndCompare(phonePage, output, "settings-rules-360x740.png");

  await phonePage.locator('[role=tab][data-section="connection"]').click();
  await expect(phonePage.locator('[data-panel="connection"]')).toBeVisible();
  const connectionWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(connectionWidth.scroll).toBeLessThanOrEqual(connectionWidth.viewport);
  await phonePage.mouse.move(0, 0);
  await captureAndCompare(phonePage, output, "settings-connection-360x740.png");

  await phonePage.locator('[role=tab][data-section="event-log"]').click();
  await expect(phonePage.locator('[data-panel="event-log"]')).toBeVisible();
  await phonePage.locator("[data-log-type]").selectOption("channel.raid");
  await phonePage.locator("[data-log-origin]").selectOption("test");
  await phonePage.locator("[data-log-user]").fill("Mara");
  await phonePage.locator("[data-log-user]").press("Tab");
  await expect(phonePage.locator("[data-event-log-list] .event-log-row").first()).toBeVisible();
  const eventLogWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(eventLogWidth.scroll).toBeLessThanOrEqual(eventLogWidth.viewport);
  await phonePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
  await phonePage.mouse.move(0, 0);
  await captureAndCompare(phonePage, output, "settings-event-log-list-360x740.png");

  await phonePage.locator('[role=tab][data-section="topfi"]').click();
  await expect(phonePage.locator('[data-panel="topfi"]')).toBeVisible();
  await configureTopfiPreview(phonePage);

  await phonePage.locator('[role=tab][data-section="alerts"]').click();
  await expect(phonePage.locator('[role=tab][data-section="alerts"]')).toHaveAttribute("aria-selected", "true");
  const phoneTopfiTile = phonePage.locator("[data-topfi-tile]");
  await expect(phoneTopfiTile).toBeVisible();
  await expect(phoneTopfiTile.locator(".alert-tile-name")).toHaveText("Topfi");
  await phoneTopfiTile.scrollIntoViewIfNeeded();
  await expect(phoneTopfiTile.locator("[data-topfi-preview-image]")).toBeVisible();
  const overviewWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(overviewWidth.scroll).toBeLessThanOrEqual(overviewWidth.viewport);
  await phonePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
  await phonePage.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await phonePage.mouse.move(0, 0);
  await captureAndCompare(phonePage, output, "settings-alerts-overview-360x740.png");
  const phoneSceneView = phonePage.locator('[role="tab"][data-section="scene"]');
  await expect(phoneSceneView).toHaveCount(1);
  await phoneSceneView.click();
  await expect(phonePage.locator("[data-scene-stage]")).toBeVisible();
  await expect(phonePage.locator("[data-scene-alert]").first()).toBeVisible();
  await expect(phonePage.locator("[data-scene-topfi]")).toBeVisible();
  await phonePage.locator('[data-target-id="topfi"]').click();
  await expectTopfiPreviewLoaded(phonePage);
  await phonePage.locator(".scene-list-scroll").evaluate((element) => { element.scrollTop = 0; });
  const phoneSceneWidth = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(phoneSceneWidth.scroll).toBeLessThanOrEqual(phoneSceneWidth.viewport);
  await expectSceneContentUnclipped(phonePage, 360);
  await phonePage.locator("[data-scene-stage]").evaluate((stage) => stage.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  await phonePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
  await phonePage.mouse.move(0, 0);
  await captureAndCompare(phonePage, output, "settings-scene-360x740.png");
  await captureFocusedHiddenScene(phonePage, output, "settings-scene-focus-hidden-360x740.png");
  await phonePage.locator('[role="tab"][data-section="alerts"]').click();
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
  const phoneFrameSettings = phonePage.locator("[data-frame-settings] summary");
  await expect(phoneFrameSettings).toHaveCount(1);
  const stablePhoneCanvas = await phonePage.locator(".canvas-frame").boundingBox();
  await phoneFrameSettings.click();
  await phonePage.locator("[data-frame-preset]").selectOption("banner");
  await expect(phonePage.locator("[data-canvas-dimensions]")).toContainText("Rahmen 800 × 200");
  const framedPhoneCanvas = await phonePage.locator(".canvas-frame").boundingBox();
  expect(framedPhoneCanvas?.x).toBeCloseTo(stablePhoneCanvas!.x, 0);
  expect(framedPhoneCanvas?.y).toBeCloseTo(stablePhoneCanvas!.y, 0);
  expect(framedPhoneCanvas?.width).toBeCloseTo(stablePhoneCanvas!.width, 0);
  expect(framedPhoneCanvas?.height).toBeCloseTo(stablePhoneCanvas!.height, 0);
  await expectEditorContentUnclipped(phonePage, 360, false);
  await phonePage.locator("[data-frame-settings]").evaluate((details) => { (details as HTMLDetailsElement).open = false; });
  await phonePage.locator(".canvas-frame").scrollIntoViewIfNeeded();
  await phonePage.evaluate(() => { const toast = document.querySelector<HTMLElement>("[data-toast]"); if (toast) toast.hidden = true; });
  await phonePage.mouse.move(0, 0);
  await captureAndCompare(phonePage, output, "settings-alerts-editor-frame-360x740.png", "dirty");
  const phoneDimensions = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(phoneDimensions.scroll, "phone editor does not create horizontal page overflow").toBeLessThanOrEqual(phoneDimensions.viewport);
  await phonePage.mouse.move(0, 0);
  await captureAndCompare(phonePage, output, "settings-alerts-editor-raid-360x740.png", "dirty");
  await phonePage.close();
});
