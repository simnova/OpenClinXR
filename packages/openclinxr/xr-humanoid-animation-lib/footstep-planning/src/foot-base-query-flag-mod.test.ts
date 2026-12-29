import { afterEach, describe, expect, it } from "vitest";
import { readFootBaseEnabled } from "@xr-humanoid-animation-lib/footstep-planning";

function setSearch(search: string): void {
  (globalThis as unknown as { window?: unknown }).window = { location: { search } };
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe("foot-base query flag", () => {
  it("opts out only on exactly footBase=0", () => {
    setSearch("?footBase=1");
    expect(readFootBaseEnabled()).toBe(true);
    setSearch("");
    expect(readFootBaseEnabled()).toBe(true);
    setSearch("?footBase=0");
    expect(readFootBaseEnabled()).toBe(false);
    setSearch("?footBase=1&footstepPlan=1");
    expect(readFootBaseEnabled()).toBe(true);
    setSearch("?footBase=0&footstepPlan=1");
    expect(readFootBaseEnabled()).toBe(false);
  });
});
