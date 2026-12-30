import { describe, expect, it } from "vitest";
import { unsafeToolLines } from "./tool-safety.js";

const all = new Set([1, 2, 3]);

describe("unsafeToolLines", () => {
  it.each([
    'execFileSync("git", ["log"]);',
    "spawn('ffmpeg', args);",
    'execFileSync(\n  "git",\n  [],\n);',
    'execSync("git status");',
  ])("refuses a program started by name: %s", (line) => {
    expect(unsafeToolLines("tools/x/a.ts", line, all)).toHaveLength(1);
  });

  it.each(['Path(out).write_text("x")', 'with open(out, "wb") as f:', 'open(out, mode="a")', 'open(\n    args.out,\n    "wb",\n)', 'Path(args.out).open("w")', 'open(os.path.join(a, b), "w")', 'open(p, "r+b")', "shutil.copyfile(a, args.out)", '# output_path(\nPath(b).write_text("x")'])("refuses an unchecked Python write: %s", (line) => {
    expect(unsafeToolLines("tools/x/a.py", line, all)).toHaveLength(1);
  });

  it("judges the build packages whose Sonar rules are off, and names the first line of a call that spans several", () => {
    expect(unsafeToolLines("packages/openclinxr/stations/a.ts", 'x();\nspawn(\n  "git");', new Set([3]))).toEqual([expect.stringMatching(/a\.ts:2 starts/)]);
  });

  it("leaves old lines, comments, reads, helpers, tests and other folders alone", () => {
    expect(unsafeToolLines("tools/x/a.ts", 'execFileSync("git", []);', new Set([2]))).toEqual([]);
    expect(unsafeToolLines("tools/x/a.ts", '// execFileSync("git")\nrunProgram("git", []);\nexecFileSync(file, []);', all)).toEqual([]);
    expect(unsafeToolLines("tools/x/a.py", 'open(path, "rb")\nopen(path)', all)).toEqual([]);
    expect(unsafeToolLines("tools/x/a.py", 'out = output_path(args.out)\nout.write_text("x")', all)).toEqual([]);
    expect(unsafeToolLines("tools/x/test_a.py", 'p.write_text("x")', all)).toEqual([]);
    expect(unsafeToolLines("tools/x/a.test.ts", 'execFileSync("git", []);', all)).toEqual([]);
    expect(unsafeToolLines("apps/api/src/a.ts", 'execFileSync("git", []);', all)).toEqual([]);
  });
});
