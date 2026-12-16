import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path, { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..", "..");

describe("makeclothes garment finish triangle moves", () => {
  it("garment_finish_move_triangles_test passes", () => {
    if (!existsSync(path.join(REPO_ROOT, "mise.toml"))) {
      throw new Error(`makeclothes suite: derived repo root missing mise.toml: ${REPO_ROOT}`);
    }
    const proc = spawnSync(
      "mise",
      [
        "exec",
        "-C",
        REPO_ROOT,
        "--",
        "python3",
        "-m",
        "unittest",
        "discover",
        "-s",
        HERE,
        "-t",
        HERE,
        "-p",
        "garment_finish_move_triangles_test.py",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    const tail = `${proc.stdout ?? ""}${proc.stderr ?? ""}`.slice(-3000);
    expect(proc.status, tail).toBe(0);
    expect(tail).toMatch(/Ran 2 tests/);
  });
});
