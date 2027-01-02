import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import type { AlertDocument, CompositionLayer, LayerAnimation, TextLayer } from "../../src/shared/types";
import { widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { openLine, openScene, openView } from "./navigation";
import { putContent } from "./scene-content";
import { settingsPath, type E2ESession } from "./session";
import { call, uploadMedia, createdByPage } from "./zuschnitt-helpers";

/*
 * Macht die Bilder im README (docs/screenshots/). Läuft nur auf Wunsch und allein, weil es von einem frischen Kanal
 * ausgeht und nichts aufräumt:
 *
 *   CAPTURE_README_SHOTS=1 pnpm e2e capture-readme-shots
 *
 * Alle Inhalte sind erfunden und entstehen über die API. Ersetzt wird nur der Name des Testkanals.
 */

test.skip(!process.env.CAPTURE_README_SHOTS, "Set CAPTURE_README_SHOTS=1 to capture the README images.");
test.use({ viewport: { width: 1519, height: 739 }, locale: "de-DE", timezoneId: "Europe/Berlin" });

const output = resolve("docs/screenshots");
const origin = `http://localhost:${process.env.E2E_PORT ?? "22175"}`;

async function created<T>(page: Page, path: string, body: unknown, method = "POST"): Promise<T> {
  const result = await call<T>(page, method, path, body);
  expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(300);
  return result.body;
}

/** Ein eigenes Motiv als PNG: ein Zeichen auf einer runden Fläche. */
async function art(page: Page, name: string, color: string, shape: string): Promise<number> {
  const draw = await page.context().newPage();
  await draw.setViewportSize({ width: 256, height: 256 });
  await draw.setContent(`<style>html,body{margin:0;background:transparent}</style>
    <svg width="256" height="256" viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="${color}"/>
    <g fill="#14201f">${shape}</g></svg>`);
  const bytes = await draw.screenshot({ omitBackground: true });
  await draw.close();
  return (await uploadMedia(page, name, "image/png", bytes)).id;
}

const shapes = {
  rocket: `<path d="M50 14c12 9 17 23 14 42H36c-3-19 2-33 14-42z"/><path d="M36 46 22 66l15-3zM64 46l14 20-15-3z"/>
    <path d="M42 62h16l-8 22z"/><circle cx="50" cy="36" r="7" fill="#fff"/>`,
  heart: `<path d="M50 78C24 60 18 48 20 37c3-15 22-18 30-4 8-14 27-11 30 4 2 11-4 23-30 41z"/>`,
  star: `<path d="m50 17 9 22 24 2-18 16 6 24-21-13-21 13 6-24-18-16 24-2z"/>`,
  gift: `<path d="M24 42h52v10H24zM28 55h19v24H28zm25 0h19v24H53z"/><path d="M50 40C30 40 30 18 50 34c20-16 20 6 0 6z"/>`,
  gem: `<path d="M33 26h34l15 18-32 34-32-34z"/><path d="M33 26 50 44 67 26M18 44h64" stroke="#fff" stroke-width="3" fill="none"/>`
};

const slide = (delay_ms: number): LayerAnimation => ({ type: "slide", from: "left", delay_ms, duration_ms: 400 });
const leave: LayerAnimation = { type: "fade", delay_ms: 0, duration_ms: 300 };
const layer = (id: string, name: string, x: number, y: number, w: number, h: number, z: number) => ({
  id, name, x, y, w, h, z, opacity: 1, enter: slide(z * 90), exit: leave, states: ["normal" as const, "neutral" as const]
});
const text = (id: string, name: string, value: string, box: [number, number, number, number], z: number,
  size_pct: number, color: string, weight = 800): TextLayer => ({
  ...layer(id, name, ...box, z), type: "text", role: id === "name" ? "main" : null, text: value, font: "Schibsted Grotesk",
  weight, size_pct, color, stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 1, bg: null
});

/** Eine Karte, deren Fläche der Rahmen ist: Motiv links, daneben zwei Zeilen. */
function card(frame: [number, number], media_id: number, accent: string, title: string, line: string): AlertDocument {
  const [w, h] = frame;
  const art = Math.round(h * 0.72);
  const left = ((h - art) / 2 + art) / w * 100 + 3;
  const layers: CompositionLayer[] = [
    { ...layer("band", "Fläche", 0, 0, 100, 100, 0), type: "shape", shape: "rounded", radius_pct: 8,
      fill: { gradient: { from: "#14201f", to: "#24403d", angle: 90 } }, border: { color: accent, width_pct: 0.8 }, glow: null },
    { ...layer("art", "Motiv", (h - art) / 2 / w * 100, 14, art / w * 100, 72, 1), type: "image", media_id, fit: "contain" },
    text("name", "Name", title, [left, 14, 98 - left, 42], 2, 22, accent),
    text("line", "Zeile", line, [left, 58, 98 - left, 28], 3, 16, "#f1f5ee", 500)
  ];
  return { v: 2, volume: 0.8, sound_media_id: 2, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Chirp3-HD-Aoede", read_user_text: false },
    frame: { w, h, x: 0, y: 0, sw: 50 }, duration: { mode: "fixed", min_ms: 5_000, max_ms: 5_000 }, layers };
}

async function settle(page: Page): Promise<void> {
  await expect(page.locator("[data-toast]:visible")).toHaveCount(0, { timeout: 15_000 });
  await page.evaluate(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await document.fonts.ready;
    await Promise.all([...document.images].filter((image) => image.loading !== "lazy").map((image) => image.decode().catch(() => undefined)));
  });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(800);
}

/** `fullPage`, wo eine Seite rollt und unten sonst etwas angeschnitten wäre. */
async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  const path = resolve(output, `${name}.jpg`);
  // Die Leiste steht fest am Fenster. Im Bild der ganzen Seite soll sie bis unten reichen.
  if (fullPage) await page.evaluate(() => {
    const rail = document.querySelector<HTMLElement>(".rail")!;
    rail.style.bottom = "auto";
    rail.style.height = `${String(document.documentElement.scrollHeight)}px`;
  });
  await page.screenshot({ path, fullPage, type: "jpeg", quality: 78, animations: "disabled", caret: "hide" });
  expect((await stat(path)).size, `${name}.jpg`).toBeLessThan(130_000);
}

interface ApiRule {
  id: number; record_id: string; revision: number; event_type: string; name: string; enabled: boolean; priority: number;
  is_fallback: boolean; conditions: unknown; text_override: string | null; cooldown_s: number; cooldown_scope: string;
  always_actions: unknown[]; choices: Array<{ weight_pct: number; actions: Array<{ type: string }> }>;
}

async function replaceSeededAlerts(page: Page, ours: Set<number>, by: Record<string, number>): Promise<void> {
  const { rules } = await created<{ rules: ApiRule[] }>(page, "/rules", undefined, "GET");
  for (const rule of rules.filter((entry) => entry.is_fallback &&
      entry.choices.some((choice) => choice.actions.some((action) => action.type === "alert")))) {
    const { event_type, name, enabled, priority, conditions, text_override, cooldown_s, cooldown_scope,
      always_actions } = rule;
    await created(page, `/rules/${String(rule.id)}`, { event_type, name, enabled, priority, conditions, text_override,
      cooldown_s, cooldown_scope, always_actions,
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: by[event_type] ?? by["channel.shoutout.receive"] }] }],
      expected_revision: rule.revision, expected_record_id: rule.record_id }, "PUT");
  }
  const { alerts } = await created<{ alerts: Array<{ id: number; revision: number; record_id: string }> }>(page,
    "/alerts", undefined, "GET");
  for (const alert of alerts.filter(({ id }) => !ours.has(id))) {
    await created(page, `/alerts/${String(alert.id)}`,
      { expected_revision: alert.revision, expected_record_id: alert.record_id }, "DELETE");
  }
}

test("captures the README images", async ({ page, context }) => {
  test.setTimeout(360_000);
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await context.addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await context.route("**/api/channels", async (route) => {
    const real = await route.fetch();
    const data = await real.json() as { channels: Array<{ displayName: string; login: string }> };
    for (const channel of data.channels) Object.assign(channel, { displayName: "Beispielkanal", login: "beispielkanal" });
    await route.fulfill({ response: real, json: data });
  });
  const settings = settingsPath(JSON.parse(body) as E2ESession);
  await page.goto(settings);
  await expect(page.locator("[data-current-section]")).toBeVisible();
  createdByPage.set(page, { media: [], alerts: [] });

  const media = {
    rocket: await art(page, "Rakete", "#ff7a5c", shapes.rocket),
    heart: await art(page, "Herz", "#4fd8c4", shapes.heart),
    star: await art(page, "Stern", "#b79bff", shapes.star),
    gift: await art(page, "Geschenk", "#ff8fc8", shapes.gift),
    gem: await art(page, "Kristall", "#8fb4ff", shapes.gem)
  };

  const alert = async (name: string, doc: AlertDocument): Promise<{ id: number; record_id: string }> =>
    created(page, "/alerts", { name, doc, expected_revision: 0 });
  const alerts = {
    raid: await alert("Raid-Banner", card([1200, 320], media.rocket, "#ff9478", "{name} raidet rein",
      "mit {viewers} Leuten im Gepäck")),
    follow: await alert("Follow-Leiste", card([1200, 240], media.heart, "#4fd8c4", "Willkommen, {name}!",
      "folgt jetzt dem Kanal")),
    sub: await alert("Sub-Karte", card([900, 340], media.star, "#c3acff", "{name}", "ist neu dabei")),
    gift: await alert("Geschenkregen", card([1000, 300], media.gift, "#ff8fc8", "{name}", "verschenkt Subs an den Chat")),
    bits: await alert("Bits-Ticker", card([1100, 220], media.gem, "#8fb4ff", "{name}", "wirft Bits in die Runde")),
    points: await alert("Trink-Erinnerung", card([900, 260], media.gem, "#9fe07f", "Schluck Wasser!",
      "eingelöst von {name}")),
    shoutout: await alert("Shoutout-Karte", card([1000, 300], media.star, "#f4dc6a", "Schaut vorbei!",
      "Grüße an unsere Gäste"))
  };

  // Liste für die Regel „Befreundete Streamer“.
  const list = await created<{ id: number; record_id: string; revision: number }>(page, "/lists",
    { name: "Befreundete Streamer", expected_revision: 0 });
  await created(page, `/lists/${String(list.id)}/members`, { user_id: "301", login: "nordlicht_tv",
    display_name: "Nordlicht", expected_revision: list.revision, expected_record_id: list.record_id });

  const play = (id: number) => [{ type: "alert", alert_id: id }];
  const full = (id: number) => [{ weight_pct: 100, actions: play(id) }];
  const rule = (event_type: string, name: string, all: unknown[], choices: unknown[], more: object = {}) =>
    created<{ id: number }>(page, "/rules", { event_type, name, enabled: true, priority: 0,
      conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
      choices, expected_revision: 0, ...more });
  const viewers = (op: string, value: number) => ({ field: "twitch.viewers", op, value });
  // Neue Regeln stehen über „Sonst“, in dieser Reihenfolge.
  await rule("channel.raid", "Befreundete Streamer", [
    { field: "twitch.from_broadcaster_user_id", op: "in_list", value: { list_id: list.id } }, viewers("gte", 5),
    { field: "ctx.local_time", op: "between", value: { from: "18:00", to: "03:00", days: [1, 2, 3, 4, 5, 6, 7] } }
  ], full(alerts.shoutout.id));
  await rule("channel.raid", "Großer Raid", [viewers("gte", 50)], full(alerts.raid.id), { cooldown_s: 30 });
  const party = await rule("channel.raid", "Raid-Party", [viewers("gte", 5)],
    [{ weight_pct: 60, actions: play(alerts.raid.id) }, { weight_pct: 25, actions: play(alerts.shoutout.id) },
      { weight_pct: 15, actions: play(alerts.gift.id) }], { cooldown_s: 30 });
  await rule("channel.raid", "Mini-Raid", [viewers("lte", 4)], full(alerts.follow.id), { enabled: false });
  await rule("channel.follow", "Abendgäste", [
    { field: "ctx.local_time", op: "between", value: { from: "18:00", to: "23:59", days: [5, 6, 7] } }
  ], full(alerts.follow.id));
  await rule("alertwerk.sub", "Treue Seele", [{ field: "ctx.sub_months", op: "gte", value: 12 }], full(alerts.sub.id));
  await rule("channel.subscription.gift", "Geschenkregen", [{ field: "twitch.total", op: "gte", value: 5 }],
    full(alerts.gift.id));
  await rule("channel.bits.use", "Ab 100 Bits", [{ field: "twitch.bits", op: "gte", value: 100 }], full(alerts.bits.id));
  await rule("channel.channel_points_custom_reward_redemption.add", "Wasser trinken",
    [{ field: "twitch.reward.title", op: "eq", value: "Wasser trinken" }], full(alerts.points.id));
  await rule("channel.shoutout.receive", "Shoutout zeigen", [{ field: "twitch.viewer_count", op: "gte", value: 10 }],
    full(alerts.shoutout.id));

  await replaceSeededAlerts(page, new Set(Object.values(alerts).map(({ id }) => id)), {
    "channel.raid": alerts.raid.id, "channel.follow": alerts.follow.id, "alertwerk.follow_wave": alerts.follow.id,
    "alertwerk.sub": alerts.sub.id, "channel.subscription.gift": alerts.gift.id, "channel.bits.use": alerts.bits.id,
    "channel.channel_points_custom_reward_redemption.add": alerts.points.id,
    "channel.shoutout.receive": alerts.shoutout.id, "channel.cheer": alerts.bits.id,
    "channel.hype_train.begin": alerts.gift.id, "channel.hype_train.end": alerts.gift.id,
    "alertwerk.test": alerts.follow.id
  });

  for (const [label, value, goal] of [["Raids heute", 3, 5], ["Subs diesen Monat", 128, 200], ["Siege", 12, 20],
    ["Kaffee", 7, null]] as const) {
    const counter = await created<{ name: string }>(page, "/counters", { label });
    await created(page, `/counters/${counter.name}`, { goal }, "PATCH");
    await created(page, `/counters/${counter.name}/value`, { delta: value });
  }

  const widget = (kind: "hot_words" | "text_image" | "web_page", name: string, more: object = {},
    extra: object = {}) => created<WidgetView>(page, "/widgets",
    { kind, name, settings: { ...widgetKindInfo(kind)!.defaults(), ...more }, ...extra });
  const item = (value: string, media_id: number, color: string) => ({ media_id, text: value,
    font: "Schibsted Grotesk", size: "m", color, background: "#182c2b" });
  const hotWords = await widget("hot_words", "Hot Words");
  const sponsor = await widget("text_image", "Sponsor-Banner", { items: [
    item("Präsentiert von Kaffeerösterei Morgenrot", media.star, "#f4dc6a"),
    item("Neue Folge jeden Freitag", media.heart, "#f1f5ee")
  ] });
  await widget("web_page", "Chat-Einblendung", { w: 480, h: 720 }, { address: "https://chat.example/einblendung" });

  // Die erste Szene bekommt einen Namen, zwei weitere kommen dazu.
  const { overlays } = await created<{ overlays: Array<{ key: string; name: string; revision: number | null;
    record_id: string | null }> }>(page, "/overlays", undefined, "GET");
  await created(page, "/overlays/main", { name: "Gaming", expected_revision: overlays[0]!.revision,
    expected_record_id: overlays[0]!.record_id }, "PUT");
  const chatting = await created<{ key: string; url: string }>(page, "/overlays",
    { name: "Just Chatting", w: 1920, h: 1080 });
  const portrait = await created<{ key: string }>(page, "/overlays", { name: "Hochkant", w: 1080, h: 1920 });
  await created(page, "/topfi/overlay", { overlay: portrait.key }, "PUT");

  const { alerts: all } = await created<{ alerts: Array<{ id: number; record_id: string }> }>(page, "/alerts",
    undefined, "GET");
  const place = (entry: { id: number; record_id: string }, x: number, y: number, sw: number) => ({
    id: entry.id, record_id: all.find(({ id }) => id === entry.id)!.record_id, placed: true, on: true,
    x: { from: 0, to: x }, y: { from: 0, to: y }, sw: { from: 50, to: sw } });
  const widgetAt = (entry: WidgetView, x: number, y: number, sw: number) => ({
    id: entry.id, record_id: entry.record_id, placed: true, shown: true,
    x: { from: 3, to: x }, y: { from: 5, to: y }, sw: { from: 29, to: sw } });
  await putContent(page, "main", {
    alerts: [place(alerts.raid, 26, 30, 48), place(alerts.follow, 2, 82, 36), place(alerts.sub, 68, 66, 30),
      place(alerts.bits, 33, 60, 34), place(alerts.points, 2, 40, 22)],
    widgets: [widgetAt(hotWords, 78, 6, 20), widgetAt(sponsor, 2, 6, 24)]
  });
  await putContent(page, chatting.key, {
    alerts: [place(alerts.gift, 25, 8, 50), place(alerts.shoutout, 25, 40, 50)],
    widgets: [widgetAt(sponsor, 70, 5, 24)]
  });

  const { links } = await created<{ links: { overlay: string } }>(page, "/links", undefined, "GET");
  const overlay = await context.newPage();
  await overlay.goto(links.overlay);
  const second = await context.newPage();
  await second.goto(chatting.url);

  const send = (type: string, fixture: Record<string, unknown>) => created(page, "/test", { type, fixture, run_fx: false });
  const who = (name: string, id: string) => ({ user_id: id, user_login: name.toLowerCase(), user_name: name });
  await send("channel.follow", who("Teekanne", "401"));
  await send("channel.subscribe", who("Wolkenkratzer", "402"));
  await send("channel.bits.use", { ...who("Pixelfuchs", "403"), bits: 200 });
  await send("channel.subscription.gift", { ...who("Mondkalb", "404"), total: 5 });
  await send("channel.follow", who("Kiesel", "405"));
  await send("channel.raid", { from_broadcaster_user_id: "301", from_broadcaster_user_login: "nordlicht_tv",
    from_broadcaster_user_name: "Nordlicht", viewers: 64 });
  await expect.poll(async () => {
    const open = await Promise.all(["queued", "playing"].map((status) =>
      created<{ events: unknown[] }>(page, `/events?status=${status}&limit=20`, undefined, "GET")));
    return open.flatMap((entry) => entry.events).length;
  }, { timeout: 150_000, intervals: [1_000] }).toBe(0);

  // Rundgang. Jedes Bild aus frisch geladener Seite, damit keine Meldung vom Herrichten stehen bleibt.
  await page.goto(settings.replace("#regeln", ""));
  await page.reload();
  await openView(page, "desk");
  await expect(page.locator("[data-current-section]")).toBeVisible();
  await expect(page.getByText("Nordlicht").first()).toBeVisible();
  await settle(page);
  await shot(page, "01-live", true);

  await openView(page, "rules");
  await expect(page.locator('[data-open-line="channel.raid"]')).toBeVisible();
  await settle(page);
  await shot(page, "02-linienplan");

  await openLine(page);
  await page.locator(`#rules [data-rule-id="${String(party.id)}"] .rule-info`).click();
  await expect(page.locator("[data-choice-row]")).toHaveCount(3);
  await settle(page);
  await shot(page, "03-regel", true);

  await openView(page, "alerts");
  await page.getByRole("button", { name: "Raid-Banner öffnen" }).click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await page.locator("[data-preview-type]").selectOption("channel.raid");
  await page.locator('[data-layer-list] .layer-row').filter({ hasText: "Name" }).locator(".layer-select").click();
  await settle(page);
  await shot(page, "04-alert-editor");

  await page.goto(settings);
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  const sponsorRow = page.locator(".scene-list-row[data-target-id]").filter({ hasText: "Sponsor-Banner" });
  await sponsorRow.locator(".scene-list-title").click();
  // Rechts steht der Inhalt des Widgets, samt Feldern.
  await expect(page.locator("[data-scene-content]")).toBeVisible();
  await settle(page);
  await shot(page, "05-szene");

  const add = page.locator("[data-scene-list] [data-scene-add]");
  await add.click();
  await expect(page.getByRole("dialog").locator("[data-add-target]").first()).toBeVisible();
  await page.waitForTimeout(800);
  await shot(page, "06-szene-hinzufuegen");
  await page.keyboard.press("Escape");

  await add.click();
  const dialog = page.getByRole("dialog");
  const newAlert = dialog.locator('[data-add-kind="alert"]');
  await newAlert.click();
  await expect(dialog.getByRole("heading", { name: "Neuer Alert" })).toBeVisible();
  await settle(page);
  await shot(page, "07-neuer-alert");
  await page.keyboard.press("Escape");

  await openView(page, "widgets");
  await page.locator('[data-panel="widgets"]').getByText("Sponsor-Banner", { exact: true }).first().click();
  await settle(page);
  await shot(page, "08-widgets", true);
});
