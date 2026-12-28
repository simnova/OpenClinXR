import { setImmediate } from "node:timers/promises";
import { afterAll } from "vitest";

// React runs queued work in a later immediate. If jsdom closes first, that work throws
// "window is not defined" and fails a run whose tests all passed, so let the queue empty.
afterAll(async () => {
  for (let turn = 0; turn < 20; turn += 1) await setImmediate();
});
