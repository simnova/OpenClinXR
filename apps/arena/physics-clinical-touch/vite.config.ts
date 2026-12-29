import { defineConfig } from "vitest/config";

export default defineConfig({
  // Arena page only: bind loopback, never an external interface.
  server: {
    host: "127.0.0.1",
    strictPort: false,
  },
  build: {
    // The Rapier WASM bundle is large; the warning limit is not a quality gate here.
    chunkSizeWarningLimit: 4000,
  },
});
