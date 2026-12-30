import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { programPath, runProgram } from "./run-program.js";

let root = "";
const place = (dir: string, mode = 0o755): string => {
  const file = join(root, dir, "tool");
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(file, `#!/bin/sh\necho ${dir} "$1"\n`);
  chmodSync(file, mode);
  return file;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "run-program-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("programPath", () => {
  it("passes over a program an npm package placed first on PATH, from any folder of the checkout", () => {
    mkdirSync(join(root, "repo/.git"), { recursive: true });
    mkdirSync(join(root, "repo/apps/a"), { recursive: true });
    place("repo/node_modules/.bin");
    place("repo/apps/a/node_modules/.bin");
    const real = place("system");
    const path = ["repo/apps/a/node_modules/.bin", "repo/node_modules/.bin", "system"].map((dir) => join(root, dir)).join(delimiter);
    expect(programPath("tool", path, join(root, "repo/apps/a"))).toBe(real);
    expect(programPath("tool", join(root, "repo/node_modules/.bin"), join(root, "repo"))).toBeUndefined();
  });

  it("finds a tool installed on the machine in a node_modules folder outside the checkout", () => {
    mkdirSync(join(root, "repo/.git"), { recursive: true });
    const real = place("setup-pnpm/node_modules/.bin");
    expect(programPath("tool", join(root, "setup-pnpm/node_modules/.bin"), join(root, "repo"))).toBe(real);
  });

  it("passes over relative folders, folders with that name and files that cannot run", () => {
    place("plain", 0o644);
    mkdirSync(join(root, "folder", "tool"), { recursive: true });
    const real = place("system");
    expect(programPath("tool", ["", ".", relative(process.cwd(), join(root, "system"))].join(delimiter))).toBeUndefined();
    expect(programPath("tool", ["plain", "folder", "system"].map((dir) => join(root, dir)).join(delimiter))).toBe(real);
  });
});

describe("runProgram", () => {
  it("returns the output, hands arguments over unread by a shell, and names a missing program", () => {
    expect(runProgram("echo", ["$HOME; ls"])).toBe("$HOME; ls\n");
    expect(() => runProgram("no-such-program-here", [])).toThrow(/no-such-program-here is not installed/);
    expect(() => runProgram("../node_modules/.bin/git", [])).toThrow(/is a path/);
  });

  it("gives the program a PATH without this checkout's packages", () => {
    const inside = join(process.cwd(), "node_modules", ".bin");
    const path = runProgram("printenv", ["PATH"], { env: { PATH: [inside, ".", "/usr/bin"].join(delimiter) } });
    expect(path.trim()).toBe("/usr/bin");
  });
});
