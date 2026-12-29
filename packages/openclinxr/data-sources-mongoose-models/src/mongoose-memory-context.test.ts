import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMongooseMemoryTestContext, mongoMemoryServerTestOptions } from "./mongoose-memory-context.js";

const ROOT_PACKAGE = new URL("../../../../package.json", import.meta.url);

describe("Mongoose memory test context", () => {
  it("keeps MongoDB startup tolerant under parallel package test load", () => {
    expect(mongoMemoryServerTestOptions.instance.launchTimeout).toBeGreaterThanOrEqual(60_000);
  });

  it("starts the MongoDB version that the install step downloads", async () => {
    const root = JSON.parse(readFileSync(ROOT_PACKAGE, "utf8")) as { config: { mongodbMemoryServer: { version: string } } };
    const context = await createMongooseMemoryTestContext();
    try {
      const info = await context.mongoose.connection.db?.admin().serverInfo();
      expect(info?.["version"]).toBe(root.config.mongodbMemoryServer.version);
    } finally {
      await context.close();
    }
  });
});
