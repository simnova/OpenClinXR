import { collectPaidProviderPolicyFiles, packageExportSurface, scanWorkspaceStationRoles } from "@architecture-rules-lib/checks";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("workspace scans", () => {
  let root = "";
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-scans-")));
    write("packages/openclinxr/voice/package.json", JSON.stringify({ name: "@openclinxr/voice", exports: { ".": "./src/index.ts" }, dependencies: { zod: "1", ajv: "1" }, devDependencies: { ajv: "1" } }));
    write("packages/openclinxr/voice/src/index.ts", 'export const start = 1;\nexport type Tone = "calm";\n');
    write("packages/openclinxr/voice/src/a-second-file.ts", 'import { z } from "zod";\nvoid z;\n');
    write("packages/openclinxr/room/package.json", JSON.stringify({ name: "@openclinxr/room", exports: { ".": "./src/index.ts" } }));
    write("packages/openclinxr/room/src/index.ts", "export const wall = 1;\n");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists each package's sources and dependencies once, in order", () => {
    const found = scanWorkspaceStationRoles(root);
    expect(found.map((p) => p.name)).toEqual(["@openclinxr/room", "@openclinxr/voice"]);
    expect(found[1]?.dependencies).toEqual(["ajv", "zod"]);
    expect(found[1]?.sources).toEqual([
      { file: "packages/openclinxr/voice/src/a-second-file.ts", specifiers: ["zod"] },
      { file: "packages/openclinxr/voice/src/index.ts", specifiers: [] },
    ]);
  });

  it("counts the names each package publishes, types included", () => {
    expect([...packageExportSurface(root)]).toEqual([["@openclinxr/room", 1], ["@openclinxr/voice", 2]]);
  });

  it("scans the repository's sources, manifests and settings for paid providers, each file once", () => {
    const files = collectPaidProviderPolicyFiles();
    expect(files).toEqual(expect.arrayContaining(["package.json", "turbo.json", "packages/openclinxr/xr-scene/src/index.ts"]));
    expect(new Set(files).size).toBe(files.length);
    expect(files.indexOf("package.json")).toBeLessThan(files.indexOf("turbo.json"));
  });
});
