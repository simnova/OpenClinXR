import { defineConfig } from "vitest/config";

// Plain node defaults; importing @cellix/config-vitest/node here would cycle
// (the owner builds on this part).
export default defineConfig({
  test: {
    environment: "node",
    include: ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "tests/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
    exclude: ["**/node_modules/**", "src/archunit-tests/**", "**/dist/**", "**/coverage/**"],
    testTimeout: 5000,
  },
});
