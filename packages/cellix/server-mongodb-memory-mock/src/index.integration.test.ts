import { readFileSync } from "node:fs";
import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";
import { describe, expect, it } from "vitest";

const ROOT_PACKAGE = new URL("../../../../package.json", import.meta.url);

describe("MongoDB memory test context", () => {
  it("starts the MongoDB version that the install step downloads", async () => {
    const root = JSON.parse(readFileSync(ROOT_PACKAGE, "utf8")) as { config: { mongodbMemoryServer: { version: string } } };
    const context = await createMongoMemoryTestContext();
    try {
      const info = await context.db.admin().serverInfo();
      expect(info?.["version"]).toBe(root.config.mongodbMemoryServer.version);
    } finally {
      await context.close();
    }
  });
});
