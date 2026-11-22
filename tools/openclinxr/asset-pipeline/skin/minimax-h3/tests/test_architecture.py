"""Architecture rules for the minimax-h3 skin station (ArchUnit-style: import graph only).

A1 $0 path: nothing the unattended optimiser (evolve.py) or the procedural texture ops reach,
   transitively, may import a paid-provider module.
A2 Blender layer: only Blender-side modules import bpy; nothing else imports them (Blender runs
   as a subprocess).
A3 The renderer imports no procedural texture op (ops write maps; render_skin only reads them).
A4 Every procedural texture op has a redit_chain op, so any skin built from ops replays.
A5 Only blender_run names the Blender binary, so every render gets the stall watchdog.
"""
import ast
import unittest
from pathlib import Path

PKG = Path(__file__).resolve().parents[1]
PAID = {"openrouter_images", "generate", "render_edit", "round3"}
BLENDER = {"render_skin", "base_body", "bake_layered", "vitruvian_xfer"}
OPS = {"highlight_clean", "canthus", "pore_map", "face_sheen", "eyelid_clean", "seam_fade", "lip_detail", "full_skin_maps",
       "tzone", "mirror_lr", "normal_lowband", "island_lowpass", "normal_base", "normal_delta", "side_lowband"}
OPTIMISERS = {"evolve", "redit_chain", "recipe", "replay"}


def imports(mod: str) -> set[str]:
    tree = ast.parse((PKG / f"{mod}.py").read_text())
    out = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            out |= {a.name.split(".")[0] for a in n.names}
        elif isinstance(n, ast.ImportFrom) and n.module and n.level == 0:
            out.add(n.module.split(".")[0])
    return out


LOCAL = {p.stem for p in PKG.glob("*.py")}
GRAPH = {m: imports(m) for m in LOCAL}


def reach(mod: str) -> set[str]:
    seen, todo = set(), [mod]
    while todo:
        m = todo.pop()
        for d in GRAPH.get(m, set()) & LOCAL:
            if d not in seen:
                seen.add(d)
                todo.append(d)
    return seen


class SkinStationArchitecture(unittest.TestCase):
    def test_a1_zero_cost_path_never_reaches_a_paid_provider(self):
        for m in sorted((OPS | OPTIMISERS) & LOCAL):
            self.assertEqual(reach(m) & PAID, set(), f"{m} reaches a paid provider")

    def test_a2_only_blender_modules_import_bpy_and_nobody_imports_them(self):
        for m in sorted(LOCAL - BLENDER):
            self.assertNotIn("bpy", GRAPH[m], f"{m} imports bpy")
            self.assertEqual(GRAPH[m] & BLENDER, set(), f"{m} imports a Blender-side module")

    def test_a3_renderer_imports_no_texture_op(self):
        for m in sorted(BLENDER):
            self.assertEqual(reach(m) & OPS, set(), f"{m} reaches a texture op")

    def test_a4_every_texture_op_replays_in_redit_chain(self):
        tree = ast.parse((PKG / "redit_chain.py").read_text())
        names = {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)}
        alias = {"mirror_lr": "mirror"}
        for m in sorted(OPS):
            self.assertIn(alias.get(m, m), names, f"{m} has no redit_chain op")

    def test_a5_only_blender_run_launches_blender(self):
        for m in sorted(LOCAL - {"blender_run"}):
            consts = {n.value for n in ast.walk(ast.parse((PKG / f"{m}.py").read_text()))
                      if isinstance(n, ast.Constant) and isinstance(n.value, str)}
            self.assertFalse([c for c in consts if "MacOS/Blender" in c], f"{m} launches Blender directly")

    def test_rules_name_real_modules(self):
        # a renamed module must not silently empty a rule
        for group in (PAID, BLENDER, OPS, OPTIMISERS, {"blender_run"}):
            self.assertEqual(group - LOCAL, set())


if __name__ == "__main__":
    unittest.main()
