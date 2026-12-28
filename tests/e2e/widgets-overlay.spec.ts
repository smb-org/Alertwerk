import type { Page } from "@playwright/test";
import { overlaySceneFit } from "../../src/stage";
import { widgetKindInfo, type WidgetItem, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

interface Shown { scene: { w: number; h: number }; items: WidgetItem[] }

/** Meldet die Seite an; danach ruft `api` die Routen des Kanals auf wie das Dashboard. */
async function signIn(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
}

async function api(page: Page, method: string, path: string, body?: unknown): Promise<unknown> {
  const result = await page.evaluate(async ({ method, path, body }) => {
    const response = await fetch(`/api/c/4567${path}`, { method,
      ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }) });
    return { status: response.status, text: await response.text() };
  }, { method, path, body });
  expect(result.status, `${method} ${path}: ${result.text}`).toBeLessThan(300);
  return result.text ? JSON.parse(result.text) : null;
}

/** Der Kanal gehört allen Specs, und von Hot Words gibt es höchstens eines. */
async function removeWidgets(page: Page): Promise<void> {
  const { widgets } = await api(page, "GET", "/widgets") as { widgets: WidgetView[] };
  for (const widget of widgets) {
    await api(page, "DELETE", `/widgets/${String(widget.id)}`,
      { expected_revision: widget.revision, expected_record_id: widget.record_id });
  }
}

test.afterEach(async ({ page }) => { await removeWidgets(page); });

test("an overlay page shows a widget until it is hidden", async ({ page, context }) => {
  await signIn(page);
  await removeWidgets(page);
  const widget = await api(page, "POST", "/widgets", { kind: "hot_words", name: "Wörter im Test" }) as WidgetView;
  const { links } = await api(page, "GET", "/links") as { links: { overlay: string } };

  const overlay = await context.newPage();
  const messages: Shown[] = [];
  overlay.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" || !payload.startsWith("{")) return;
    const message = JSON.parse(payload) as Shown & { t: string };
    if (message.t === "widgets") messages.push(message);
  }));
  const shown = overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`);
  // Jede geladene Seite bekommt den Stand, auch den leeren; erst dann sagt „kein Widget“ etwas aus.
  const load = async (go: () => Promise<unknown>) => {
    const before = messages.length;
    await go();
    await expect.poll(() => messages.length).toBeGreaterThan(before);
  };
  await load(() => overlay.goto(links.overlay));
  await expect(shown).toHaveCount(0);

  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect(shown).toBeVisible();
  await expect(shown).toContainText("Wörter im Test");
  await expect(shown).toContainText("Schreib ein Wort in den Chat");

  // Der Platz in der Szene, die mittig und ganz in das Fenster passt.
  const { size } = widgetKindInfo("hot_words")!;
  const expectInPlace = async () => {
    const { scene } = messages.at(-1)!;
    const viewport = overlay.viewportSize()!;
    const fit = overlaySceneFit(viewport, scene);
    const width = widget.place.sw / 100 * scene.w * fit.scale;
    const expected = [fit.left + widget.place.x / 100 * scene.w * fit.scale,
      fit.top + widget.place.y / 100 * scene.h * fit.scale, width, width * size.h / size.w];
    await expect.poll(async () => {
      const box = await shown.boundingBox();
      if (!box) return null;
      return [box.x, box.y, box.width, box.height].every((value, index) => Math.abs(value - expected[index]!) < 1)
        ? "in place" : JSON.stringify({ box, expected });
    }).toBe("in place");
  };
  await expectInPlace();
  // Höher als die Szene und breiter als sie: beide Male bleibt ein Rand, einmal oben, einmal links.
  for (const viewport of [{ width: 800, height: 900 }, { width: 1500, height: 500 }]) {
    await overlay.setViewportSize(viewport);
    await expectInPlace();
  }

  await load(() => overlay.reload());
  await expect(shown).toContainText("Wörter im Test");
  await expectInPlace();

  await api(page, "POST", `/widgets/${String(widget.id)}/hide`);
  await expect(shown).toHaveCount(0);
  await load(() => overlay.reload());
  await expect(shown).toHaveCount(0);
});
