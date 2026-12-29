import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { createStandardAlertDocument } from "../../src/composition-presets";
import type { AlertDocument, Rule } from "../../src/shared/types";
import { expect, test } from "./fixtures";
import { openLine, openView } from "./navigation";
import { recordWebm } from "./recorded-video";
import {
  call,
  createAlert,
  findEvent,
  finishedOk,
  openOverlay,
  playedOnce,
  registerZuschnittHooks,
  shown,
  uniqueName,
  uploadMedia,
  videoAlertDoc,
  videoLayerOf
} from "./zuschnitt-helpers";

/* „Video je Person“ im Browser. Twitch ist nur nachgestellt: Die Namensabfrage beantwortet die Spec selbst. */

const people: Record<string, { user_id: string; login: string; display_name: string }> = {
  person_a: { user_id: "1001", login: "person_a", display_name: "Person_A" },
  person_b: { user_id: "1002", login: "person_b", display_name: "Person_B" }
};

const baselines = new WeakMap<Page, Rule[]>();

// Vor den Hooks für Medien und Alerts angemeldet: Regeln müssen zuerst weg, sie verweisen auf beides.
test.afterEach(async ({ page }) => {
  const baseline = baselines.get(page);
  baselines.delete(page);
  if (!baseline || page.isClosed()) return;
  await page.evaluate(async (original) => {
    const read = async () => (await (await fetch("/api/c/4567/rules")).json() as { rules: Rule[] }).rules;
    const send = async (path: string, method: string, body: unknown) => {
      const response = await fetch(`/api/c/4567/rules${path}`, { method,
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`Rule cleanup failed: ${response.status} ${await response.text()}`);
    };
    for (const rule of await read()) {
      if (original.some((item) => item.id === rule.id)) continue;
      await send(`/${String(rule.id)}`, "DELETE",
        { expected_revision: rule.revision, expected_record_id: rule.record_id });
    }
    for (const rule of await read()) {
      const before = original.find((item) => item.id === rule.id)!;
      if (JSON.stringify(before.choices) === JSON.stringify(rule.choices)) continue;
      await send(`/${String(rule.id)}`, "PUT", { event_type: before.event_type, name: before.name,
        enabled: before.enabled, priority: before.priority, conditions: before.conditions,
        text_override: before.text_override, cooldown_s: before.cooldown_s, cooldown_scope: before.cooldown_scope,
        tts_user_text: before.tts_user_text, include_gifts: before.include_gifts,
        always_actions: before.always_actions, choices: before.choices,
        expected_revision: rule.revision, expected_record_id: rule.record_id });
    }
  }, baseline);
});

registerZuschnittHooks();

test.beforeEach(async ({ page }) => {
  baselines.set(page, await rules(page));
  await page.route("**/api/c/4567/users/lookup?**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const login = query.get("login");
    if (login === "ausfall") {
      await route.fulfill({ status: 502, json: { error: "helix_unavailable" } });
      return;
    }
    const asked = login === null ? query.get("ids")!.split(",") : [login];
    const users = Object.values(people).filter((person) => asked.includes(login === null ? person.user_id : person.login));
    await route.fulfill({ status: 200, json: { users, not_found: users.length > 0 ? [] : asked } });
  });
});

async function rules(page: Page): Promise<Rule[]> {
  return (await call<{ rules: Rule[] }>(page, "GET", "/rules")).body.rules;
}

const subRules = async (page: Page) => (await rules(page)).filter((rule) => rule.event_type === "alertwerk.sub")
  .sort((a, b) => a.position - b.position);

async function uploadVideos(page: Page, names: string[]) {
  const recorded = await recordWebm(page, 800);
  const videos: Array<{ id: number; url: string; name: string }> = [];
  for (const prefix of names) {
    const name = `${uniqueName(prefix)}.webm`;
    videos.push({ ...await uploadMedia(page, name, "video/webm", recorded.body, recorded.durationMs), name });
  }
  return videos;
}

/** Öffnet die Sub-Linie und beginnt die Regel aus der Vorlage „Persönliche Videos“. */
async function startTemplate(page: Page): Promise<void> {
  await page.reload();
  await openLine(page, "alertwerk.sub");
  await page.locator("[data-rule-template]").click();
  await page.locator('[data-template-kind="Persönliche Videos"]').click();
  await expect(page.getByLabel("Twitch-Name")).toBeVisible();
}

/** Trägt den Namen mit Enter ein und wählt im Dialog, der sich dann öffnet, das Video. */
async function addPersonWithVideo(page: Page, login: string, video: string): Promise<void> {
  await page.getByLabel("Twitch-Name").fill(login);
  await page.getByLabel("Twitch-Name").press("Enter");
  const dialog = page.locator("[data-video-picker]");
  await dialog.getByRole("checkbox", { name: video }).check();
  await expect(dialog).toContainText("1 gewählt");
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(dialog).toHaveCount(0);
}

const personRow = (page: Page, login: string) => page.locator(`[data-person="${people[login]!.user_id}"]`);

async function screenshot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: resolve(`.gstack/tmp/shots/persoenliche-videos-${name}.png`) });
}

test("vom Anlegen bis zum Overlay spielt das Video der Person, für alle anderen „Sonst“", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const [standard, forA, forB] = await uploadVideos(page, ["e2e-jubel", "e2e-person-a", "e2e-person-b"]);
  const personalAlert = await createAlert(page, videoAlertDoc(standard!.id,
    { loop: true, duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 } }));
  const plain = createStandardAlertDocument();
  const everyoneDoc: AlertDocument = { ...plain, layers: plain.layers
    .filter((layer) => layer.type !== "avatar" && layer.type !== "speaking")
    .map((layer) => layer.type === "text" && layer.id === "title" ? { ...layer, text: "FÜR ALLE" } : layer) };
  const everyoneAlert = await createAlert(page, everyoneDoc);
  const alerts = (await call<{ alerts: Array<{ id: number; name: string }> }>(page, "GET", "/alerts")).body.alerts;
  const personalAlertName = alerts.find((alert) => alert.id === personalAlert)!.name;

  // „Sonst“ spielt einen eigenen Alert, und eine gewöhnliche Regel steht schon davor: So muss die neue Regel hoch.
  const fallback = (await subRules(page)).find((rule) => rule.is_fallback)!;
  const choice = (alertId: number) => [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }];
  const updated = await call<unknown>(page, "PUT", `/rules/${String(fallback.id)}`, {
    event_type: "alertwerk.sub", name: fallback.name, enabled: true, priority: 0, conditions: fallback.conditions,
    text_override: null, cooldown_s: 0, cooldown_scope: "rule", include_gifts: false, always_actions: [],
    choices: choice(everyoneAlert), expected_revision: fallback.revision, expected_record_id: fallback.record_id
  });
  expect(updated.status, JSON.stringify(updated.body)).toBe(200);
  const older = await call<unknown>(page, "POST", "/rules", {
    event_type: "alertwerk.sub", name: uniqueName("Ab 12 Monaten"), enabled: true, priority: 0,
    conditions: { v: 1, all: [{ field: "ctx.sub_months", op: "gte", value: 12 }] }, text_override: null,
    cooldown_s: 0, cooldown_scope: "rule", always_actions: [], choices: choice(everyoneAlert), expected_revision: 0
  });
  expect(older.status, JSON.stringify(older.body)).toBe(201);

  await startTemplate(page);
  // Person_B zuerst: Sie ist im Test vorausgewählt, getestet wird ausdrücklich Person_A.
  await addPersonWithVideo(page, "person_b", forB!.name);
  await page.getByLabel("Twitch-Name").fill("person_a");
  await page.getByLabel("Twitch-Name").press("Enter");
  const dialog = page.locator("[data-video-picker]");
  await dialog.getByRole("checkbox", { name: forA!.name }).check();
  await screenshot(page, "dialog-1519");
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(personRow(page, "person_a")).toContainText(forA!.name);
  await expect(personRow(page, "person_b")).toContainText(forB!.name);
  await page.locator("[data-action-alert]").selectOption({ label: personalAlertName });
  await screenshot(page, "abschnitt-1519");

  const reordered = page.waitForResponse((response) => response.url().endsWith("/rules/reorder"));
  await page.locator("[data-page-save]").click();
  expect((await reordered).status()).toBe(200);
  await expect(page.locator("[data-toast]").filter({ hasText: "Regel gespeichert." })).toBeVisible();
  const saved = (await subRules(page))[0]!;
  expect(saved.name).toBe("Persönliche Videos");
  const first = page.locator("#rules [data-rule-id]").first();
  await expect(first).toHaveAttribute("data-rule-id", String(saved.id));
  await expect(first.locator('[data-chip="personal"]')).toHaveText("Persönlich");
  await expect(first).toContainText("Video je Person (2 Personen)");

  // Das Hochsortieren hat die Revision erhöht; der Editor muss die neue kennen.
  const name = uniqueName("Persönlich");
  await page.locator("#name").fill(name);
  const second = page.waitForResponse((response) => response.request().method() === "PUT" &&
    response.url().endsWith(`/rules/${String(saved.id)}`));
  await page.locator("[data-page-save]").click();
  expect((await second).status()).toBe(200);
  await expect(first).toContainText(name);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Getestet wird die gewählte Person; mit der Tabelle allein ist die Antwort ohne Prüfung klar.
  const bar = page.locator("[data-rule-test-bar]");
  const summary = bar.locator("[data-test-summary]");
  await expect(summary).toHaveText("Person_B · Neuer Sub · Stufe 1");
  await summary.click();
  await bar.locator("[data-test-person]").selectOption({ label: "Person_A" });
  await bar.getByRole("button", { name: "Fertig" }).click();
  await expect(summary).toHaveText("Person_A · Neuer Sub · Stufe 1");
  await expect(bar.locator("[data-rule-answer]")).toHaveText("greift bei den Personen der Liste");
  await expect(bar.locator("[data-rule-check]")).toHaveCount(0);

  // Mit einer weiteren Bedingung wertet die Prüfung den Entwurf wirklich aus, mit der ID der gewählten Person.
  const check = page.waitForRequest((request) => request.url().endsWith("/preview") && request.method() === "POST" &&
    (request.postData() ?? "").includes('"user_id":"1001"'));
  await page.locator("#add-condition").click();
  await page.locator("#conditions .condition").last().getByLabel("Feld", { exact: true }).selectOption("twitch.tier");
  await check;
  await expect(bar.locator("[data-rule-answer]")).toHaveText("würde greifen");
  await bar.locator("[data-rule-check]").click();
  await expect(bar.locator("[data-rule-verdict]")).toHaveText(/^Diese Regel würde greifen/u);
  await expect(bar.locator(".condition-result").filter({ hasText: "Video je Person (2 Personen)" }))
    .toContainText("passt");
  await expect(bar.locator('.condition-result [data-match="false"]')).toHaveCount(0);
  await expect(bar.locator("[data-rule-test-send]")).toBeDisabled();
  await page.locator("[data-page-discard]").click();
  await expect(summary).toHaveText("Person_A · Neuer Sub · Stufe 1");

  const overlay = await openOverlay(page);
  const requested: string[] = [];
  overlay.on("request", (request) => requested.push(new URL(request.url()).pathname));
  const sent = page.waitForResponse((response) => response.url().endsWith("/test") &&
    response.request().method() === "POST");
  await bar.locator("[data-rule-test-send]").click();
  const testResponse = await sent;
  expect(testResponse.status()).toBe(202);
  expect(testResponse.request().postDataJSON()).toMatchObject({ force_rule_id: saved.id, force_person_id: "1001" });
  await expect(overlay.getByText("Person_A", { exact: true })).toBeVisible();
  const own = (await findEvent(page, (await testResponse.json() as { message_id: string }).message_id))!;
  const played = await playedOnce(overlay, own.seq, 20_000);
  const path = (url: string) => new URL(url, "http://localhost").pathname;
  expect(path(videoLayerOf(played.alert).media!.url)).toBe(path(forA!.url));
  expect(shown(played.frames).length).toBeGreaterThan(10);
  expect(requested).toContain(path(forA!.url));
  await finishedOk(page, own.seq);

  // Ohne Regelvorgabe und mit fremder Nutzer-ID entscheidet die Regelliste.
  const foreign = await call<{ message_id: string }>(page, "POST", "/test", { type: "channel.subscribe", run_fx: false });
  expect(foreign.status, JSON.stringify(foreign.body)).toBe(202);
  await expect(overlay.getByText("FÜR ALLE", { exact: true })).toBeVisible();
  const other = (await findEvent(page, foreign.body.message_id))!;
  const otherPlayed = await playedOnce(overlay, other.seq, 20_000);
  expect(otherPlayed.alert.scene.layers.filter((layer) => layer.type === "video")).toEqual([]);
  await finishedOk(page, other.seq);

  await openView(page, "event-log");
  const row = (seq: number) => page.locator("[data-event-log-list] tr").filter({ has: page.locator(`[data-event-seq="${String(seq)}"]`) });
  await expect(row(other.seq).locator(".event-log-rule")).toHaveText("Sonst");
  await expect(row(own.seq).locator(".event-log-rule")).toHaveText(name);
  await page.locator(`[data-event-seq="${String(own.seq)}"]`).click();
  const detail = page.locator("[data-event-log-detail]");
  await expect(detail).toContainText("Persönliches Video");
  await expect(detail).toContainText(forA!.name);
});

/** Drückt Tab, bis das Ziel den Fokus hat. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 20; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("Person eintragen, Video wählen und entfernen geht allein mit der Tastatur", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const [video] = await uploadVideos(page, ["e2e-tastatur"]);
  await startTemplate(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.includes("/rules")) writes.push(request.url());
  });
  const field = page.getByLabel("Twitch-Name");
  await field.focus();
  await page.keyboard.type("person_a");
  await page.keyboard.press("Enter");
  const dialog = page.locator("[data-video-picker]");
  await expect(dialog.getByRole("searchbox", { name: "Videos suchen" })).toBeFocused();
  await tabTo(page, dialog.getByRole("checkbox", { name: video!.name }));
  await page.keyboard.press("Space");
  await expect(dialog).toContainText("1 gewählt");
  await tabTo(page, dialog.getByRole("button", { name: "Übernehmen" }));
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(personRow(page, "person_a")).toContainText(video!.name);

  const videos = page.getByRole("button", { name: "Videos für Person_A wählen" });
  const remove = page.getByRole("button", { name: "Person_A entfernen" });
  await page.keyboard.press("Shift+Tab");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(videos).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("checkbox", { name: video!.name })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(videos).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(personRow(page, "person_a")).toHaveCount(0);
  await expect(field).toBeFocused();
  // Enter im Namensfeld speichert nicht.
  expect(writes.filter((url) => !url.endsWith("/preview"))).toEqual([]);
});

test("unbekannter Name und Ausfall von Twitch tragen niemanden ein und verschieben nichts", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await startTemplate(page);
  const field = page.getByLabel("Twitch-Name");
  const line = page.locator("[data-person-line]");
  await field.scrollIntoViewIfNeeded();
  const position = () => field.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: box.height };
  });
  const before = await position();
  for (const [login, sentence] of [
    ["niemand", "Kein Twitch-Konto mit dem Namen „niemand“ gefunden."],
    ["ausfall", "Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen."]
  ] as const) {
    await field.fill(login);
    await field.press("Enter");
    await expect(line).toHaveText(sentence);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("[data-person]")).toHaveCount(0);
    await expect(page.locator("[data-video-picker]")).toHaveCount(0);
    expect(await position()).toEqual(before);
    await screenshot(page, `fehler-${login}`);
  }
});

/** Alles, was in sich rollt; die Seite selbst zählt nicht, die Linienreiter rollen auf schmalen Fenstern seit jeher. */
function scrollers(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("body *")].filter((element) => {
    if (element.matches(".event-tabs") || element.clientWidth <= 1 || element.clientHeight <= 1) return false;
    const style = getComputedStyle(element);
    const rolls = (overflow: string, content: number, box: number) =>
      (overflow === "auto" || overflow === "scroll") && content > box + 1;
    return rolls(style.overflowY, element.scrollHeight, element.clientHeight) ||
      rolls(style.overflowX, element.scrollWidth, element.clientWidth);
  }).map((element) => element.closest(".video-picker-body") === element ? "Videoliste"
    : `${element.tagName.toLowerCase()}.${element.className}`));
}

test("bei 360 px passen Abschnitt und Dialog, und nur die Videoliste rollt", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const videos = await uploadVideos(page,
    Array.from({ length: 10 }, (_, index) => `e2e-ein-ziemlich-langer-videoname-${String(index)}`));
  const table = [
    { ...people.person_a!, media_ids: [videos[0]!.id, videos[1]!.id, videos[2]!.id] },
    { ...people.person_b!, media_ids: [videos[3]!.id] },
    { user_id: "1003", login: "person_mit_langem_namen_c", display_name: "Person_mit_langem_Namen_C", media_ids: [videos[4]!.id] }
  ];
  const alertId = (await call<{ alerts: Array<{ id: number }> }>(page, "GET", "/alerts")).body.alerts[0]!.id;
  const name = uniqueName("Schmal");
  const created = await call<{ id: number }>(page, "POST", "/rules", {
    event_type: "alertwerk.sub", name, enabled: true, priority: 0,
    conditions: { v: 1, all: [{ field: "twitch.user_id", op: "personal_media", value: { people: table } }] },
    text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }], expected_revision: 0
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await page.reload();
  await openLine(page, "alertwerk.sub");
  await page.locator(`#rules [data-rule-id="${String(created.body.id)}"] .rule-info`).click();
  const section = page.locator("[data-personal-media]");
  await expect(section.locator("[data-person]")).toHaveCount(3);
  await expect(personRow(page, "person_b")).toContainText(videos[3]!.name);
  const pageFits = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await section.scrollIntoViewIfNeeded();
  expect(await pageFits()).toBeLessThanOrEqual(0);
  expect(await scrollers(page)).toEqual([]);
  await screenshot(page, "abschnitt-360");
  await section.screenshot({ path: resolve(".gstack/tmp/shots/persoenliche-videos-abschnitt-360-ganz.png") });

  await page.getByRole("button", { name: "Videos für Person_A wählen" }).click();
  const dialog = page.locator("[data-video-picker]");
  await expect(dialog.getByRole("checkbox")).toHaveCount(10);
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.y + box.height).toBeLessThanOrEqual(740);
  await expect(dialog.getByRole("button", { name: "Übernehmen" })).toBeInViewport({ ratio: 1 });
  expect(await pageFits()).toBeLessThanOrEqual(0);
  // Zehn Videos passen nicht: Die Liste rollt, sonst nichts.
  expect(await scrollers(page)).toEqual(["Videoliste"]);
  await screenshot(page, "dialog-360");
});
