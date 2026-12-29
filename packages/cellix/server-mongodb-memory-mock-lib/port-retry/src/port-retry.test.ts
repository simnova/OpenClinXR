import { describe, expect, it, vi } from "vitest";
import { createMongoMemoryServerWithPortRetry } from "@server-mongodb-memory-mock-lib/port-retry";

describe("MongoDB memory server port-collision retry", () => {
  it("starts again with a fresh port when the probed port is taken before mongod binds", async () => {
    let calls = 0;
    const create = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('Port "63150" already in use');
      }
      return "server";
    });

    await expect(createMongoMemoryServerWithPortRetry(create)).resolves.toBe("server");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("does not retry an unrelated startup error", async () => {
    const create = vi.fn(async (): Promise<string> => {
      throw new Error("mongod binary not found");
    });

    await expect(createMongoMemoryServerWithPortRetry(create)).rejects.toThrow("mongod binary not found");
    expect(create).toHaveBeenCalledTimes(1);
  });
});
