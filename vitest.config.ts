import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.{ts,tsx}"],
    // Many tests start a dozen processes each. This is a ceiling for busy or small machines.
    testTimeout: 60_000,
    globalSetup: "packages/engine/test/setup.ts",
  },
});
