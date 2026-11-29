/* global process */
/// <reference types="node" />
import { defineConfig, devices } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:22175",
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"]
  },
  webServer: {
    command: "node scripts/start-e2e-server.mjs",
    url: "http://localhost:22175/health",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      TEST_MODE: "1",
      SESSION_KEY: "test-session-key-with-no-production-value",
      LINK_KEY: "test-link-key-with-no-production-value",
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      PUBLIC_BASE_URL: "http://localhost:22175",
      XDG_CONFIG_HOME: process.env.ALERTWERK_WRANGLER_CONFIG_HOME ?? join(tmpdir(), "alertwerk-wrangler-config"),
      XDG_CACHE_HOME: process.env.ALERTWERK_WRANGLER_CACHE_HOME ?? join(tmpdir(), "alertwerk-wrangler-cache")
    }
  }
});
