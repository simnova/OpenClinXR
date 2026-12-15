import { describe, expect, it } from "vitest";
import { bootApiPersistence } from "./api-mongo-boot.js";

const unreachableMongo = "mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=100&connectTimeoutMS=100";

describe("API Mongo persistence boot", () => {
  it("fails closed when explicitly selected MongoDB cannot connect", async () => {
    await expect(bootApiPersistence({
      OPENCLINXR_PERSISTENCE: "mongodb",
      MONGODB_URI: unreachableMongo,
    })).rejects.toThrow("mongodb_connect_failed:connect ECONNREFUSED 127.0.0.1:1");
  });

  it("allows an explicit development memory fallback", async () => {
    const boot = await bootApiPersistence({
      OPENCLINXR_PERSISTENCE: "mongodb",
      OPENCLINXR_PERSISTENCE_ALLOW_MEMORY_FALLBACK: "1",
      MONGODB_URI: unreachableMongo,
    });

    expect(boot.mode).toBe("memory");
    expect(boot.fallbackReason).toContain("mongodb_connect_failed:connect ECONNREFUSED 127.0.0.1:1");
    await boot.close();
  });
});
