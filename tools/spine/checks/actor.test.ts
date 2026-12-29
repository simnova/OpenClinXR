import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO } from "../lib.js";
import { resolveActorDistFile } from "./actor.js";

const DIST = join(REPO, "apps/ui-xr/dist");

describe("actor check static server paths", () => {
  it("serves good dist paths inside the dist folder", () => {
    expect(resolveActorDistFile("/index.html")).toBe(join(DIST, "index.html"));
    expect(resolveActorDistFile("/generated-humanoids/mpfb-gown-ed-robert-hayes.glb")).toBe(
      join(DIST, "generated-humanoids/mpfb-gown-ed-robert-hayes.glb"),
    );
  });

  it.each([
    "/../package.json",
    "/../../etc/passwd",
    "/generated-humanoids/../../server-secret.txt",
    "/..\\package.json",
    "/bad\u0000name.html",
    "/%2e%2e/package.json",
  ])("refuses the traversal path %j", (badPath) => {
    const decoded = (() => {
      try {
        return decodeURIComponent(badPath);
      } catch {
        return badPath;
      }
    })();
    expect(resolveActorDistFile(decoded)).toBeNull();
  });
});
