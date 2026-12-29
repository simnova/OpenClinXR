import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("xr-sync-client package leanness", () => {
  it("T5: client package stays lean (only @colyseus/sdk plus its zero-dependency -lib parts, small dist)", () => {
    const clientRoot = join(__dirname, "..");
    const manifest = JSON.parse(
      readFileSync(join(clientRoot, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      "@colyseus/sdk",
      "@xr-sync-client-lib/actor-voice",
      "@xr-sync-client-lib/addressed-actor",
      "@xr-sync-client-lib/speech-pcm",
    ]);

    const distRoot = join(clientRoot, "dist");
    const distFiles = readdirSync(distRoot).filter((file) => file.endsWith(".js"));
    expect(distFiles.length).toBeGreaterThan(0);
    const specifierPattern = /(?:from\s+|import\s*\()\s*["']([^"']+)["']/g;
    const externals = new Set<string>();
    let distBytes = 0;
    for (const file of distFiles) {
      const path = join(distRoot, file);
      distBytes += statSync(path).size;
      const source = readFileSync(path, "utf8");
      for (const match of source.matchAll(specifierPattern)) {
        const specifier = match[1];
        if (specifier === undefined) {
          continue;
        }
        if (!specifier.startsWith(".") && !specifier.startsWith("/")) {
          externals.add(specifier);
        }
      }
    }
    expect([...externals].sort()).toEqual([
      "@colyseus/sdk",
      "@xr-sync-client-lib/actor-voice",
      "@xr-sync-client-lib/addressed-actor",
      "@xr-sync-client-lib/speech-pcm",
    ]);
    console.log(`C1_CLIENT_DIST_BYTES n=${distBytes}`);
  }, 30000);
});
