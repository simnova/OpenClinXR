import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * K2-3: the pack's door match is whole-token, tested without Blender by
 * extracting the shipped `is_door_name` function from the pack source and
 * running it under python3 (stdlib only). `indoor`/`outdoor` must not match.
 */
const PACK = join(dirname(fileURLToPath(import.meta.url)), "render-glb-multiview-pack.py");

function isDoorName(name: string): boolean {
  const script = `
import ast, re
src = open(${JSON.stringify(PACK)}).read()
tree = ast.parse(src)
fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "is_door_name")
ns = {"re": re}
exec(compile(ast.Module(body=[fn], type_ignores=[]), "<pack>", "exec"), ns)
print("1" if ns["is_door_name"](sys_argv) else "0")
`.replace("sys_argv", JSON.stringify(name));
  const out = execFileSync("python3", ["-c", script], { encoding: "utf8" });
  return out.trim() === "1";
}

describe("render-glb-multiview-pack door matching (K2-3)", () => {
  it("the shipped _door_bounds calls is_door_name", () => {
    const src = readFileSync(PACK, "utf8");
    expect(src).toContain("if not is_door_name(obj.name):");
  });

  it("matches whole door tokens, never the letters inside other words", () => {
    for (const name of [
      "door",
      "Door",
      "openclinxr_door_casing_jamb_left_mesh",
      "openclinxr_door_face_west_0_mesh",
      "bedroom_0/0.door_leaf",
      "door-leaf",
    ]) {
      expect(isDoorName(name), name).toBe(true);
    }
    for (const name of ["indoor", "outdoor", "doorframe", "indoor_wall", "outdoor_sign", "wall", "openclinxr_signage_exam_table_foot"]) {
      expect(isDoorName(name), name).toBe(false);
    }
  });
});
