import { setImmediate } from "node:timers/promises";
import { configure } from "@testing-library/react";
import { afterAll } from "vitest";

// React runs queued work in a later immediate. If jsdom closes first, that work throws
// "window is not defined" and fails a run whose tests all passed, so let the queue empty.
afterAll(async () => {
  for (let turn = 0; turn < 20; turn += 1) await setImmediate();
});

// A full page can take several seconds to render on a busy CI machine; the default wait is one second.
configure({ asyncUtilTimeout: 15_000 });
