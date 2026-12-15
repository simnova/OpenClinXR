import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { ComposedApiApp } from "./api-application.js";
import { parsePort } from "./port.js";
import { registerApiSignalHandlers } from "./process-lifecycle.js";

describe("API process configuration", () => {
  it.each([
    [undefined, 3000],
    ["1", 1],
    ["3000", 3000],
    ["65535", 65535],
  ])("parses PORT %j", (value, expected) => {
    expect(parsePort(value)).toBe(expected);
  });

  it.each(["0", "65536", "1.5", "NaN", "", " 3000", "3000 "])(
    "rejects invalid PORT %j with the name and value",
    (value) => {
      expect(() => parsePort(value)).toThrow(`PORT must be an integer from 1 to 65535; received ${JSON.stringify(value)}`);
    },
  );
});

describe("API signal shutdown", () => {
  it("closes the HTTP server, shuts down the app once, and exits zero", async () => {
    const emitter = new EventEmitter();
    const closeServer = vi.fn(async () => undefined);
    const shutdown = vi.fn(async () => undefined);
    const exit = vi.fn();
    const processLike = Object.assign(emitter, { exit });

    registerApiSignalHandlers({
      process: processLike,
      app: {} as ComposedApiApp,
      closeServer,
      shutdownApiApp: shutdown,
    });

    emitter.emit("SIGTERM");
    emitter.emit("SIGINT");

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(closeServer).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it("exits one when shutdown rejects", async () => {
    const emitter = new EventEmitter();
    const exit = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    registerApiSignalHandlers({
      process: Object.assign(emitter, { exit }),
      app: {} as ComposedApiApp,
      closeServer: async () => undefined,
      shutdownApiApp: async () => {
        throw new Error("mongo close failed");
      },
    });
    emitter.emit("SIGTERM");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
