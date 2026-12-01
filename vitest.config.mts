import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // One ~750MB Postgres-WASM instance per worker; the default per-core
    // pool swaps on dev machines.
    pool: "forks",
    maxWorkers: 4,
    // The setup hook (PGlite boot/reset) can be as expensive as the test
    // itself; give loaded machines and CI runners headroom beyond the 5s
    // default.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
