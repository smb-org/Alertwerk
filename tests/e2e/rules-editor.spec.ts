import { createStandardAlertDocument } from "../../src/composition-presets";
import { openKind, openLine, openView } from "./navigation";
import { expect, test } from "./fixtures";
import { switchAlert } from "./scene-content";
import { settingsPath, type E2ESession } from "./session";
import { call, openOverlay } from "./zuschnitt-helpers";

interface RuleApiItem { id: number; record_id: string; revision: number }
const rulesByPage = new WeakMap<import("@playwright/test").Page, RuleApiItem[]>();

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const data = JSON.parse(body) as E2ESession;
  await page.goto(settingsPath(data));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
  const baseline = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/rules");
    if (!response.ok) throw new Error(`Could not capture rule test state: ${response.status}`);
    return (await response.json() as { rules: RuleApiItem[] }).rules;
  });
  rulesByPage.set(page, baseline);
  await openLine(page);
});

test.afterEach(async ({ page }) => {
  const baseline = rulesByPage.get(page);
  if (!baseline || page.isClosed() || !new URL(page.url()).pathname.startsWith("/settings/")) return;
  rulesByPage.delete(page);
  await page.evaluate(async (originalRules) => {
    const response = await fetch("/api/c/4567/rules");
    if (!response.ok) throw new Error(`Could not read rules for cleanup: ${response.status}`);
    const current = (await response.json() as { rules: RuleApiItem[] }).rules;
    const originalIds = new Set(originalRules.map((rule) => rule.id));
    for (const rule of current) {
      if (originalIds.has(rule.id)) continue;
      const deleted = await fetch(`/api/c/4567/rules/${String(rule.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
      });
      if (!deleted.ok) throw new Error(`Could not delete test rule: ${deleted.status} ${await deleted.text()}`);
    }
  }, baseline);
});

test("alert tiles open the full editor and return to the overview", async ({ page }) => {
  await openView(page, "alerts");
  const tile = page.locator("[data-alert-list] .alert-tile").first();
  await expect(tile).toBeVisible();
  await tile.locator("[data-alert-open]").click();
  await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await expect(page.locator("[data-alert-overview]")).toBeHidden();
  await page.locator("[data-alert-back]").click();
  await expect(page.locator("body")).not.toHaveAttribute("data-editor-open", "true");
  await expect(page.locator("[data-alert-overview]")).toBeVisible();
});

test("rule variants keep a live weight sum and the rule switch persists", async ({ page }) => {
  const ruleName = `Raid Varianten ${Math.random().toString(36).slice(2, 8)}`;
  await page.locator("[data-new-rule]").click();
  await page.locator("#name").fill(ruleName);
  await page.locator("[data-add-choice]").click();
  const weights = page.locator("[data-choice-weight]");
  await weights.nth(0).fill("60");
  await weights.nth(1).fill("40");
  await expect(page.locator("[data-weight-status]")).toHaveText("");
  await expect(page.locator("[data-weight-status]")).toHaveAttribute("data-valid", "true");
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Regel gespeichert.");

  const rule = page.locator("[data-rule-id]").filter({ hasText: ruleName });
  const toggle = rule.locator('[role="switch"]');
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(rule.locator('[role="switch"]')).toHaveAttribute("aria-checked", "false");
});

test("always and variant side-effect rows stay inside their cards at desktop and mobile widths", async ({ page }) => {
  const seeded = await page.evaluate(async () => {
    const alertsResponse = await fetch("/api/c/4567/alerts");
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    let alertId = alerts.alerts[0]?.id;
    if (alertId === undefined) {
      const createAlert = await fetch("/api/c/4567/alerts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Satz layout alert ${crypto.randomUUID()}`, expected_revision: 0,
          doc: { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
            tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
            duration: { mode: "media", min_ms: 4000, max_ms: 15000 }, layers: [] } })
      });
      const createdAlert = await createAlert.json() as { id?: number; error?: string };
      if (!createAlert.ok || createdAlert.id === undefined) throw new Error(createdAlert.error ?? "Could not create layout alert.");
      alertId = createdAlert.id;
    }
    const counterResponse = await fetch("/api/c/4567/counters", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: `Satz layout ${crypto.randomUUID()}` })
    });
    const counter = await counterResponse.json() as { name?: string; error?: string };
    if (!counterResponse.ok || !counter.name) throw new Error(counter.error ?? "Could not create layout counter.");
    const counterName = counter.name;
    const response = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      // Migration 12 rule shape: the counter side effect remains in the selected variant's actions.
      body: JSON.stringify({ event_type: "channel.raid", name: `Satz layout ${crypto.randomUUID()}`,
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [
          { weight_pct: 50, actions: [{ type: "alert", alert_id: alertId! }] },
          { weight_pct: 50, actions: [
            { type: "alert", alert_id: alertId! }, { type: "counter", counter: counterName, delta: 1 }
          ] }
        ], expected_revision: 0 })
    });
    const rule = await response.json() as { id?: number; error?: string };
    return { status: response.status, id: rule.id, error: rule.error };
  });
  expect(seeded.status, seeded.error).toBe(201);
  expect(seeded.id).toBeTruthy();
  await page.reload();
  await openLine(page);
  const rule = page.locator(`#rules [data-rule-id="${String(seeded.id)}"]`);
  await expect(rule).toBeVisible();
  await rule.locator(".rule-info").click();
  const details = page.locator("[data-variant-actions-details]");
  await details.locator("summary").click();

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(viewport);
    // Auf dem Handy steht die Werkbank allein, die Regel ist schon gewählt.
    const addLink = page.locator("#extra [data-add-always]");
    await addLink.scrollIntoViewIfNeeded();
    const addGeometry = await page.evaluate(() => {
      const section = document.querySelector<HTMLElement>("#extra")!;
      const link = section.querySelector<HTMLElement>("[data-add-always]")!;
      // Links steht das Wort des Satzes („dazu“), der Link beginnt in der Spalte daneben.
      return { section: { x: section.querySelector("h2")!.getBoundingClientRect().right }, link: link.getBoundingClientRect().toJSON(),
        whiteSpace: getComputedStyle(link).whiteSpace };
    });
    expect(Math.abs(addGeometry.link.x - addGeometry.section.x), "the add link starts at the section edge")
      .toBeLessThanOrEqual(1);
    expect(addGeometry.link.height, "the add link stays on one line").toBeLessThanOrEqual(32);
    expect(addGeometry.whiteSpace).toBe("nowrap");

    await details.scrollIntoViewIfNeeded();
    const variantAddLink = details.locator("[data-add-variant-action]");
    await variantAddLink.scrollIntoViewIfNeeded();
    const variantAddGeometry = await variantAddLink.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      whiteSpace: getComputedStyle(element).whiteSpace
    }));
    expect(variantAddGeometry.height, `the variant add link stays on one line at ${viewport.width}px`)
      .toBeLessThanOrEqual(32);
    expect(variantAddGeometry.whiteSpace).toBe("nowrap");
    if (viewport.width === 360) {
      const emptyVariant = page.locator("[data-choice-row]").first();
      const emptyVariantPlacement = await emptyVariant.evaluate((row) => {
        const addLink = row.querySelector<HTMLElement>("[data-add-variant-action]")!;
        const playbackSelects = row.querySelectorAll<HTMLElement>("[data-choice-actions] select");
        return { addTop: addLink.getBoundingClientRect().top,
          lastPlaybackBottom: playbackSelects.item(playbackSelects.length - 1)!.getBoundingClientRect().bottom };
      });
      expect(emptyVariantPlacement.addTop, "the empty variant add link follows its last playback select at 360px")
        .toBeGreaterThan(emptyVariantPlacement.lastPlaybackBottom);
    }
    const rowGeometry = await details.locator("[data-variant-action]").evaluate((element) => {
      const row = element.closest("[data-choice-row]")!;
      const box = (selector: string) => element.querySelector<HTMLElement>(selector)!.getBoundingClientRect().toJSON();
      return { card: row.getBoundingClientRect().toJSON(), type: box("[data-variant-kind]"),
        counter: box("[data-variant-counter]"), delta: box("[data-variant-delta]"),
        remove: box("[aria-label='Zusatzaktion entfernen']") };
    });
    for (const control of [rowGeometry.type, rowGeometry.counter, rowGeometry.delta, rowGeometry.remove]) {
      expect(control.x, `control left edge fits at ${viewport.width}px`).toBeGreaterThanOrEqual(rowGeometry.card.x);
      expect(control.x + control.width, `control right edge fits at ${viewport.width}px`)
        .toBeLessThanOrEqual(rowGeometry.card.x + rowGeometry.card.width + 1);
    }
    if (viewport.width > 700) {
      for (const control of [rowGeometry.counter, rowGeometry.delta, rowGeometry.remove]) {
        const typeCenter = rowGeometry.type.y + rowGeometry.type.height / 2;
        const controlCenter = control.y + control.height / 2;
        expect(Math.abs(controlCenter - typeCenter), `desktop variant controls share one line at ${viewport.width}px`)
          .toBeLessThanOrEqual(1);
      }
    } else {
      const typeCenter = rowGeometry.type.y + rowGeometry.type.height / 2;
      const removeCenter = rowGeometry.remove.y + rowGeometry.remove.height / 2;
      expect(Math.abs(removeCenter - typeCenter), "mobile remove stays beside the type selector").toBeLessThanOrEqual(1);
      expect(rowGeometry.counter.y).toBeGreaterThan(rowGeometry.type.y);
      expect(rowGeometry.delta.y).toBeGreaterThan(rowGeometry.counter.y);
    }
  }
});

// Regel-Vorschau: Die Regeln stehen im gemeinsamen Testkanal, der Aufräumer in afterEach löscht sie
// auch dann, wenn ein Schritt vorher scheitert, und wirft bei einem Fehler der Wiederherstellung.
async function seedPreviewRules(page: import("@playwright/test").Page) {
  return page.evaluate(async () => {
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as { alerts: Array<{ id: number; name: string }> };
    if (alerts.length < 2) throw new Error("The test channel needs two alerts");
    const first = alerts[0]!;
    const second = alerts[1]!;
    const suffix = crypto.randomUUID().slice(0, 6);
    const alert = (id: number) => ({ type: "alert", alert_id: id });
    const nothing = { type: "ignore", count_as: null };
    const topfi = { type: "topfi", fallback_alert_id: first.id, after_busy: "fallback" };
    const make = async (key: string, choices: unknown[]): Promise<number> => {
      const response = await fetch("/api/c/4567/rules", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ event_type: "channel.cheer", name: `Preview ${key} ${suffix}`, enabled: true, priority: 0,
          conditions: { v: 1, all: [{ field: "twitch.bits", op: "gte", value: 100 }] }, text_override: null, cooldown_s: 0,
          cooldown_scope: "rule", always_actions: [], choices, expected_revision: 0 })
      });
      const rule = await response.json() as { id?: number; error?: string };
      if (response.status !== 201 || rule.id === undefined) throw new Error(rule.error ?? `Could not create rule: ${response.status}`);
      return rule.id;
    };
    return {
      first: first.name, second: second.name, secondId: second.id,
      single: await make("single", [{ weight_pct: 100, actions: [alert(first.id)] }]),
      multi: await make("multi", [{ weight_pct: 0, actions: [alert(first.id)] }, { weight_pct: 75, actions: [alert(second.id)] },
        { weight_pct: 25, actions: [nothing] }]),
      topfi: await make("topfi", [{ weight_pct: 100, actions: [topfi] }]),
      none: await make("none", [{ weight_pct: 100, actions: [nothing] }])
    };
  });
}

test("rule preview follows selection and variant", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const seeded = await seedPreviewRules(page);
  await page.reload();
  await openLine(page);
  await openKind(page, "channel.cheer");
  const row = (id: number) => page.locator(`#rules [data-rule-id="${String(id)}"] .rule-info`);
  const preview = page.locator("[data-rule-preview-mount]");
  const caption = preview.locator("[data-sidebar-caption]");
  const variant = preview.locator("[data-rule-preview-variant]");

  await row(seeded.single).click();
  await expect(caption).toHaveText(`${seeded.first} · Vorschau mit Beispielwerten`);
  await expect(variant).toHaveCount(0);

  // Mehrere Varianten: die mit 0 % wird übersprungen, erzwungen zählt auch sie.
  await row(seeded.multi).click();
  await expect(caption).toHaveText(`${seeded.second} · Vorschau mit Beispielwerten`);
  await expect(variant).toHaveText("Variante 2 von 3 · 75 %");
  const values = page.getByRole("button", { name: /^Testwerte einstellen/u });
  const done = page.getByRole("button", { name: "Fertig" });
  await values.click();
  await page.locator("[data-force-choice]").selectOption("0");
  await expect(variant).toHaveText("Variante 1 von 3 · 0 %");
  await expect(caption).toHaveText(`${seeded.first} · Vorschau mit Beispielwerten`);
  await page.locator("[data-force-choice]").selectOption("2");
  await expect(variant).toHaveText("Variante 3 von 3 · 25 %");
  await expect(preview).toContainText("Diese Variante zeigt keinen Alert.");

  // Der Entwurf zählt, nicht der gespeicherte Stand; Verwerfen stellt die Vorschau zurück.
  await page.locator("[data-force-choice]").selectOption("");
  await expect(variant).toHaveText("Variante 2 von 3 · 75 %");
  await done.click();
  const alertSelect = page.locator("[data-action-alert]").nth(1);
  await expect(alertSelect).toHaveValue(String(seeded.secondId));
  await alertSelect.selectOption({ label: seeded.first });
  await expect(caption).toHaveText(`${seeded.first} · Vorschau mit Beispielwerten`);
  await page.locator("[data-advanced-toggle]").click();
  await page.getByLabel("Eigener Text für diese Regel").fill("Eigener Vorschautext");
  await expect(preview.locator("[data-sidebar-preview-canvas]")).toContainText("Eigener Vorschautext");
  await page.locator("[data-page-discard]").click();
  await expect(caption).toHaveText(`${seeded.second} · Vorschau mit Beispielwerten`);
  await expect(preview.locator("[data-sidebar-preview-canvas]")).not.toContainText("Eigener Vorschautext");

  await row(seeded.topfi).click();
  await expect(caption).toHaveText("Topfi spielt diesen Alert.");
  await row(seeded.none).click();
  await expect(preview).toContainText("Diese Regel zeigt keinen Alert.");
});

test("rule preview note stays readable in a very flat scene", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const seeded = await seedPreviewRules(page);
  const baseline = await page.evaluate(async () => {
    const config = await (await fetch("/api/c/4567/config")).json() as { revision: number; config: { alert_box: unknown; scene_bg?: unknown; block_terms: unknown } };
    return config;
  });
  try {
    const status = await page.evaluate(async (revision) => {
      const response = await fetch("/api/c/4567/config", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: revision, alert_box: { preset: "custom", w: 4096, h: 200 } }) });
      return response.status;
    }, baseline.revision);
    expect(status).toBe(200);
    await page.reload();
    await openLine(page);
    await openKind(page, "channel.cheer");
    await page.locator(`#rules [data-rule-id="${String(seeded.none)}"] .rule-info`).click();
    const frame = page.locator("[data-rule-preview-mount] .scene-ratio-preview");
    const note = frame.locator("p");
    await expect(note).toHaveText("Diese Regel zeigt keinen Alert.");
    const [frameBox, noteBox] = await Promise.all([frame.boundingBox(), note.evaluate((element) => ({
      client: element.scrollHeight, shown: element.clientHeight }))]);
    expect(frameBox!.height).toBeGreaterThanOrEqual(noteBox.client);
    expect(noteBox.client).toBe(noteBox.shown);
    const clipped = await frame.evaluate((element) => element.scrollHeight - element.clientHeight);
    expect(clipped).toBeLessThanOrEqual(0);
  } finally {
    const restored = await page.evaluate(async (state) => {
      const current = await (await fetch("/api/c/4567/config")).json() as { revision: number };
      const response = await fetch("/api/c/4567/config", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: current.revision, alert_box: state.config.alert_box,
          scene_bg: state.config.scene_bg ?? { kind: "checker" }, block_terms: state.config.block_terms }) });
      return response.status;
    }, baseline);
    expect(restored, "restore of the shared test channel").toBe(200);
  }
});

test("rule preview fits a 360 px wide window", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const seeded = await seedPreviewRules(page);
  await page.reload();
  await openLine(page);
  await openKind(page, "channel.cheer");
  const preview = page.locator("[data-rule-preview-mount]");
  for (const id of [seeded.single, seeded.multi, seeded.topfi, seeded.none]) {
    // Eine Ebene zur Zeit: vor der nächsten Regel zurück zur Liste.
    const back = page.locator("[data-pane-back]");
    if (await back.isVisible()) await back.click();
    await page.locator(`#rules [data-rule-id="${String(id)}"] .rule-info`).click();
    await expect(preview).toBeVisible();
    await expect(preview).not.toContainText("geladen");
    const overflow = await page.evaluate(() => ["html", ".workspace-main"].map((selector) => {
      const element = document.querySelector(selector)!;
      return element.scrollWidth - element.clientWidth;
    }));
    expect(overflow, `rule ${String(id)} must not scroll sideways`).toEqual([0, 0]);
  }
});

test("the gift tab lists rules in the order a gift checks them", async ({ page }) => {
  const seeded = await page.evaluate(async () => {
    const create = async (body: Record<string, unknown>): Promise<number> => {
      const response = await fetch("/api/c/4567/rules", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, priority: 0, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0, ...body })
      });
      const rule = await response.json() as { id?: number; error?: string };
      if (response.status !== 201 || rule.id === undefined) throw new Error(rule.error ?? `Could not create rule: ${response.status}`);
      return rule.id;
    };
    const suffix = crypto.randomUUID().slice(0, 6);
    const missing = await create({ event_type: "channel.subscription.gift", name: `Order gift miss ${suffix}`,
      conditions: { v: 1, all: [{ field: "twitch.total", op: "gte", value: 100 }] } });
    const inherited = await create({ event_type: "alertwerk.sub", name: `Order sub hit ${suffix}`, include_gifts: true,
      conditions: { v: 1, all: [] } });
    return { missing, inherited, suffix };
  });
  await page.reload();
  await openLine(page);
  await page.locator('[data-rule-tabs] [data-event="channel.subscription.gift"]').click();
  const rows = page.locator("#rules [data-rule-id]");
  await expect(rows.locator(`xpath=self::*[@data-rule-id="${String(seeded.inherited)}"]`)).toBeVisible();
  const visible = await rows.evaluateAll((items) => items.map((item) => Number(item.getAttribute("data-rule-id"))));
  expect(visible.indexOf(seeded.missing), "the own rule comes first").toBeLessThan(visible.indexOf(seeded.inherited));
  await expect(page.locator(`#rules [data-rule-id="${String(seeded.inherited)}"]`)).toHaveAttribute("data-inherited", "true");

  // The rules only ignore the event, so no alert stays in the shared channel's queue.
  // Without force_rule_id evaluate checks every rule; with it all others would be skipped.
  const sent = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "channel.subscription.gift", run_fx: false,
        fields: { broadcaster_user_id: "4567", broadcaster_user_login: "alertwerk_demo", broadcaster_user_name: "Alertwerk Kanal",
          user_id: "301", user_login: "mara_morgen", user_name: "Mara", tier: "1000", total: 2, cumulative_total: 5,
          is_anonymous: false } })
    });
    return { status: response.status, body: await response.json() as { error?: string; message_id?: string } };
  });
  expect(sent.status, sent.body.error).toBe(202);
  await expect.poll(async () => page.evaluate(async (messageId) => {
    const list = await fetch("/api/c/4567/events?type=channel.subscription.gift&test=test&limit=100")
      .then((response) => response.json()) as { events: Array<{ seq: number; message_id: string }> };
    const event = list.events.find((entry) => entry.message_id === messageId);
    if (!event) return null;
    const detail = await fetch(`/api/c/4567/events/${String(event.seq)}`).then((response) => response.json()) as {
      trace?: { rules?: Array<{ id: number; position: number; outcome: string }> };
    };
    return detail.trace?.rules?.map((rule) => ({ id: rule.id, position: rule.position, outcome: rule.outcome })) ?? null;
  }, sent.body.message_id), { timeout: 15_000 }).not.toBeNull();
  const checked = await page.evaluate(async (messageId) => {
    const list = await fetch("/api/c/4567/events?type=channel.subscription.gift&test=test&limit=100")
      .then((response) => response.json()) as { events: Array<{ seq: number; message_id: string }> };
    const event = list.events.find((entry) => entry.message_id === messageId)!;
    const detail = await fetch(`/api/c/4567/events/${String(event.seq)}`).then((response) => response.json()) as {
      trace: { rules: Array<{ id: number; position: number }> }; event: { rule_id: number | null };
    };
    return { rules: detail.trace.rules.map((rule) => ({ id: rule.id, position: rule.position })), ruleId: detail.event.rule_id };
  }, sent.body.message_id);
  expect(checked.ruleId, "the inherited sub rule wins").toBe(seeded.inherited);
  // Each checked rule keeps its place in the visible list: the step number is the row number.
  for (const step of checked.rules) expect(visible.indexOf(step.id), `step of rule ${String(step.id)}`).toBe(step.position);
  expect(checked.rules.map((step) => step.id)).toEqual(visible.slice(0, checked.rules.length));
});

test("the controls of a condition share one line, hints stand below the value", async ({ page }) => {
  // Ohne Listen, damit der Hinweis erscheint. Der Entwurf wird nicht gespeichert.
  await page.route("**/api/c/4567/lists", (route) => route.fulfill({ json: { lists: [] } }));
  await page.reload();
  await openLine(page);
  await page.locator('[data-rule-tabs] [data-event="channel.raid"]').click();
  await page.locator("[data-new-rule]").click();
  const add = async (field: string, operator?: string) => {
    await page.locator("#add-condition").click();
    const row = page.locator("#conditions .condition").last();
    await row.getByLabel("Feld", { exact: true }).selectOption(field);
    if (operator) await row.getByLabel("Operator").selectOption(operator);
  };
  await add("twitch.viewers");
  await add("ctx.is_live");
  await add("twitch.from_broadcaster_user_id", "in_list");
  await add("twitch.viewers", "between");
  await add("ctx.combo");
  await add("ctx.local_time");
  const rows = page.locator("#conditions .condition");
  await expect(rows).toHaveCount(6);
  const hint = rows.nth(2).getByText("Lege zuerst eine Liste unter „Listen“ an.");
  // In der Werkbank ist nur eine Zeile offen.
  await page.locator("#conditions details").evaluateAll((all) => all.forEach((element) => { (element as HTMLDetailsElement).open = false; }));
  await page.locator("#conditions details").nth(2).locator("summary").click();
  await expect(hint).toBeVisible();

  const layout = () => rows.evaluateAll((items) => items.map((row) => {
    const box = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom, middle: (top + bottom) / 2 };
    };
    // Zum Messen öffnen: gleich danach gelesen, bevor die Werkbank die anderen wieder schließt.
    row.closest("details")!.open = true;
    const [field, operator, ...values] = [...row.querySelectorAll("select,input")].map(box);
    const belowElement = row.querySelector(".satz-condition-hint,.satz-days");
    return { field: field!, operator: operator!, values, remove: box(row.querySelector(".satz-remove")!),
      below: belowElement ? box(belowElement) : null, row: box(row) };
  }));
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [index, row] of (await layout()).entries()) {
      for (const control of [row.operator, ...row.values, row.remove]) {
        expect(Math.abs(control.middle - row.field.middle), `Zeile ${String(index + 1)} bei ${String(width)} px`).toBeLessThanOrEqual(1);
      }
      if (row.below) {
        expect(row.below.top).toBeGreaterThanOrEqual(row.values[0]!.bottom);
        expect(Math.abs(row.below.left - row.values[0]!.left)).toBeLessThanOrEqual(1);
      }
    }
  }
  await page.setViewportSize({ width: 360, height: 740 });
  for (const [index, row] of (await layout()).entries()) {
    const name = `Zeile ${String(index + 1)} bei 360 px`;
    expect(Math.abs(row.remove.middle - row.field.middle), name).toBeLessThanOrEqual(1);
    expect(row.operator.top, name).toBeGreaterThanOrEqual(row.field.bottom);
    for (const value of row.values) {
      expect(value.top, name).toBeGreaterThanOrEqual(row.operator.bottom);
      expect(value.right, name).toBeLessThanOrEqual(row.row.right + 0.5);
      if (row.below) expect(row.below.top, name).toBeGreaterThanOrEqual(value.bottom);
    }
  }
  await expect(page.locator(".satz-condition-hint"), "kein leerer Hinweis").toHaveCount(1);
});

test("the controls of an extra action share one line above their placeholders", async ({ page }) => {
  // Mit langem Zählernamen messen; ohne Zähler sähe die Auswahl anders aus.
  await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/counters", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: `Satz layout ${crypto.randomUUID()}` })
    });
    if (!response.ok) throw new Error(`Could not create layout counter: ${response.status}`);
  });
  await page.reload();
  await openLine(page);
  await page.locator('[data-rule-tabs] [data-event="channel.raid"]').click();
  await page.locator("[data-new-rule]").click();
  await page.locator("#extra [data-add-always]").click();
  const row = page.locator("#extra [data-action-row]").first();
  for (const type of ["counter", "chat_reply", "obs_scene", "webhook"]) {
    await row.locator("[data-extra-kind]").selectOption(type);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      const middles = await row.evaluate((element) => [...element.querySelectorAll("select,input,.satz-remove")].map((control) => {
        const { top, bottom } = control.getBoundingClientRect();
        return (top + bottom) / 2;
      }));
      expect(middles.length).toBeGreaterThan(2);
      for (const middle of middles) expect(Math.abs(middle - middles[0]!), `${type} bei ${String(width)} px`).toBeLessThanOrEqual(1);
    }
  }
});

test("the advanced toggle shows its state without moving the editor head", async ({ page }) => {
  for (const width of [1519, 360]) {
    await page.setViewportSize({ width, height: 739 });
    await page.reload();
    await openLine(page);
    await page.locator("#rules .rule-info").first().click();
    await page.evaluate(() => document.fonts.ready);
    const toggle = page.locator("[data-advanced-toggle]");
    const head = page.locator(".satz-head");
    // Relative to the head, because opening the section may scroll the page.
    const geometry = async () => {
      const [outer, inner] = [(await head.boundingBox())!, (await toggle.boundingBox())!];
      return { head: outer.height, x: inner.x - outer.x, y: inner.y - outer.y, width: inner.width, height: inner.height };
    };
    const closed = await geometry();
    await expect(toggle).toHaveAccessibleName("Erweitert");

    await toggle.click();
    const amber = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--color-signal)";
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    await expect(toggle).toHaveCSS("color", amber);
    await expect(toggle).toHaveCSS("border-top-color", amber);
    expect(await geometry()).toEqual(closed);

    await page.getByRole("combobox", { name: "Wenn mehrere Alerts warten" }).selectOption("1");
    await toggle.click();
    await expect(toggle).toHaveAccessibleName("Erweitert (Einstellungen angepasst)");
    await expect(toggle.locator("[data-advanced-changed]")).toBeVisible();
    // Forced colors drop author backgrounds; the dot must still stand out from the page.
    await page.emulateMedia({ forcedColors: "active" });
    const [dot, canvas] = await toggle.locator("[data-advanced-changed]").evaluate((element) =>
      [getComputedStyle(element).backgroundColor, getComputedStyle(document.body).backgroundColor]);
    expect(dot).not.toBe(canvas);
    await page.emulateMedia({ forcedColors: "none" });
    expect(await geometry()).toEqual(closed);
    // Head stays on one line: name and toggle share a row.
    const [row, button] = [(await page.locator(".satz-rule-name").boundingBox())!, (await toggle.boundingBox())!];
    expect(Math.abs(row.y + row.height / 2 - (button.y + button.height / 2))).toBeLessThan(2);
  }
});

test("a long own text without a break stays inside the rule editor", async ({ page }) => {
  for (const width of [1519, 700, 390]) {
    await page.setViewportSize({ width, height: 739 });
    await page.reload();
    await openLine(page);
    await page.locator("#rules .rule-info").first().click();
    await page.locator("[data-advanced-toggle]").click();
    const field = page.getByLabel("Eigener Text für diese Regel");
    await field.fill("x".repeat(200));
    const section = (await page.locator("#erweitert").boundingBox())!;
    for (const part of [field, page.locator("#erweitert [data-text-preview]")]) {
      const box = (await part.boundingBox())!;
      expect(box.x + box.width, `${String(width)} px`).toBeLessThanOrEqual(section.x + section.width + 0.5);
    }
    await page.locator("[data-page-discard]").click();
  }
});

test("the phone list offers no test buttons for the rule it does not show", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".rules-line[data-pane=list]")).toBeVisible();
  await expect(page.locator("[data-rule-test-send]")).toBeHidden();
  await expect(page.locator("[data-rule-answer]")).toBeHidden();
  await page.locator("[data-new-rule]").click();
  await expect(page.locator("[data-test-summary]")).toHaveAccessibleName(/^Testwerte einstellen für die neue Regel: /u);
  await expect(page.locator("[data-rule-test-send]")).toBeVisible();
  await expect(page.locator("[data-rule-answer]")).toBeVisible();
  await page.locator("[data-pane-back]").click();
  await expect(page.locator("[data-rule-answer]")).toBeAttached();
  await expect(page.locator("[data-rule-answer]")).toBeHidden();
});

test("the test line keeps its place while the values, the hint and the answer change", async ({ page }) => {
  await seedPreviewRules(page);
  const values = page.locator("[data-test-summary]");
  const send = page.locator("[data-rule-test-send]");
  const answer = page.locator("[data-rule-answer]");
  const settled = () => expect(answer).toHaveAttribute("aria-busy", "false");
  for (const [width, height] of [[1519, 739], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await openLine(page);
    await page.locator("[data-new-rule]").click();
    await page.locator("#name").fill("Entwurf");
    await page.locator("#add-condition").click();
    await settled();
    const top = async () => page.evaluate(() => scrollTo(0, 0));
    await top();
    const before = [await answer.boundingBox(), await send.boundingBox()];
    // Was passt, steht ganz da.
    expect(await values.locator("span").evaluateAll((parts) => parts.every((part) => part.scrollWidth <= part.clientWidth))).toBe(true);
    // Ein Name, der nicht in die Zeile passt: Er kürzt, sein Symbol bleibt.
    await values.click();
    await page.locator('dialog input[type="text"]').first().fill("Ein_sehr_langer_Name_".repeat(5));
    await page.getByRole("button", { name: "Fertig" }).click();
    await expect(values).toContainText("Ein_sehr_langer_Name_");
    await expect(values).toBeFocused();
    expect((await values.locator("svg").boundingBox())!.width).toBeGreaterThanOrEqual(16);
    await top();
    // Schon während der neuen Prüfung und danach steht alles, wo es war.
    expect([await answer.boundingBox(), await send.boundingBox()]).toEqual(before);
    await settled();
    expect([await answer.boundingBox(), await send.boundingBox()]).toEqual(before);
    await page.locator("[data-rule-check]").click();
    await expect(page.locator("[data-rule-verdict]")).toBeVisible();
    expect([await answer.boundingBox(), await send.boundingBox()]).toEqual(before);
    await page.keyboard.press("Escape");
    // Auch der längste Satz trifft weder „In OBS abspielen“ noch dessen Hinweis.
    await answer.locator(".test-answer-text").evaluate((text) => {
      text.textContent = "ist aus, würde sonst bei den Personen der Liste greifen, wenn keine Regel darüber passt";
    });
    const left = (await answer.boundingBox())!;
    const right = (await send.boundingBox())!;
    const hint = (await page.locator("[data-rule-send-hint]").boundingBox())!;
    expect(right).toEqual(before[1]);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    expect(left.y + left.height).toBeLessThanOrEqual(hint.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator("[data-page-discard]").click();
  }
});

test("the answer names the rules above and follows the test values", async ({ page }) => {
  const add = async (name: string, all: object[]) => {
    const { alerts } = (await call<{ alerts: Array<{ id: number }> }>(page, "GET", "/alerts")).body;
    const made = await call<{ id: number }>(page, "POST", "/rules", { event_type: "channel.subscription.gift", name, enabled: true,
      priority: 0, conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts[0]!.id }] }], expected_revision: 0 });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id;
  };
  const one = await add("Genau ein Sub", [{ field: "twitch.total", op: "eq", value: 1 }]);
  const every = await add("Alle Geschenke", []);
  await page.reload();
  await openLine(page, "channel.subscription.gift");
  const answer = page.locator("[data-rule-answer]");
  const open = (id: number) => page.locator(`#rules [data-rule-id="${String(id)}"] .rule-info`).click();
  await open(every);
  await expect(answer).toHaveText("greift immer, wenn keine Regel darüber passt");
  await open(one);
  await expect(answer).toHaveText("würde greifen");
  await page.locator("[data-test-summary]").click();
  await page.getByRole("slider", { name: /Anzahl Subs/u }).fill("5");
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(answer).toHaveText("greift nicht: genau 1 verschenkten Sub");
});

test("a duplicated rule is saved directly below its original", async ({ page }) => {
  const seeded = await seedPreviewRules(page);
  await page.reload();
  await openLine(page);
  await openKind(page, "channel.cheer");
  const titles = page.locator("#rules .rule-row:not(.draft-row) .rule-title strong");
  const row = page.locator(`#rules [data-rule-id="${String(seeded.multi)}"]`);
  await expect(row).toBeVisible();
  const before = await titles.allTextContents();
  const original = await row.locator(".rule-title strong").innerText();
  await row.locator(".rule-menu summary").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(row.getByRole("button", { name: "Duplizieren" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#name")).toHaveValue(`${original} (Kopie)`);
  await expect(page.locator("#rules-editor-head")).toBeFocused();
  await expect(titles).toHaveText(before);
  await page.locator("[data-page-save]").click();
  const at = before.indexOf(original) + 1;
  const after = [...before.slice(0, at), `${original} (Kopie)`, ...before.slice(at)];
  await expect(titles).toHaveText(after);
  await expect(page.locator("[data-page-save]")).toBeDisabled();
  await page.reload();
  await openLine(page);
  await openKind(page, "channel.cheer");
  await expect(titles).toHaveText(after);
});

test("an open draft survives switching rules and can be checked without saving", async ({ page }) => {
  await seedPreviewRules(page);
  await page.reload();
  await openLine(page);
  await openKind(page, "channel.cheer");
  const rows = page.locator("#rules [data-rule-id]:not(.fallback-row):not([data-draft])");
  await rows.first().locator(".rule-info").click();
  const name = page.locator("#name");
  const saved = await name.inputValue();
  await name.fill("Offener Entwurf");
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.type()); void dialog.accept(); });
  await rows.nth(1).locator(".rule-info").click();
  await expect(name).not.toHaveValue("Offener Entwurf");
  await expect(rows.first().locator(".draft-mark")).toBeVisible();
  await expect(page.locator("[data-page-save-state]")).toHaveText("1 Regel ungespeichert");
  await rows.first().locator(".rule-info").click();
  await expect(name).toHaveValue("Offener Entwurf");

  // Die Prüfung nimmt den Entwurf, speichert ihn aber nicht; die Seite bleibt dabei stehen.
  const form = await page.locator("#rule-form").boundingBox();
  await expect(page.locator("[data-rule-answer]")).toHaveAttribute("aria-busy", "false");
  // Der Vergleich mit echten Ereignissen kommt erst mit dem Aufklappen; dabei ändert das Fenster seine Größe nicht.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/preview", async (route) => { await held; await route.continue(); });
  await page.locator("[data-rule-check]").click();
  await expect(page.locator("[data-rule-results]")).toContainText("Geprüft: ungespeicherter Entwurf");
  await expect(page.locator("[data-rule-history]")).toHaveText("Echte Ereignisse: wird geprüft …");
  const details = await page.locator(".test-pop").boundingBox();
  release();
  await expect(page.locator("[data-rule-history]")).toHaveText(/hätten gepasst|Noch keine/);
  expect(await page.locator(".test-pop").boundingBox()).toEqual(details);
  await page.unroute("**/preview");
  expect(await page.locator("#rule-form").boundingBox()).toEqual(form);
  expect(dialogs).toEqual([]);

  await page.reload();
  await expect.poll(() => dialogs).toEqual(["beforeunload"]);
  await openLine(page);
  await openKind(page, "channel.cheer");
  await rows.first().locator(".rule-info").click();
  await expect(name).toHaveValue(saved);
});

/** Fünf Bedingungen und 10 Ausgänge (mehr lässt der Server nicht zu); `rules-editor` räumt die Regel in `afterEach` mit den übrigen weg. */
async function seedBigRule(page: import("@playwright/test").Page, name: string): Promise<number> {
  return page.evaluate(async (name) => {
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as { alerts: Array<{ id: number }> };
    const response = await fetch("/api/c/4567/rules", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.cheer", name, enabled: true, priority: 0, cooldown_s: 60,
        cooldown_scope: "rule", text_override: null, always_actions: [], expected_revision: 0,
        conditions: { v: 1, all: [{ field: "twitch.bits", op: "gte", value: 5 }, { field: "twitch.bits", op: "lte", value: 500 },
          { field: "ctx.is_live", op: "eq", value: true }, { field: "ctx.message", op: "contains", value: "hallo" },
          { field: "ctx.role", op: "in", value: ["vip", "sub"] }] },
        choices: Array.from({ length: 10 }, (_, index) => ({ weight_pct: 10,
          actions: [{ type: "alert", alert_id: alerts[index % alerts.length]!.id }] })) }) });
    const rule = await response.json() as { id?: number; error?: string };
    if (rule.id === undefined) throw new Error(JSON.stringify(rule));
    return rule.id;
  }, name);
}

test("a big draft is checked and its result read with the keyboard alone", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text() + " " + message.location().url); });
  page.on("dialog", (dialog) => { void dialog.accept(); });
  const id = await seedBigRule(page, `Groß ${crypto.randomUUID().slice(0, 6)}`);
  await page.reload();
  await openView(page, "rules");
  await openLine(page);
  await openKind(page, "channel.cheer");
  await page.locator(`#rules [data-rule-id="${String(id)}"] .rule-info`).press("Enter");
  await page.locator("#name").fill("Groß, umbenannt");
  const check = page.locator("[data-rule-check]");
  await expect(page.locator("[data-rule-answer]")).toHaveText("greift nicht: nur wenn live");
  await expect(page.locator("[data-rule-answer]")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("#name")).toBeFocused();
  await check.press("Enter");
  const verdict = page.locator("[data-rule-verdict]");
  await expect(verdict).toBeFocused();
  await expect(verdict).toContainText("würde nicht greifen");
  const results = page.locator("[data-rule-results]");
  await expect(results.locator(".condition-result")).toHaveCount(5);
  await expect(results).toContainText("ab 5 Bits");
  await expect(results).toContainText("Rolle ist einer von VIP, Abonnent");
  // Vom Ergebnis mit Escape zurück an den Ausgangspunkt.
  await page.keyboard.press("Escape");
  await expect(verdict).toBeHidden();
  await expect(check).toBeFocused();
  // Der Text davor öffnet die Testwerte, Escape bringt auch dorthin zurück.
  await page.keyboard.press("Shift+Tab");
  const summary = page.locator("[data-test-summary]");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-force-choice] option")).toHaveCount(11);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(summary).toBeFocused();
  // Ohne Topfi-Gegenstelle antwortet der Testserver auf dessen Statusabfrage mit 503.
  expect(errors.filter((error) => !error.endsWith("/topfi/status"))).toEqual([]);
});

test("line names stay cut out of their lines, also with a draft on an unfolded track", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openKind(page, "channel.cheer");
  await page.locator("[data-new-rule]").click();
  await page.locator("#name").fill("Offener Entwurf");
  await page.locator("[data-show-plan]").click();
  const closed = page.locator(".plan-toggle[aria-expanded=false]:not([disabled])");
      while (await closed.count() > 0) await closed.first().click();
  const bare = await page.locator(".plan-label, .plan-name .draft-mark").evaluateAll((names) => names
    .filter((name) => getComputedStyle(name).backgroundColor === "rgba(0, 0, 0, 0)").map((name) => name.textContent));
  expect(bare).toEqual([]);
  await expect(page.locator(".plan-label")).toHaveCount(await page.locator("[data-line]").count());
});

test("eine Sub-Regel ohne Bedingungen spielt mit eigenen Testwerten als Resub im Overlay", async ({ page }) => {
  const doc = createStandardAlertDocument();
  const message = doc.layers.find((layer) => layer.id === "message");
  if (message?.type === "text") message.text = "{name} seit {months} Monaten";
  const alert = await call<{ id: number }>(page, "POST", "/alerts",
    { name: `Resub-Test ${crypto.randomUUID()}`, doc, expected_revision: 0 });
  expect(alert.status, JSON.stringify(alert.body)).toBe(201);
  await switchAlert(page, "main", alert.body.id, true);
  const rule = await call<{ id: number }>(page, "POST", "/rules", {
    event_type: "alertwerk.sub", name: `Sub ohne Bedingungen ${crypto.randomUUID()}`, enabled: true, priority: 0,
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alert.body.id }] }], expected_revision: 0
  });
  expect(rule.status, JSON.stringify(rule.body)).toBe(201);

  try {
    await page.reload();
    await openLine(page, "alertwerk.sub");
    await page.locator(`#rules [data-rule-id="${String(rule.body.id)}"] .rule-info`).click();
    const bar = page.locator("[data-rule-test-bar]");
    await expect(bar.locator("[data-rule-test-send]")).toHaveText("In OBS abspielen");
    await expect(bar.locator("[data-rule-answer]")).toHaveText(/^greift immer/u);
    await expect(bar.locator("[data-rule-check]")).toHaveCount(0);

    await bar.getByRole("button", { name: /^Testwerte einstellen/u }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('[data-test-kind="renewal"]').check();
    await dialog.getByRole("slider", { name: /Monate/u }).fill("12");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Testgast");
    await dialog.getByRole("button", { name: "Fertig" }).click();
    await expect(dialog).toHaveCount(0);

    const overlay = await openOverlay(page);
    await bar.locator("[data-rule-test-send]").click();
    await expect(overlay.locator("#canvas")).toContainText("Testgast seit 12 Monaten", { timeout: 15_000 });
    await overlay.close();
  } finally {
    // Erst die Regel, sie verweist auf den Alert; der ist gesperrt, solange er noch spielt.
    const current = (await call<{ rules: RuleApiItem[] }>(page, "GET", "/rules")).body.rules
      .find((item) => item.id === rule.body.id)!;
    await call(page, "DELETE", `/rules/${String(current.id)}`,
      { expected_revision: current.revision, expected_record_id: current.record_id });
    const stored = (await call<{ alerts: RuleApiItem[] }>(page, "GET", "/alerts")).body.alerts
      .find((item) => item.id === alert.body.id)!;
    await expect.poll(async () => (await call(page, "DELETE", `/alerts/${String(stored.id)}`,
      { expected_revision: stored.revision, expected_record_id: stored.record_id })).status, { timeout: 30_000 }).not.toBe(409);
  }
});
