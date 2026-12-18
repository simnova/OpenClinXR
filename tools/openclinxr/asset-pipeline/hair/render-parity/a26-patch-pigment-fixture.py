#!/usr/bin/env python3
"""Temporary A26 capture patch: add TEST hair_pigment records to the ED fixture.

Seeded picks (D13): seed=a26-capture-test-<actorId>-2026-12-18,
sha256(seed) uint64be mod 4 over [(0.35,0.6),(0.65,0.35),(0.85,0.15),(0.95,0.05)]
-> robert idx3 (0.95,0.05), nurse idx2 (0.85,0.15). Restored by git checkout on exit.
"""
import pathlib

FIXTURE = pathlib.Path("packages/openclinxr/scenario-fixtures/src/ed-chest-pain-mod.ts")

ROBERT = """        hair_pigment: {
          model: "principled-melanin-v1",
          melanin: 0.95,
          melanin_redness: 0.05,
          selection_seed: "a26-capture-test-patient_robert_hayes_v1-2026-12-18",
          selection_note: "TEST CHOICE seeded pick idx3 of 4 candidates sha256(seed) uint64be mod 4 — A26 capture demonstration only, not shipped identity",
        },"""

NURSE = """      phenotype: {
        hair_pigment: {
          model: "principled-melanin-v1",
          melanin: 0.85,
          melanin_redness: 0.15,
          selection_seed: "a26-capture-test-nurse_maria_alvarez_v1-2026-12-18",
          selection_note: "TEST CHOICE seeded pick idx2 of 4 candidates sha256(seed) uint64be mod 4 — A26 capture demonstration only, not shipped identity",
        },
      },"""

s = FIXTURE.read_text()
assert "hair_pigment" not in s, "fixture already patched?"
anchor = '        hair_color: "brown",\n'
assert s.count(anchor) == 1
s = s.replace(anchor, anchor + ROBERT + "\n", 1)
nurse = s.index('actorId: "nurse_maria_alvarez_v1"')
place = s.index("      placement: {", nurse)
s = s[:place] + NURSE + "\n" + s[place:]
FIXTURE.write_text(s)
print("patched ED fixture with TEST pigment records (robert 0.95/0.05, nurse 0.85/0.15)")
