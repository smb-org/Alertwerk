/* global process */
/// <reference types="node" />
import { defineConfig, devices } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

const requested = Number(process.env.E2E_PORT);
const port = Number.isInteger(requested) && requested >= 1024 && requested <= 65535 ? requested : 22175;

export default defineConfig({
  testDir: "./tests/e2e",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  snapshotPathTemplate: ".gstack/tmp/shots-baseline/{arg}{ext}",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"]
  },
  webServer: {
    command: "node scripts/start-e2e-server.mjs",
    url: `http://localhost:${port}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    // Ohne das beendet Playwright den Server mit SIGKILL, und der Testordner bleibt liegen.
    gracefulShutdown: { signal: "SIGTERM", timeout: 20_000 },
    env: {
      E2E_PORT: String(port),
      TEST_MODE: "1",
      SESSION_KEY: "test-session-key-with-no-production-value",
      LINK_KEY: "test-link-key-with-no-production-value",
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      PUBLIC_BASE_URL: `http://localhost:${port}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-two.example",
      XDG_CONFIG_HOME: process.env.ALERTWERK_WRANGLER_CONFIG_HOME ?? join(tmpdir(), "alertwerk-wrangler-config"),
      XDG_CACHE_HOME: process.env.ALERTWERK_WRANGLER_CACHE_HOME ?? join(tmpdir(), "alertwerk-wrangler-cache")
    }
  }
});
