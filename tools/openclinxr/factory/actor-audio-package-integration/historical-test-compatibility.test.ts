import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const root = new URL("../../../../", import.meta.url);
it("the root runner retains only the two named historical source/report exclusions", () => {
  const config = readFileSync(new URL("vitest.config.ts", root), "utf8");
  expect(config).toContain("audible-lip-sync-proof/capture.test.mjs");
  expect(config).toContain("audible-lip-sync-proof/source-wiring.test.mjs");
  expect(config).not.toMatch(/audible-lip-sync-proof\/(?:\*|\*\*)/);
  expect(config).toContain("nodeConfig");
  const appConfig = readFileSync(new URL("apps/ui-xr/vitest.config.ts", root), "utf8");
  expect(appConfig).toContain("actor-audio-compat");
});
it("old importer aliases delegate to actual admitted factory and its public helpers", () => {
  const facade = readFileSync(new URL("apps/ui-xr/tests/actor-audio-compat.ts", root), "utf8");
  expect(facade).toMatch(/import\s*\{\s*createActorAudioRuntime\s*\}\s*from\s*["']@openclinxr\/xr-dialogue\/actor-audio-runtime["']/);
  const reExport = facade.match(/export\s*\{([^}]*)\}\s*from\s*["']@openclinxr\/xr-dialogue\/actor-audio-runtime["']/);
  expect(reExport).not.toBeNull();
  const names = (reExport?.[1] ?? "").split(",").map((n) => n.trim());
  expect(names).toEqual(expect.arrayContaining(["convertRhubarb", "createAudioSpeechClock", "createPlayback", "cuesAdmissible", "decodePcm16MonoWav"]));
  expect(facade).not.toMatch(/new\s+Map\s*\(|createBufferSource\s*\(|Object\.defineProperty\s*\(/);
});
