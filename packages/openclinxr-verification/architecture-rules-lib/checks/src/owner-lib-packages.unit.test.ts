import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ownerLibViolations } from "@architecture-rules-lib/checks";

/**
 * RI11: temp-fixture tests moved from architecture-rules
 * `public-interface-boundaries.test.ts` ("only the owner uses a -lib
 * package") into the owning checks part. Same inputs and expected values.
 * The live-repo assertions stay in the archunit test.
 */

const libTemps: string[] = [];

function libRepo(changes: Record<string, unknown> = {}): { root: string; files: string[] } {
  const root = mkdtempSync(join(tmpdir(), "owner-lib-"));
  libTemps.push(root);
  const all: Record<string, unknown> = {
    "packages/openclinxr/rooms/package.json": { name: "@openclinxr/rooms", dependencies: { "@rooms-lib/cache": "workspace:*" } },
    "packages/openclinxr/rooms/src/index.ts": 'import { read } from "@rooms-lib/cache";\n',
    "packages/openclinxr/rooms-lib/cache/package.json": { name: "@rooms-lib/cache", private: true, dependencies: { "@rooms-lib/keys": "workspace:*" } },
    "packages/openclinxr/rooms-lib/cache/src/index.ts": 'export * from "@rooms-lib/keys";\n',
    "packages/openclinxr/rooms-lib/keys/package.json": { name: "@rooms-lib/keys", private: true },
    "packages/openclinxr/other/package.json": { name: "@openclinxr/other" },
    ...changes,
  };
  const files = Object.keys(all).filter((file) => all[file] !== undefined);
  for (const file of files) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    const value = all[file];
    writeFileSync(join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  }
  return { root, files };
}
const libCheck = (changes?: Record<string, unknown>): string[] => {
  const { root, files } = libRepo(changes);
  return ownerLibViolations(root, files);
};

afterEach(() => {
  for (const dir of libTemps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("only the owner uses a -lib package (temp fixtures)", () => {
  it("lets the owner and its other parts use a part", () => {
    expect(libCheck()).toEqual([]);
  });

  it("refuses another package that declares or imports a part", () => {
    expect(libCheck({ "packages/openclinxr/other/package.json": { name: "@openclinxr/other", devDependencies: { "@rooms-lib/cache": "workspace:*" } } }))
      .toEqual(["packages/openclinxr/other/package.json: uses @rooms-lib/cache, which belongs to @openclinxr/rooms"]);
    expect(libCheck({ "packages/openclinxr/other/src/a.test.ts": 'const x = await import("@rooms-lib/keys");\n' }))
      .toEqual(["packages/openclinxr/other/src/a.test.ts: uses @rooms-lib/keys, which belongs to @openclinxr/rooms"]);
  });

  it("refuses a tool or app that imports a part", () => {
    expect(libCheck({ "tools/run.mjs": "import { read } from '@rooms-lib/cache';\n", "apps/web/package.json": { name: "@openclinxr/web", dependencies: { "@rooms-lib/keys": "workspace:*" } } }))
      .toEqual([
        "apps/web/package.json: uses @rooms-lib/keys, which belongs to @openclinxr/rooms",
        "tools/run.mjs: uses @rooms-lib/cache, which belongs to @openclinxr/rooms",
      ]);
  });

  it("refuses a multi-line import of a part", () => {
    expect(libCheck({ "tools/run.ts": 'import {\n  read,\n} from "@rooms-lib/cache";\n' })).toHaveLength(1);
  });

  it("refuses a part with no owner, the wrong name, or that is not private", () => {
    expect(libCheck({ "packages/openclinxr/lost-lib/a/package.json": { name: "@lost-lib/a", private: true } })).toEqual(["@lost-lib/a: no owner package at packages/openclinxr/lost"]);
    expect(libCheck({ "packages/openclinxr/rooms-lib/extra/package.json": { name: "@openclinxr/extra", private: true } }))
      .toEqual(["packages/openclinxr/rooms-lib/extra: named @openclinxr/extra, expected @rooms-lib/extra"]);
    expect(libCheck({ "packages/openclinxr/rooms-lib/keys/package.json": { name: "@rooms-lib/keys" } })).toEqual(["@rooms-lib/keys: must be private"]);
  });

  it("refuses a -lib folder that is itself a package", () => {
    expect(libCheck({ "packages/openclinxr/rooms-lib/package.json": { name: "@openclinxr/rooms-lib" } }))
      .toEqual(["packages/openclinxr/rooms-lib: a -lib folder only groups parts and must not be a package itself"]);
  });});
