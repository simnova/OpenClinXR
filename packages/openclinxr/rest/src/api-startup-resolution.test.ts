import { describe, expect, it, vi } from "vitest";
import { resolveApiStartupFromEnvironment } from "./api-startup-resolution.js";

describe("API startup resolution", () => {
  it("uses the in-memory composition without loading MongoDB by default", async () => {
    const importMongoBoot = vi.fn();
    const memoryStartup = { mode: "memory" };

    await expect(resolveApiStartupFromEnvironment({
      env: {},
      createMemoryStartup: () => memoryStartup,
      mongoBootSpecifier: "mongo-boot",
      importMongoBoot,
      logPrefix: "OpenClinXR API persistence mode",
    })).resolves.toBe(memoryStartup);
    expect(importMongoBoot).not.toHaveBeenCalled();
  });

  it("loads MongoDB boot, forwards options, and reports fallback detail", async () => {
    const startup = { mode: "mongodb" };
    const createBootedOpenClinXrApiStartup = vi.fn(async () => ({
      startup,
      boot: { mode: "memory", fallbackReason: "mongodb unavailable" },
    }));
    const log = vi.fn();
    const env = { OPENCLINXR_PERSISTENCE: "mongodb" };
    const mongoOptions = { realtimeVoiceGatewayPosture: { mode: "local" } };

    await expect(resolveApiStartupFromEnvironment({
      env,
      createMemoryStartup: () => ({ mode: "memory" }),
      mongoBootSpecifier: "mongo-boot",
      importMongoBoot: async () => ({ createBootedOpenClinXrApiStartup }),
      mongoOptions,
      logPrefix: "OpenClinXR Bun API persistence mode",
      log,
    })).resolves.toBe(startup);
    expect(createBootedOpenClinXrApiStartup).toHaveBeenCalledWith(env, mongoOptions);
    expect(log).toHaveBeenCalledWith(
      "OpenClinXR Bun API persistence mode: memory (fallback: mongodb unavailable)",
    );
  });
});
