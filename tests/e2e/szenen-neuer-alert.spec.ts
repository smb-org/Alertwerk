import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Locator, Page, WebSocket } from "@playwright/test";
import { testFixture } from "../../src/fixtures";
import { expect, test } from "./fixtures";
import { api } from "./api";
import { focusByTab } from "./keyboard";
import { layoutOf } from "./layout";
import { openScene } from "./navigation";
import { saveScene } from "./scene-controls";
import { openSettingsPage } from "./session";

interface StoredAlert { id: number; record_id: string; name: string; revision: number; places: Array<{ overlay: string; on: boolean }> }
interface RuleAction { type?: string; alert_id?: number }
interface StoredRule {
  id: number; record_id: string; revision: number; event_type: string | null; position: number; is_fallback: boolean;
  always_actions?: RuleAction[]; choices?: Array<{ actions?: RuleAction[] }>;
}

async function openReal(page: Page): Promise<void> {
  await openSettingsPage(page);
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await page.evaluate(async () => { await document.fonts.ready; });
}

const addButton = (page: Page) => page.locator("[data-scene-add]").filter({ visible: true });
const dialog = (page: Page) => page.getByRole("dialog");
const alertKind = (page: Page) => dialog(page).locator('[data-add-kind="alert"]');
const alertRow = (page: Page, id: number) => page.locator(`.scene-list-row[data-target-id="${String(id)}"]`);
const alertsOf = async (page: Page) => (await api<{ alerts: StoredAlert[] }>(page, "GET", "/alerts")).alerts;
const rulesOf = async (page: Page) => (await api<{ rules: StoredRule[] }>(page, "GET", "/rules")).rules;
const referencesAlert = (rule: StoredRule, id: number): boolean =>
  [...(rule.always_actions ?? []), ...(rule.choices ?? []).flatMap(({ actions }) => actions ?? [])]
    .some((action) => action.type === "alert" && action.alert_id === id);

async function openNewAlertForm(page: Page): Promise<void> {
  await addButton(page).click();
  if ((page.viewportSize()?.width ?? 0) < 900) await dialog(page).getByRole("button", { name: "Neu anlegen" }).click();
  await alertKind(page).click();
  await expect(dialog(page).getByRole("heading", { name: "Neuer Alert" })).toBeVisible();
  await expect(dialog(page).getByLabel("Name")).toBeFocused();
}

async function capture(page: Page, name: string, area?: Locator): Promise<void> {
  const directory = process.env.SHOT_DIR ?? "test-results";
  await mkdir(directory, { recursive: true });
  const path = join(directory, `neuer-alert-${name}.png`);
  if (!area) {
    await page.screenshot({ path, animations: "disabled" });
    return;
  }
  await area.scrollIntoViewIfNeeded();
  const bounds = await area.boundingBox();
  expect(bounds).not.toBeNull();
  await page.screenshot({ path, animations: "disabled", clip: {
    x: Math.max(0, bounds!.x), y: Math.max(0, bounds!.y), width: Math.ceil(bounds!.width), height: Math.ceil(bounds!.height)
  } });
}

async function removeCreated(page: Page, before: readonly StoredAlert[]): Promise<void> {
  const created = (await alertsOf(page)).filter(({ record_id }) => before.every((old) => old.record_id !== record_id));
  if (created.length === 0) return;
  await expect.poll(async () => {
    const active = await Promise.all(["queued", "playing"].map((status) =>
      api<{ events: unknown[] }>(page, "GET", `/events?status=${status}&limit=20`)));
    return active.reduce((count, result) => count + result.events.length, 0);
  }, { timeout: 150_000, intervals: [1_000] }).toBe(0);
  for (const rule of await rulesOf(page)) {
    if (!created.some(({ id }) => referencesAlert(rule, id))) continue;
    await api(page, "DELETE", `/rules/${String(rule.id)}`, { expected_revision: rule.revision, expected_record_id: rule.record_id });
  }
  for (const alert of created) {
    await api(page, "DELETE", `/alerts/${String(alert.id)}`, { expected_revision: alert.revision, expected_record_id: alert.record_id });
  }
}

async function mainOverlay(context: BrowserContext, page: Page): Promise<{ page: Page; alerts: string[]; sockets: WebSocket[] }> {
  const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
  const overlay = await context.newPage();
  const alerts: string[] = [];
  const sockets: WebSocket[] = [];
  overlay.on("websocket", (socket) => {
    sockets.push(socket);
    socket.on("framereceived", ({ payload }) => {
      const text = String(payload);
      if (text.startsWith('{"t":"alert"')) alerts.push(text);
    });
  });
  const response = await overlay.goto(links.overlay);
  expect(response?.status()).toBe(200);
  await expect.poll(() => sockets.length).toBe(1);
  return { page: overlay, alerts, sockets };
}

async function sendRaid(page: Page, overlayAlerts: string[], expectedCount: number): Promise<number | null> {
  const sent = await api<{ message_id: string }>(page, "POST", "/test", {
    type: "channel.raid", fixture: testFixture("channel.raid"), run_fx: true
  });
  await expect.poll(() => overlayAlerts.length, { timeout: 20_000 }).toBe(expectedCount);
  let result: { found: boolean; seq?: number; ruleId?: number | null } | null = null;
  await expect.poll(async () => {
    result = await page.evaluate(async (messageId) => {
      const listed = await fetch("/api/c/4567/events?type=channel.raid&test=test&limit=100")
        .then((response) => response.json()) as { events: Array<{ seq: number; message_id: string }> };
      const event = listed.events.find(({ message_id }) => message_id === messageId);
      if (!event) return { found: false };
      const detail = await fetch(`/api/c/4567/events/${String(event.seq)}`).then((response) => response.json()) as {
        event?: { rule_id?: number | null };
      };
      return { found: true, seq: event.seq, ruleId: detail.event?.rule_id ?? null };
    }, sent.message_id);
    return result?.found ? "found" : null;
  }, { timeout: 20_000 }).toBe("found");
  return result!.ruleId ?? null;
}

for (const [width, height] of [[1519, 739], [1100, 739], [390, 844]] as const) {
  test(`Neuer Alert: Formular und Fehler passen bei ${String(width)} × ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openReal(page);
    await openNewAlertForm(page);
    const form = dialog(page).locator("[data-scene-new-alert]");
    await expect(form.getByRole("button", { name: "Karte" })).toHaveAttribute("aria-pressed", "true");
    await expect(form.getByLabel("Ausgelöst durch")).toHaveValue("");
    await capture(page, `leer-${String(width)}`);
    if (width < 900) {
      const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("dialog[open] button, dialog[open] input, dialog[open] select")]
        .filter((element) => element.offsetWidth > 0)
        .map((element) => element.getBoundingClientRect()).filter((rect) => rect.width < 44 || rect.height < 44));
      expect(small).toEqual([]);
    }
    expect(await layoutOf(page)).toMatchObject({ sideways: [] });
    await form.getByRole("button", { name: "Anlegen" }).click();
    await expect(form.getByRole("alert")).toHaveText("Gib einen Namen ein.");
    await capture(page, `fehler-${String(width)}`);
    expect(await layoutOf(page)).toMatchObject({ sideways: [] });
  });
}

test("Karte mit Auslöser bleibt bis zum Speichern aus, wird danach Regel und führt zurück zum Alert", async ({ page, context }) => {
  test.slow();
  await page.setViewportSize({ width: 1519, height: 739 });
  await openReal(page);
  const sceneName = (await page.locator('[data-panel-heading="scene"]').textContent())?.trim();
  expect(sceneName).toBeTruthy();
  const before = await alertsOf(page);
  let failed = false;
  let cleanupFailed = false;
  let cleanupError: unknown;
  try {
    const beforeRules = await rulesOf(page);
    const fallback = beforeRules.find((rule) => rule.event_type === "channel.raid" && rule.is_fallback);
    expect(fallback).toBeDefined();
    await openNewAlertForm(page);
    await dialog(page).getByLabel("Name").fill("Szenen Alert Karte");
    await dialog(page).getByLabel("Ausgelöst durch").selectOption("channel.raid");
    await dialog(page).getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog(page)).toHaveCount(0);

    const created = (await alertsOf(page)).find(({ name }) => name === "Szenen Alert Karte");
    expect(created).toBeDefined();
    const id = created!.id;
    expect(created!.places).toEqual([]);
    expect(await rulesOf(page)).toEqual(beforeRules);
    await expect(alertRow(page, id)).toHaveAttribute("aria-current", "true");
    await expect(alertRow(page, id)).toContainText("kommt dazu");
    await expect(page.locator("[data-scene-values]")).toContainText("Ausgelöst durch Raid, sobald gespeichert ist.");
    await expect(page.locator("[data-scene-values]")).toContainText(
      `${sceneName} ist gerade nicht in OBS geöffnet. Solange das so ist, ist der Alert nicht zu sehen.`);
    await capture(page, "regel-zeile", alertRow(page, id));
    await capture(page, "regel-rechte-spalte", page.locator("[data-scene-values]"));
    await capture(page, "szene-karte");

    const overlay = await mainOverlay(context, page);
    expect(await sendRaid(page, overlay.alerts, 1)).toBe(fallback!.id);
    expect(await alertsOf(page).then((alerts) => alerts.find(({ id: alertId }) => alertId === id)?.places)).toEqual([]);

    await page.locator(`[data-scene-open="${String(id)}"]`).click();
    const leave = page.getByRole("dialog", { name: `${sceneName} hat ungespeicherte Änderungen` });
    await expect(leave).toContainText("Speichern legt „Szenen Alert Karte“ in die Szene und legt die Regel an.");
    await expect(leave).toContainText("Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.");
    await leave.getByRole("button", { name: "Speichern" }).click();
    const returnButton = page.getByRole("button", { name: `Zurück zu ${sceneName}` });
    await expect(returnButton).toBeVisible();
    await capture(page, "zurueck-zu-szene");

    const afterSave = await alertsOf(page);
    expect(afterSave.find(({ id: alertId }) => alertId === id)?.places).toContainEqual(expect.objectContaining({ overlay: "main", on: true }));
    const rules = await rulesOf(page);
    const createdRules = rules.filter((rule) => rule.event_type === "channel.raid" && referencesAlert(rule, id));
    expect(createdRules).toHaveLength(1);
    expect(createdRules[0]).toMatchObject({ name: "Bei Raid", is_fallback: false });
    const savedFallback = rules.find((rule) => rule.event_type === "channel.raid" && rule.is_fallback)!;
    expect(createdRules[0]!.position).toBeLessThan(savedFallback.position);

    await returnButton.click();
    await expect(page.locator('[data-panel="scene"]')).toBeVisible();
    await expect(alertRow(page, id)).toHaveAttribute("aria-current", "true");
    expect(await sendRaid(page, overlay.alerts, 2)).toBe(createdRules[0]!.id);

    await openNewAlertForm(page);
    await dialog(page).getByLabel("Name").fill("Regel zurückgenommen");
    await dialog(page).getByLabel("Ausgelöst durch").selectOption("channel.follow");
    await dialog(page).getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog(page)).toHaveCount(0);
    const removedTrigger = (await alertsOf(page)).find(({ name }) => name === "Regel zurückgenommen")!;
    await page.locator("[data-scene-rule-remove]").click();
    await expect(page.locator("[data-scene-values]")).not.toContainText("Ausgelöst durch Follow");
    await saveScene(page);
    expect((await rulesOf(page)).some((rule) => referencesAlert(rule, removedTrigger.id))).toBe(false);
    expect((await alertsOf(page)).find(({ id: alertId }) => alertId === removedTrigger.id)?.places)
      .toContainEqual(expect.objectContaining({ overlay: "main", on: true }));

    await openNewAlertForm(page);
    await dialog(page).getByLabel("Name").fill("Verworfener Szenen Alert");
    await dialog(page).getByLabel("Ausgelöst durch").selectOption("channel.follow");
    await dialog(page).getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog(page)).toHaveCount(0);
    const discarded = (await alertsOf(page)).find(({ name }) => name === "Verworfener Szenen Alert")!;
    await page.locator("[data-page-discard]").click();
    await expect(page.locator("[data-toast]")).toContainText("„Verworfener Szenen Alert“ bleibt unter „Alerts“, ohne Auslöser.");
    expect((await alertsOf(page)).find(({ id: alertId }) => alertId === discarded.id)?.places).toEqual([]);
    expect((await rulesOf(page)).some((rule) => referencesAlert(rule, discarded.id))).toBe(false);
    await openNewAlertForm(page);
    await dialog(page).getByLabel("Name").fill("Szenen Alert Banner");
    await dialog(page).getByRole("button", { name: "Banner" }).click();
    await dialog(page).getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await capture(page, "szene-banner");
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try { await removeCreated(page, before); }
    catch (error) {
      if (failed) console.error("Aufräumen fehlgeschlagen.", error);
      else { cleanupFailed = true; cleanupError = error; }
    }
  }
  if (cleanupFailed) throw cleanupError;
});

test("mit Tasten: Auge aus speichert keine Regel; Auge an legt genau eine an", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openReal(page);
  const before = await alertsOf(page);
  const beforeRules = await rulesOf(page);
  let failed = false;
  let cleanupFailed = false;
  let cleanupError: unknown;
  try {
    await focusByTab(page, addButton(page));
    await page.keyboard.press("Enter");
    const addWindow = dialog(page);
    const alertEntry = alertKind(page);
    await focusByTab(page, alertEntry);
    await page.keyboard.press("Enter");
    const form = addWindow.locator("[data-scene-new-alert]");
    const name = form.getByLabel("Name");
    await expect(name).toBeFocused();
    await page.keyboard.type("Szenen Alert Auge");
    const trigger = form.getByLabel("Ausgelöst durch");
    await focusByTab(page, trigger);
    await page.keyboard.press("ArrowDown");
    await expect(trigger).toHaveValue("channel.raid");
    const create = form.getByRole("button", { name: "Anlegen" });
    await focusByTab(page, create);
    await page.keyboard.press("Enter");
    await expect(addWindow).toHaveCount(0);

    const created = (await alertsOf(page)).find(({ name: alertName }) => alertName === "Szenen Alert Auge");
    expect(created).toBeDefined();
    const row = alertRow(page, created!.id);
    await expect(row).toHaveAttribute("aria-current", "true");
    await focusByTab(page, row);
    await page.keyboard.press("Space");
    await expect(row).toHaveAttribute("data-state", "off");
    await focusByTab(page, page.locator("[data-page-save]"));
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-page-save]")).toBeHidden();
    expect((await alertsOf(page)).find(({ id }) => id === created!.id)?.places)
      .toContainEqual(expect.objectContaining({ overlay: "main", on: false }));
    expect(await rulesOf(page)).toEqual(beforeRules);

    await focusByTab(page, row);
    await page.keyboard.press("Space");
    await expect(row).not.toHaveAttribute("data-state");
    await focusByTab(page, page.locator("[data-page-save]"));
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-page-save]")).toBeHidden();
    const createdRules = (await rulesOf(page)).filter((rule) => referencesAlert(rule, created!.id));
    expect(createdRules).toHaveLength(1);
    expect(createdRules[0]).toMatchObject({ event_type: "channel.raid", name: "Bei Raid" });
    expect((await alertsOf(page)).find(({ id }) => id === created!.id)?.places)
      .toContainEqual(expect.objectContaining({ overlay: "main", on: true }));
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try { await removeCreated(page, before); }
    catch (error) {
      if (failed) console.error("Aufräumen fehlgeschlagen.", error);
      else { cleanupFailed = true; cleanupError = error; }
    }
  }
  if (cleanupFailed) throw cleanupError;
});

test("Name vergeben bleibt am Feld und meldet den vorhandenen Alert", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openReal(page);
  const before = await alertsOf(page);
  let failed = false;
  let cleanupFailed = false;
  let cleanupError: unknown;
  try {
    const name = "Doppelter Szenen Alert";
    await openNewAlertForm(page);
    await dialog(page).getByLabel("Name").fill(name);
    await dialog(page).getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog(page)).toHaveCount(0);

    await openNewAlertForm(page);
    await dialog(page).getByLabel("Name").fill(name);
    let attempts = 0;
    const countAttempt = (request: import("@playwright/test").Request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/alerts")) attempts += 1;
    };
    page.on("request", countAttempt);
    await dialog(page).getByRole("button", { name: "Anlegen" }).click();
    const form = dialog(page).locator("[data-scene-new-alert]");
    await expect(form.getByLabel("Name")).toHaveValue(name);
    await expect(form.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByRole("alert")).toContainText("Ein Alert mit diesem Namen existiert bereits.");
    await expect(form.getByLabel("Name")).toBeFocused();
    await form.getByRole("button", { name: "Anlegen" }).click();
    await expect.poll(() => attempts).toBe(2);
    await expect(form.getByRole("alert")).toContainText("Ein Alert mit diesem Namen existiert bereits.");
    page.off("request", countAttempt);
    await capture(page, "name-vergeben");
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try { await removeCreated(page, before); }
    catch (error) {
      if (failed) console.error("Aufräumen fehlgeschlagen.", error);
      else { cleanupFailed = true; cleanupError = error; }
    }
  }
  if (cleanupFailed) throw cleanupError;
});

test("Zehn ausstehende Auslöser sperren die Auswahl; einen Alert ohne Auslöser kann ich weiter anlegen", async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1519, height: 739 });
  await openReal(page);
  const before = await alertsOf(page);
  let failed = false;
  let cleanupFailed = false;
  let cleanupError: unknown;
  try {
    const used = new Set<string>();
    for (let index = 0; index < 10; index += 1) {
      await openNewAlertForm(page);
      const trigger = dialog(page).getByLabel("Ausgelöst durch");
      const available = await trigger.locator("option").evaluateAll((options) => options
        .filter((option) => {
          const item = option as HTMLOptionElement;
          return item.value !== "" && !item.disabled;
        })
        .map((option) => (option as HTMLOptionElement).value));
      const eventType = available.find((value) => !used.has(value));
      expect(eventType).toBeDefined();
      used.add(eventType!);
      const name = `Auslöser Grenze ${String(index + 1)}`;
      await dialog(page).getByLabel("Name").fill(name);
      await trigger.selectOption(eventType!);
      await dialog(page).getByRole("button", { name: "Anlegen" }).click();
      await expect(dialog(page)).toHaveCount(0);
      if (index === 0) {
        const created = (await alertsOf(page)).find((alert) => alert.name === name)!;
        const row = alertRow(page, created.id);
        await focusByTab(page, row);
        await page.keyboard.press("Space");
        await expect(row).toHaveAttribute("data-state", "off");
      }
    }

    await openNewAlertForm(page);
    const form = dialog(page).locator("[data-scene-new-alert]");
    const trigger = form.getByLabel("Ausgelöst durch");
    await expect(trigger).toHaveValue("");
    await expect(trigger.locator("option").evaluateAll((options) => options
      .filter((option) => (option as HTMLOptionElement).value !== "")
      .every((option) => (option as HTMLOptionElement).disabled))).resolves.toBe(true);
    await expect(form.getByRole("status")).toContainText("Mit einem „Speichern“ gehen höchstens 10 neue Auslöser.");
    await form.getByLabel("Name").fill("Alert ohne elften Auslöser");
    await form.getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog(page)).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      const back = dialog(page).getByRole("button", { name: "Zurück" });
      if (await back.isVisible()) await back.click();
      const discard = page.locator("[data-page-discard]");
      if (await discard.isVisible()) {
        await discard.click();
        await expect(discard).toBeHidden();
      }
      await removeCreated(page, before);
    } catch (error) {
      if (failed) console.error("Aufräumen fehlgeschlagen.", error);
      else { cleanupFailed = true; cleanupError = error; }
    }
  }
  if (cleanupFailed) throw cleanupError;
});
