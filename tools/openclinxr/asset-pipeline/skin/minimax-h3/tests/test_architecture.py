"""Architecture rules for the minimax-h3 skin station (ArchUnit-style: import graph only).

Layers are folders. lib: pixel helpers and the Blender launcher. pipeline: case build stages and
shared inputs (regions, composite, gates, priors). provider: paid image calls. ops: $0 texture ops,
one per file. blender: modules that run inside Blender. optimise: chains, replay, evolution.

A1 $0 path: nothing in ops/ or optimise/ reaches, transitively, a provider/ module.
A2 Blender layer: only blender/ imports bpy; nothing outside blender/ imports it (Blender runs as a
   subprocess).
A3 The renderer reaches no texture op (ops write maps; blender/ only reads them).
A4 Every ops/ module has a redit_chain op, so any skin built from ops replays.
A5 Only lib/blender_run names the Blender binary, so every render gets the stall watchdog.
A6 Layer direction: each folder imports only the folders listed in ALLOWED.
A7 Every module lives in a layer folder.
A8 blender/eyes.py is shading only: it never assigns an object transform or vertex coordinate and
   never calls foreach_set, so no eye look step can move the eyeball (render_skin hashes it at runtime).
"""
import ast
import unittest
from pathlib import Path

PKG = Path(__file__).resolve().parents[1]
LAYERS = ("lib", "pipeline", "provider", "ops", "blender", "optimise")
ALLOWED = {"lib": {"lib"}, "pipeline": {"lib", "pipeline"}, "provider": {"lib", "pipeline", "provider"},
           "ops": {"lib", "pipeline", "ops"}, "optimise": {"lib", "pipeline", "optimise"},
           "blender": {"blender", "optimise"}}
MODS = {f"{p.parent.name}.{p.stem}": p for d in LAYERS for p in (PKG / d).glob("*.py") if p.stem != "__init__"}


def layer(mod: str) -> str:
    return mod.split(".", maxsplit=1)[0]


def imports(path: Path) -> set[str]:
    out = set()
    for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(n, ast.Import):
            out |= {a.name for a in n.names}
        elif isinstance(n, ast.ImportFrom) and n.module and n.level == 0:
            out.add(n.module)
            out |= {f"{n.module}.{a.name}" for a in n.names}
    return out


GRAPH = {m: imports(p) & set(MODS) | {i for i in imports(p) if i.split(".")[0] == "bpy"} for m, p in MODS.items()}


def reach(mod: str) -> set[str]:
    seen, todo = set(), [mod]
    while todo:
        for d in GRAPH.get(todo.pop(), set()) & set(MODS):
            if d not in seen:
                seen.add(d)
                todo.append(d)
    return seen


def consts(path: Path) -> set[str]:
    return {n.value for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))) if isinstance(n, ast.Constant) and isinstance(n.value, str)}


class SkinStationArchitecture(unittest.TestCase):
    def test_a1_zero_cost_path_never_reaches_a_paid_provider(self):
        for m in sorted(m for m in MODS if layer(m) in {"ops", "optimise"}):
            self.assertEqual({d for d in reach(m) if layer(d) == "provider"}, set(), f"{m} reaches a paid provider")

    def test_a2_only_blender_modules_import_bpy_and_nobody_imports_them(self):
        for m in sorted(m for m in MODS if layer(m) != "blender"):
            self.assertNotIn("bpy", GRAPH[m], f"{m} imports bpy")
            self.assertEqual({d for d in GRAPH[m] if layer(d) == "blender"}, set(), f"{m} imports a Blender-side module")

    def test_a3_renderer_reaches_no_texture_op(self):
        for m in sorted(m for m in MODS if layer(m) == "blender"):
            self.assertEqual({d for d in reach(m) if layer(d) == "ops"}, set(), f"{m} reaches a texture op")

    def test_a4_every_texture_op_replays_in_redit_chain(self):
        names = consts(MODS["optimise.redit_chain"])
        alias = {"mirror_lr": "mirror"}
        for m in sorted(m for m in MODS if layer(m) == "ops"):
            op = m.split(".")[1]
            self.assertTrue({alias.get(op, op), f"ops.{op}"} & names, f"{m} has no redit_chain op")

    def test_a5_only_blender_run_launches_blender(self):
        for m in sorted(set(MODS) - {"lib.blender_run"}):
            self.assertFalse([c for c in consts(MODS[m]) if "MacOS/Blender" in c], f"{m} launches Blender directly")

    def test_a6_layers_import_only_allowed_layers(self):
        for m in sorted(MODS):
            bad = {d for d in GRAPH[m] if d in MODS and layer(d) not in ALLOWED[layer(m)]}
            self.assertEqual(bad, set(), f"{m} imports outside its allowed layers")

    def test_a7_every_module_lives_in_a_layer_folder(self):
        stray = [p.name for p in PKG.glob("*.py")]
        self.assertEqual(stray, [], "modules outside a layer folder")
        self.assertTrue({"lib.blender_run", "optimise.redit_chain", "blender.render_skin"} <= set(MODS))

    def test_a8_eye_module_never_writes_eye_geometry(self):
        tree = ast.parse(MODS["blender.eyes"].read_text(encoding="utf-8"))
        geo = {"matrix_world", "location", "rotation_euler", "rotation_quaternion", "scale", "dimensions", "co"}
        bad = []
        for n in ast.walk(tree):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target] if isinstance(n, (ast.AugAssign, ast.AnnAssign)) else []
            for t in targets:
                bad.extend(f"line {n.lineno}: assigns .{e.attr}" for e in ast.walk(t) if isinstance(e, ast.Attribute) and e.attr in geo)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in {"foreach_set", "transform", "translate"}:
                bad.append(f"line {n.lineno}: calls .{n.func.attr}")
        self.assertEqual(bad, [], "blender/eyes.py writes eye geometry")


if __name__ == "__main__":
    unittest.main()
