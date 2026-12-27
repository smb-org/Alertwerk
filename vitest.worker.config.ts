import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // No request of a test leaves the machine, see tests/worker/network-guard.ts.
        outboundService: () => new Response("outbound_disabled_in_tests", { status: 599 }),
        bindings: {
          ADMIN_TOKEN: "test-admin-token-for-worker-tests-32",
          SUPER_ADMIN_IDS: "9001",
          LINK_KEY: "test-link-key-for-worker-tests-32",
          SESSION_KEY: "test-session-key-for-worker-tests-32",
          TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          TWITCH_CLIENT_ID: "test-twitch-client-id",
          TWITCH_CLIENT_SECRET: "test-twitch-client-secret",
          EVENTSUB_SECRET: "test-eventsub-secret-for-worker-tests",
          TOPFI_ALLOWED_ORIGINS: "https://topfi.example",
          PUBLIC_BASE_URL: "https://alertwerk.test",
          TEST_MODE: "1"
        }
      }
    })
  ],
  test: {
    include: ["tests/worker/**/*.test.ts"],
    setupFiles: ["./tests/worker/network-guard.ts"],
    testTimeout: 15_000,
    fileParallelism: false
  }
});
