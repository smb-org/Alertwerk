import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

/**
 * Wie `test` aus Playwright, aber die Seite verwirft ihre Umleitungen am Testende.
 * Ein Route-Callback mit `route.fetch()` kann beim Ende noch laufen; ohne das meldet Playwright
 * „route.fetch: Test ended“ und der Test wird ohne Grund rot. `ignoreErrors` wartet auf die
 * laufenden Callbacks und schluckt deren Fehler.
 */
export const test = base.extend({
  page: async ({ page }, provide) => {
    await provide(page);
    if (page.isClosed()) return;
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});
