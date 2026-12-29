import { describe, expect, it, vi } from "vitest";
import { resolveApiStartupFromEnvironment } from "@openclinxr/rest";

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

  it("warns once in hosted mode when in-memory storage is used, and still starts", async () => {
    const memoryStartup = { mode: "memory" };
    const log = vi.fn();

    await expect(resolveApiStartupFromEnvironment({
      env: { OPENCLINXR_HOSTED: "1" },
      createMemoryStartup: () => memoryStartup,
      mongoBootSpecifier: "mongo-boot",
      importMongoBoot: vi.fn(),
      logPrefix: "OpenClinXR API persistence mode",
      log,
    })).resolves.toBe(memoryStartup);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("exam codes and records are lost when the server stops"));
  });

  it("does not warn in local in-memory mode or hosted MongoDB mode", async () => {
    const localLog = vi.fn();
    await resolveApiStartupFromEnvironment({
      env: {},
      createMemoryStartup: () => ({ mode: "memory" }),
      mongoBootSpecifier: "mongo-boot",
      importMongoBoot: vi.fn(),
      logPrefix: "OpenClinXR API persistence mode",
      log: localLog,
    });
    expect(localLog).not.toHaveBeenCalled();

    const hostedLog = vi.fn();
    const mongoStartup = { mode: "mongodb" };
    await expect(resolveApiStartupFromEnvironment({
      env: { OPENCLINXR_HOSTED: "1", OPENCLINXR_PERSISTENCE: "mongodb" },
      createMemoryStartup: () => ({ mode: "memory" }),
      mongoBootSpecifier: "mongo-boot",
      importMongoBoot: async () => ({
        createBootedOpenClinXrApiStartup: async () => ({ startup: mongoStartup, boot: { mode: "mongodb" } }),
      }),
      logPrefix: "OpenClinXR API persistence mode",
      log: hostedLog,
    })).resolves.toBe(mongoStartup);
    expect(hostedLog).toHaveBeenCalledTimes(1);
    expect(hostedLog.mock.calls[0]?.[0]).not.toContain("lost when the server stops");
  });

  it("warns in hosted mode when MongoDB falls back to memory", async () => {
    const log = vi.fn();
    const memoryStartup = { mode: "memory" };
    await expect(resolveApiStartupFromEnvironment({
      env: { OPENCLINXR_HOSTED: "1", OPENCLINXR_PERSISTENCE: "mongodb" },
      createMemoryStartup: () => ({ mode: "unused" }),
      mongoBootSpecifier: "mongo-boot",
      importMongoBoot: async () => ({
        createBootedOpenClinXrApiStartup: async () => ({
          startup: memoryStartup,
          boot: { mode: "memory", fallbackReason: "mongodb unavailable" },
        }),
      }),
      logPrefix: "OpenClinXR API persistence mode",
      log,
    })).resolves.toBe(memoryStartup);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[1]?.[0]).toContain("exam codes and records are lost when the server stops");
  });
});
