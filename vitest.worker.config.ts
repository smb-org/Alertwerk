import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ADMIN_TOKEN: "test-admin-token-for-worker-tests-32",
          SUPER_ADMIN_IDS: "9001",
          LINK_KEY: "test-link-key-for-worker-tests-32",
          SESSION_KEY: "test-session-key-for-worker-tests-32",
          TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          TOPFI_ALLOWED_ORIGINS: "https://topfi.example",
          PUBLIC_BASE_URL: "https://alertwerk.test",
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
