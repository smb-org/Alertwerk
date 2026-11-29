import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/settings/**/*.test.ts"],
    testTimeout: 10_000
  }
});
