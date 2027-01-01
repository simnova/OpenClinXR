import { setImmediate } from "node:timers/promises";
import { afterAll } from "vitest";

/**
 * Shared jsdom globals for the React + antd admin tests. antd components use
 * matchMedia and ResizeObserver which jsdom does not implement. Harmless in the
 * node-env three.js suites (only defines globals when absent).
 */
if (typeof globalThis.matchMedia !== "function") {
  Object.defineProperty(globalThis, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === "undefined") {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

// React runs queued work in a later immediate. If jsdom closes first, that work throws
// "window is not defined" and fails a run whose tests all passed, so let the queue empty.
afterAll(async () => {
  for (let turn = 0; turn < 20; turn += 1) await setImmediate();
});
