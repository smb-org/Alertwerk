// Änderungen: löschen, im Verlauf finden, prüfen, zurückholen. Ohne Ton und Video.
import type { Locator, Page } from "@playwright/test";
import { openLine, openView } from "./navigation";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";

const name = "Zurückholen-Probe";
const used = "Probe-Alert gelöscht";
const stand = "Probe-Alert Ersatz";

async function signIn(page: Page): Promise<void> {
  const port = process.env.E2E_PORT ?? 22175;
  const response = await page.context().request.post("/__test/session", { headers: { origin: `http://localhost:${port}` } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: `https://localhost:${port}`, secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(body) as E2ESession));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
}

const ruleNames = (page: Page): Promise<string[]> => page.evaluate(async () =>
  (await (await fetch("/api/c/4567/rules")).json() as { rules: Array<{ name: string }> }).rules.map((rule) => rule.name));

test.afterEach(async ({ page }) => {
  await page.evaluate(async (names) => {
    type Item = { id: number; name: string; record_id: string; revision: number };
    for (const path of ["rules", "alerts"]) {
      const body = await (await fetch(`/api/c/4567/${path}`)).json() as Record<string, Item[]>;
      for (const item of body[path]!.filter((entry) => names.includes(entry.name))) {
        await fetch(`/api/c/4567/${path}/${String(item.id)}`, { method: "DELETE", headers: { "content-type": "application/json" },
          body: JSON.stringify({ expected_revision: item.revision, expected_record_id: item.record_id }) });
      }
    }
  }, [name, used, stand]);
});

/** Nur mit der Tabulatortaste dorthin, so weit ein Mensch es auch täte. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 150; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

const createRule = (page: Page, alertId: number | null): Promise<number> => page.evaluate(async ([ruleName, alert]) =>
  (await fetch("/api/c/4567/rules", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ event_type: "channel.raid", name: ruleName, enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
      choices: [{ weight_pct: 100, actions: [alert === null ? { type: "ignore", count_as: null } : { type: "alert", alert_id: alert }] }],
      expected_revision: 0 })
  })).status, [name, alertId] as const);

const deleteRule = (page: Page): Promise<void> => page.evaluate(async (ruleName) => {
  const { rules } = await (await fetch("/api/c/4567/rules")).json() as
    { rules: Array<{ id: number; name: string; record_id: string; revision: number }> };
  const rule = rules.find((item) => item.name === ruleName)!;
  await fetch(`/api/c/4567/rules/${String(rule.id)}`, { method: "DELETE", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id }) });
}, name);

test("a deleted rule is found under changes, checked and brought back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => { void dialog.accept(); });
  // Topfi ist lokal nicht eingerichtet, sein Status antwortet deshalb immer mit 503.
  page.on("response", (response) => {
    if (response.status() >= 400 && !response.url().endsWith("/topfi/status")) errors.push(`${response.status()} ${response.url()}`);
  });
  await signIn(page);
  const status = await page.evaluate(async (ruleName) => (await fetch("/api/c/4567/rules", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ event_type: "channel.raid", name: ruleName, enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }], expected_revision: 0 })
  })).status, name);
  expect(status).toBe(201);
  await page.reload();
  await openLine(page);
  await page.getByLabel(`Aktionen für „${name}“`).click();
  await page.getByRole("button", { name: "Regel löschen" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Regel gelöscht.");
  await expect(page.locator("[data-toast]").getByRole("button", { name: "Rückgängig" })).toBeVisible();
  expect(await ruleNames(page)).not.toContain(name);

  await page.locator('.rail [data-place="changes"]').click();
  const row = page.locator(".cl-row", { hasText: `Regel „${name}“ gelöscht` });
  await row.getByRole("checkbox").check();
  await page.getByRole("button", { name: "1 prüfen" }).click();
  const check = page.getByRole("complementary", { name: "Zurückholen prüfen" });
  await expect(check.locator(".cl-count.is-full strong")).toHaveText("1");
  await check.getByRole("button", { name: "1 zurückholen" }).click();
  await expect(page.locator("[data-toast]")).toContainText("1 Element zurückgeholt");
  expect(await ruleNames(page)).toContain(name);
  await expect(page.locator(".cl-row", { hasText: `Regel „${name}“ zurückgeholt` }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("changes are filtered on the server by name, person and period", async ({ page }) => {
  await signIn(page);
  expect(await createRule(page, 1)).toBe(201);
  await deleteRule(page);
  await openView(page, "changes");
  const rows = page.locator(".cl-row");
  const status = page.locator(".cl-status > :first-child");
  await page.getByRole("searchbox", { name: "Name suchen" }).fill(name.toLocaleUpperCase("de"));
  await expect(status).toHaveText(/^\d+ Treffer$/u);
  await expect(rows.first()).toContainText(name);
  // Die Personen kommen vom Server, auch wenn gerade nichts passt.
  await page.getByRole("searchbox", { name: "Name suchen" }).fill("gibt-es-nicht");
  await expect(page.getByText("Keine passenden Änderungen.")).toBeVisible();
  await expect(status).toHaveText("0 Treffer");
  expect(await page.getByRole("combobox", { name: "Person" }).locator("option").count()).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(rows.first()).toBeVisible();
  await page.getByRole("combobox", { name: "Person" }).selectOption({ index: 1 });
  await page.getByRole("combobox", { name: "Zeitraum" }).selectOption("day");
  await expect(status).toHaveText(/^\d+ Treffer$/u);
});

test("changes fit a phone without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(page.locator('.rail [data-place="changes"]')).toBeHidden();
  await page.getByRole("button", { name: "Änderungen", exact: true }).click();
  await expect(page.locator(".cl-head")).toBeVisible();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  const first = page.locator(".cl-row .cl-text").first();
  if (await first.count()) {
    await first.click();
    await expect(page.getByRole("button", { name: "Zurück", exact: true })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Zurück", exact: true }).click();
    await expect(first).toBeFocused();
  }
});

test("the whole way back works with the keyboard and keeps the focus somewhere useful", async ({ page }) => {
  page.on("dialog", (dialog) => { void dialog.accept(); });
  await signIn(page);
  expect(await createRule(page, null)).toBe(201);
  await deleteRule(page);
  await page.goto(page.url().split("#")[0] + "#changes");
  const row = page.locator(".cl-row", { hasText: `Regel „${name}“ gelöscht` }).first();
  const text = row.locator(".cl-text");
  await tabTo(page, text);
  await page.keyboard.press("Enter");
  const side = page.locator(".cl-side");
  await expect(side.getByRole("heading", { name: `Regel „${name}“ gelöscht` })).toBeFocused();

  await row.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  const check = page.getByRole("button", { name: "1 prüfen" });
  await tabTo(page, check);
  await page.keyboard.press("Enter");
  await expect(side.getByRole("heading", { name: "Zurückholen prüfen" })).toBeFocused();
  await tabTo(page, side.getByRole("button", { name: "Abbrechen" }));
  await page.keyboard.press("Enter");
  await expect(check).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(side.locator(".cl-count.is-full strong")).toHaveText("1");
  await tabTo(page, side.getByRole("button", { name: "1 zurückholen" }));
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-toast]")).toContainText("1 Element zurückgeholt");
  await expect(page.locator(".cl .cl-text:focus")).toHaveCount(1);
  expect(await ruleNames(page)).toContain(name);
});

/** Die Raid-Regeln in ihrer Reihenfolge, ohne das, was jedes Schreiben neu vergibt. */
const raidRules = (page: Page): Promise<unknown[]> => page.evaluate(async () => {
  const { rules } = await (await fetch("/api/c/4567/rules?event_type=channel.raid")).json() as
    { rules: Array<Record<string, unknown>> };
  return rules.map((rule) => ({ ...rule, id: 0, revision: 0, updated_at: 0 }));
});

test("a rule is deleted at once, and „Rückgängig“ by keyboard restores its place and content", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await signIn(page);
  expect(await createRule(page, null)).toBe(201);
  // Eine zweite Regel dahinter, damit die gelöschte nicht am Ende steht.
  expect(await page.evaluate(async (ruleName) => (await fetch("/api/c/4567/rules", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ event_type: "channel.raid", name: ruleName, enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }], expected_revision: 0 })
  })).status, stand)).toBe(201);
  const before = await raidRules(page);
  await page.reload();
  await openLine(page);
  await page.getByLabel(`Aktionen für „${name}“`).click();
  await page.getByRole("button", { name: "Regel löschen" }).focus();
  await page.keyboard.press("Enter");
  const undo = page.locator("[data-toast]").getByRole("button", { name: "Rückgängig" });
  await expect(undo).toBeVisible();
  await tabTo(page, undo);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-toast]")).toContainText("1 Element zurückgeholt");
  expect(await raidRules(page)).toEqual(before);
  expect(dialogs).toEqual([]);
});

test("an alert deleted with „Umstellen und löschen“ comes back into its rule", async ({ page }) => {
  page.on("dialog", (dialog) => { void dialog.accept(); });
  await signIn(page);
  const ids = await page.evaluate(async (names) => {
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as { alerts: Array<{ doc: unknown }> };
    const made: number[] = [];
    for (const item of names) {
      const response = await fetch("/api/c/4567/alerts", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: item, doc: alerts[0]!.doc, expected_revision: 0 }) });
      made.push(((await response.json()) as { id: number }).id);
    }
    return made;
  }, [used, stand]);
  expect(await createRule(page, ids[0]!)).toBe(201);
  const ruleAlert = () => page.evaluate(async (ruleName) => {
    const { rules } = await (await fetch("/api/c/4567/rules")).json() as
      { rules: Array<{ name: string; choices: Array<{ actions: Array<{ alert_id?: number }> }> }> };
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as { alerts: Array<{ id: number; name: string }> };
    const id = rules.find((item) => item.name === ruleName)?.choices[0]?.actions[0]?.alert_id;
    return alerts.find((item) => item.id === id)?.name ?? null;
  }, name);

  await page.goto(page.url().split("#")[0] + "#alerts");
  await page.reload();
  await page.getByRole("button", { name: `${used} löschen` }).click();
  const dialog = page.locator("[data-alert-delete-dialog]");
  await dialog.locator(".alert-delete-all select").selectOption({ label: stand });
  await dialog.locator("[data-alert-delete-confirm]").click();
  await expect(page.locator("[data-toast]")).toContainText("gelöscht");
  expect(await ruleAlert()).toBe(stand);

  await page.locator('.rail [data-place="changes"]').click();
  await page.locator(".cl-row", { hasText: "1 Alert gelöscht, 1 Regel angepasst" }).first().getByRole("button", { name: /^Zurückholen/u }).click();
  // Seither hat niemand etwas geändert, deshalb braucht es keine Prüfansicht.
  await expect(page.locator("[data-toast]")).toContainText("2 Elemente zurückgeholt");
  expect(await ruleAlert()).toBe(used);
});

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`a removed manager stands under changes with who removed them at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    page.on("dialog", (dialog) => { void dialog.accept(); });
    await signIn(page);
    const port = process.env.E2E_PORT ?? 22175;
    const added = await page.context().request.post("/__test/session?manager=1",
      { headers: { origin: `http://localhost:${port}` } });
    expect(added.ok()).toBeTruthy();
    const base = page.url().split("#")[0]!;
    await page.goto(`${base}#kanal/team`);
    // Die Seite hat die Mitglieder womöglich schon vorher geladen.
    await page.reload();
    // Der Kanal ist für beide Größen derselbe, ein Eintrag aus dem anderen Fall zählt nicht.
    const newest = async (): Promise<number> => {
      const response = await page.context().request.get("/api/c/4567/changes?kind=member&limit=1");
      expect(response.ok()).toBeTruthy();
      return (await response.json() as { entries: Array<{ seq: number }> }).entries[0]?.seq ?? 0;
    };
    const before = await newest();
    await page.locator(".member-row", { hasText: "@e2e_manager" }).getByRole("button", { name: "Entfernen" }).click();
    await expect(page.locator("[data-manager-state]")).toHaveText("Manager entfernt.");
    expect(await newest()).toBeGreaterThan(before);

    await page.goto(`${base}#changes`);
    const row = page.locator(".cl-row", { hasText: "Manager „e2e_manager“ entfernt" }).first();
    await expect(row).toContainText("e2e_channel");
    await expect(row).toContainText("Protokoll");
    await expect(row.getByRole("checkbox")).toHaveCount(0);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await row.locator(".cl-text").click();
    const side = page.getByRole("complementary", { name: "Eintrag" });
    await expect(side).toContainText("Rollen lassen sich hier nicht zurückholen.");
    await expect(side).toContainText("e2e_channel");
    await expect(side.getByRole("button", { name: /Zurück(holen|setzen)/u })).toHaveCount(0);
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
}
