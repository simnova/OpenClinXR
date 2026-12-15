import { describe, expect, it, vi } from "vitest";
import { settleDurableStoreCall } from "./provider-support.js";

const flush = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
};

describe("durable store failure signaling", () => {
  it("warns once without throwing into the runtime path when an async store call rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(() => settleDurableStoreCall(Promise.reject(new Error("durable store offline")))).not.toThrow();
    await flush();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[openclinxr:scenario-runtime] durable store call failed:",
      "durable store offline",
    );
    warn.mockRestore();
  });
});
