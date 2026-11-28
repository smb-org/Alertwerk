import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ADMIN_TOKEN: "test-admin-token",
          STAGE_TOKEN: "test-stage-token",
          OVERLAY_TOKEN: "test-overlay-token",
          GOAL_TOKEN: "test-goal-token",
          TOPFI_BASE_URL: "https://topfi.example",
          TOPFI_API_KEY: "test-topfi-api-key",
          TOPFI_WIDGET_KEY: "test-widget-key",
          TEST_MODE: "1"
        }
      }
    })
  ],
  test: {
    include: ["tests/worker/**/*.test.ts"],
    testTimeout: 15_000
  }
});
