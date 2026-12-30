import { openView } from "./navigation";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

async function open(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await openView(page, "topfi");
}

test.afterEach(async ({ page }) => {
  await page.evaluate(() => fetch("/api/c/4567/topfi/secrets", {
    method: "DELETE", headers: { "content-type": "application/json" }, body: "{}"
  }));
});

test("an open overlay shows the widget only while the delegation is on", async ({ page, context }) => {
  // Das Widget kommt aus dem Test, nichts geht an einen echten Dienst.
  await context.route(/^https:\/\/topfi(-two)?\.example\//u, (route) => route.fulfill({ contentType: "text/html", body: "<p>Widget</p>" }));
  await open(page);
  const saveSecrets = async (widgetOrigin: string) => {
    await page.getByLabel("Overlay-URL", { exact: true }).fill(`${widgetOrigin}/widget#key=fixture-widget-key`);
    // Die Zugangsdaten sind zugeklappt, sobald welche gespeichert sind.
    const secrets = page.locator("[data-topfi-secrets]");
    if (await secrets.getAttribute("open") === null) await secrets.locator("summary").click();
    await page.getByLabel("API-URL", { exact: true }).fill(widgetOrigin);
    await page.getByLabel("API-Key", { exact: true }).fill("fixture-api-key");
    await page.getByRole("button", { name: "Zugangsdaten speichern" }).click();
    await expect(page.getByLabel("API-Key", { exact: true })).toHaveValue("");
  };
  await saveSecrets("https://topfi.example");
  const chip = page.locator("[data-topfi-status]");
  await expect(chip).toHaveText("Delegation ist aus");

  const overlayUrl = await page.evaluate(async () =>
    (await (await fetch("/api/c/4567/links")).json() as { links: { overlay: string } }).links.overlay);
  const overlay = await context.newPage();
  let loads = 0;
  overlay.on("load", () => { loads += 1; });
  await overlay.goto(overlayUrl);
  const widget = overlay.locator("iframe#topfi");
  const setDelegation = async (enabled: boolean) => {
    await page.getByRole("checkbox", { name: "Delegation aktiv" }).setChecked(enabled);
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(page.locator("[data-page-save]")).toBeDisabled();
    await expect(chip).toHaveText(enabled ? "Noch nicht geprüft" : "Delegation ist aus");
  };
  await expect(page.locator("[data-shell-status]")).toContainText("Overlay verbunden", { timeout: 20_000 });
  await expect(widget).toHaveCount(0);

  // Mit einer Herkunft von Topfi, mit der sie nicht ausgeliefert wurde, lädt sich die Overlay-Seite genau einmal neu.
  await setDelegation(true);
  await expect(widget).toHaveAttribute("src", /^https:\/\/topfi\.example\/widget#key=fixture-widget-key&/u, { timeout: 15_000 });
  await expect(overlay.frameLocator("iframe#topfi").getByText("Widget")).toBeVisible();
  expect(loads).toBe(2);

  await setDelegation(false);
  await expect(widget).toHaveCount(0);
  await setDelegation(true);
  await expect(overlay.frameLocator("iframe#topfi").getByText("Widget")).toBeVisible();
  await expect(widget).toHaveCount(1);
  // Mit dieser Herkunft ist die Seite jetzt ausgeliefert, sie bleibt stehen.
  expect(loads).toBe(2);
  const placement = (target: Page) => target.locator("#topfi-canvas").evaluate((element) => {
    const { width, height, transform, zIndex } = getComputedStyle(element);
    return { width, height, transform, zIndex, first: element === document.body.firstElementChild };
  });
  const recreated = await placement(overlay);

  await saveSecrets("https://topfi-two.example");
  await expect(widget).toHaveAttribute("src", /^https:\/\/topfi-two\.example\/widget#/u, { timeout: 15_000 });
  await expect(overlay.frameLocator("iframe#topfi").getByText("Widget")).toBeVisible();
  expect(loads).toBe(3);
  // Der im Dokument neu erzeugte Rahmen liegt genauso wie der vom Server gelieferte.
  expect(recreated).toEqual(await placement(overlay));

  page.once("dialog", (dialog) => { void dialog.dismiss(); });
  const stored = page.locator("[data-topfi-secrets]");
  if (await stored.getAttribute("open") === null) await stored.locator("summary").click();
  await page.getByRole("button", { name: "Zugangsdaten entfernen" }).click();
  await expect(widget).toHaveCount(1);
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await page.getByRole("button", { name: "Zugangsdaten entfernen" }).click();
  await expect(page.getByText("Zugangsdaten entfernt.")).toBeVisible();
  await expect(chip).toHaveText("Nicht eingerichtet");
  await expect(widget).toHaveCount(0);

  const settled = loads;
  await overlay.reload();
  await expect(widget).toHaveCount(0);
  await overlay.waitForTimeout(3_000);
  expect(loads).toBe(settled + 1);
});
