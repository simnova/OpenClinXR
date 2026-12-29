import { mongoMemoryServerTestOptions } from "@cellix/server-mongodb-memory-mock";
import { describe, expect, it } from "vitest";

describe("MongoDB memory test context", () => {
  it("keeps MongoDB startup tolerant under parallel package test load", () => {
    expect(mongoMemoryServerTestOptions.instance.launchTimeout).toBeGreaterThanOrEqual(60_000);
  });
});
