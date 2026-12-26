"""F3b supplied-phenotype route: no shipped person id, garment table, albedo order.

Bpy-free AST tests in the provider_cache_root_test.py pattern: the materializer
is a Blender script, so its pure selection helpers are exec'd from AST and its
branch ordering is pinned in source. The numeric albedo proof (Blender vs PIL
Lanczos on the real family PNG) is recorded in the F3b result, not here.
"""

import ast
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
MATERIALIZER = HERE / "materialize_mpfb_humanoid_candidate.py"
MAKECLOTHES = HERE.parents[1] / "asset-pipeline" / "makeclothes"

# Choice-list tokens from the recipe page globs (claude/factory-recipe
# tools/openclinxr/recipe-graph/steps/mpfb-bake.ts choicesFrom, measured
# against the provider cache 2026-12-24): shirts01 + scrub shirt + crude
# gown + crude labcoats (upper), pants01/pants02 + scrub pants + crude gown
# (lower), shoes01 (shoe). 21 distinct basenames.
CHOICE_TOKENS = {
    "toigo_basic_tucked_t-shirt.mhclo", "elvs_crude_t-shirt_male.mhclo",
    "namuhekam_male_polo_shirt.mhclo", "toigo_fisherman_sweater.mhclo",
    "Scrub_Shirt.mhclo", "crudegown.mhclo", "crudelabcoatopen.mhclo",
    "male_crude_labcoatop.mhclo", "cargo_pants.mhclo", "toigo_wool_pants.mhclo",
    "elvs_jeans_bootcut.mhclo", "elvs_jeans_straight_leg.mhclo",
    "elvs_male_trouser.mhclo", "mindfront_male_trousers_1.mhclo",
    "mindfront_male_trousers_2.mhclo", "punkduck_female_tight_jeans.mhclo",
    "punkduck_male_classic_jeans.mhclo", "Scrub_Pants.mhclo",
    "culturalibre_male_boots.mhclo", "toigo_flats.mhclo",
    "toigo_mj_cloth_shoes.mhclo",
}


def load_pure_namespace():
    tree = ast.parse(MATERIALIZER.read_text(encoding="utf-8"))
    names = {"GARMENTS_BY_FILE", "garment_row_for_file", "figure_id_for_bake",
             "bake_scalp_decision",
             "supplied_route_refusals", "explicit_garment_refusal",
             "supplied_style_value", "physician_coat_asset", "is_lab_coat_row"}
    funcs = []
    table = None
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in names - {"GARMENTS_BY_FILE"}:
            funcs.append(node)
        if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "GARMENTS_BY_FILE" for t in node.targets):
            table = node
    assert table is not None, "GARMENTS_BY_FILE table missing"
    assert {n.name for n in funcs} == names - {"GARMENTS_BY_FILE"}, {n.name for n in funcs}
    namespace = {"pathlib": pathlib}
    exec(compile(ast.Module(body=[table, *funcs], type_ignores=[]), str(MATERIALIZER), "exec"), namespace)
    return namespace


class GarmentTableTest(unittest.TestCase):
    def setUp(self):
        self.ns = load_pure_namespace()

    def test_every_choice_token_has_a_row(self):
        table = self.ns["GARMENTS_BY_FILE"]
        missing = sorted(t for t in CHOICE_TOKENS if t.lower() not in table)
        self.assertEqual(missing, [], f"choice garments with no table row: {missing}")

    def test_rows_are_well_formed(self):
        table = self.ns["GARMENTS_BY_FILE"]
        for fname, row in table.items():
            self.assertEqual(len(row), 5, f"{fname}: row must carry the offer field (F3c-4)")
            library, slot, klass, plain, offer = row
            self.assertTrue(library.startswith(("makeclothes_library_", "openclinxr_")), fname)
            self.assertIn(slot, ("upper", "lower", "shoe"), fname)
            self.assertIn(klass, ("tucked", "loose", "dress"), fname)
            self.assertTrue(plain, fname)
            self.assertTrue(offer.startswith(("pass", "fail", "worn over a scrub top")),
                            f"{fname}: offer {offer!r}")
            if "lab_coat" in library:
                self.assertTrue(offer.startswith("worn over a scrub top"),
                                f"{fname}: a lab coat is never a 'pass' top (J1-1): {offer!r}")
            else:
                self.assertFalse(offer.startswith("worn over a scrub top"),
                                 f"{fname}: only lab coats wear over a scrub top: {offer!r}")
            if offer.startswith("fail"):
                self.assertIn(":", offer, f"{fname}: a failed garment records its reason")
                self.assertGreater(len(offer.split(":", 1)[1].strip()), 10, fname)
        libraries = [row[0] for row in table.values()]
        self.assertEqual(len(libraries), len(set(libraries)), "duplicate library names")

    def test_plain_names_unique_per_slot(self):
        by_slot = {}
        for fname, (_lib, slot, _klass, plain, _offer) in self.ns["GARMENTS_BY_FILE"].items():
            by_slot.setdefault(slot, []).append((plain, fname))
        for slot, names in by_slot.items():
            plains = [p for p, _ in names]
            dupes = sorted({p for p in plains if plains.count(p) > 1})
            self.assertEqual(dupes, [], f"slot {slot} plain-name dupes: {dupes} in {names}")

    def test_trouser_names_say_what_they_look_like(self):
        # F3c-2, from native F3b garment shots + measured leg-region mean RGB
        # (elvs 16.6 black belted, mindfront_1 47.4 grey washed denim, mindfront_2 15.5 black slim).
        g = self.ns["garment_row_for_file"]
        self.assertEqual(g("elvs_male_trouser.mhclo")[3], "Black belted trousers")
        self.assertEqual(g("mindfront_male_trousers_1.mhclo")[3], "Grey faded jeans")
        self.assertEqual(g("mindfront_male_trousers_2.mhclo")[3], "Black slim trousers")

    def test_lab_coat_names_say_which_body_each_fits(self):
        g = self.ns["garment_row_for_file"]
        self.assertEqual(g("crudelabcoatopen.mhclo")[3], "Women's lab coat")
        self.assertEqual(g("male_crude_labcoatop.mhclo")[3], "Men's lab coat")

    def test_tshirt_names_tell_garments_apart(self):
        g = self.ns["garment_row_for_file"]
        self.assertEqual(g("toigo_basic_tucked_t-shirt.mhclo")[3], "Tucked T-shirt")
        self.assertEqual(g("elvs_crude_t-shirt_male.mhclo")[3], "Men's T-shirt")

    def test_crudegown_is_long_dress_not_gown(self):
        row = self.ns["garment_row_for_file"]("crudegown.mhclo")
        self.assertEqual(row[:4], ("makeclothes_library_gown", "upper", "dress", "Long dress"))

    def test_hospital_gown_row_is_first_party_dress(self):
        row = self.ns["garment_row_for_file"]("hospital_gown")
        self.assertEqual(row[2], "dress")
        self.assertEqual(row[3], "Hospital gown")
        self.assertTrue(row[0].startswith("openclinxr_"), row)
        self.assertTrue(row[4].startswith("pass"), row)

    def test_cast_bind_check_resolves_every_library_name(self):
        sys.path.insert(0, str(MAKECLOTHES))
        import cast_bind_check as cbc
        for fname, (library, slot, klass, plain, _offer) in self.ns["GARMENTS_BY_FILE"].items():
            if library.startswith("openclinxr_"):
                continue  # first-party: cast_bind_check handles by prefix
            mesh = f"{library}_mpfb_test_subject_mesh"
            self.assertIsNotNone(cbc.library_of(mesh), f"{fname} -> {mesh} has no cast_bind_check row")

    def test_refit_sees_every_non_shoe_library_name(self):
        # F3c-7: EXACT token, not any substring. garment_refit sorts worn meshes
        # by the FIRST ORDER token contained in the mesh name; that token must
        # be exactly the garment's own token (a generic substring like "pants"
        # winning for a trousers garment would misclassify layer order/tuck).
        sys.path.insert(0, str(MAKECLOTHES))
        import garment_refit as gr
        expected = {
            "makeclothes_library_toigo_t_shirt": "t_shirt",
            "makeclothes_library_crude_t_shirt_male": "t_shirt",
            "makeclothes_library_male_polo_shirt": "polo",
            "makeclothes_library_fisherman_sweater": "sweater",
            "makeclothes_library_scrub_shirt": "scrub_shirt",
            "makeclothes_library_gown": "gown",
            "makeclothes_library_lab_coat_female": "lab_coat",
            "makeclothes_library_lab_coat": "lab_coat",
            "makeclothes_library_cargo_pants": "pants",
            "makeclothes_library_wool_pants": "pants",
            "makeclothes_library_bootcut_jeans_pants": "pants",
            "makeclothes_library_straight_leg_jeans_pants": "pants",
            "makeclothes_library_male_trouser": "trouser",
            "makeclothes_library_male_trousers_1": "trouser",
            "makeclothes_library_male_trousers_2": "trouser",
            "makeclothes_library_female_tight_jeans_pants": "pants",
            "makeclothes_library_classic_jeans_pants": "pants",
            "makeclothes_library_scrub_pants": "pants",
        }
        for fname, (library, slot, klass, plain, _offer) in self.ns["GARMENTS_BY_FILE"].items():
            if slot == "shoe" or library.startswith("openclinxr_"):
                continue
            mesh = f"{library}_mpfb_test_subject_mesh"
            chosen = next((k for k in gr.ORDER if k in mesh), None)
            self.assertEqual(chosen, expected[library], f"{fname} -> {mesh}: refit ORDER picks {chosen!r}")


class SuppliedRouteTest(unittest.TestCase):
    def setUp(self):
        self.ns = load_pure_namespace()
        self.ok = dict(upper_name="toigo_basic_tucked_t-shirt.mhclo",
                       lower_name="elvs_jeans_straight_leg.mhclo",
                       shoe_name="toigo_mj_cloth_shoes.mhclo",
                       hair_style="mhair02", eyebrow_style="mindfront_eyebrows_05",
                       lash_style="mindfront_eyelashes_01", clinician=False)

    def test_complete_supplied_route_passes(self):
        self.assertEqual(self.ns["supplied_route_refusals"](**self.ok), [])

    def test_no_hair_style_refuses_without_shipped_substitute(self):
        bad = {**self.ok, "hair_style": None}
        refusals = self.ns["supplied_route_refusals"](**bad)
        self.assertTrue(any("hair style" in r for r in refusals), refusals)

    def test_no_brow_or_lash_style_refuses(self):
        for key, word in (("eyebrow_style", "eyebrow"), ("lash_style", "lash")):
            refusals = self.ns["supplied_route_refusals"](**{**self.ok, key: None})
            self.assertTrue(any(word in r for r in refusals), (key, refusals))

    def test_no_shoe_refuses(self):
        refusals = self.ns["supplied_route_refusals"](**{**self.ok, "shoe_name": None})
        self.assertTrue(any("shoe" in r.lower() for r in refusals), refusals)

    def test_no_upper_or_lower_refuses(self):
        self.assertTrue(self.ns["supplied_route_refusals"](**{**self.ok, "upper_name": None}))
        low = self.ns["supplied_route_refusals"](**{**self.ok, "lower_name": None})
        self.assertTrue(any("lower" in r.lower() or "trouser" in r.lower() for r in low), low)

    def test_clinician_role_sources_scrub_upper_and_lower(self):
        kw = {**self.ok, "upper_name": None, "lower_name": None, "clinician": True}
        self.assertEqual(self.ns["supplied_route_refusals"](**kw), [])

    def test_no_trousers_under_a_dress(self):
        kw = {**self.ok, "upper_name": "crudegown.mhclo", "lower_name": None}
        self.assertEqual(self.ns["supplied_route_refusals"](**kw), [])
        bad = {**self.ok, "upper_name": "crudegown.mhclo"}
        refusals = self.ns["supplied_route_refusals"](**bad)
        self.assertTrue(any("trousers" in r for r in refusals), refusals)

    def test_unknown_garment_file_refuses_plainly(self):
        refusals = self.ns["supplied_route_refusals"](**{**self.ok, "upper_name": "mystery_top.mhclo"})
        self.assertTrue(any("mystery_top.mhclo" in r and "no garment row" in r for r in refusals), refusals)
        self.assertIn("no garment row", self.ns["explicit_garment_refusal"]("upper", "nope.mhclo"))

    def test_figure_id_on_supplied_route_is_own_stem(self):
        f = self.ns["figure_id_for_bake"]
        self.assertEqual(f("person_f3a_41", None, True), "person_f3a_41")
        self.assertEqual(f("mpfb-ob-patient-aisha", None, False), "mpfb-ob-patient-aisha")
        self.assertEqual(f("whatever", "peds_nurse_kevin", False), "mpfb-peds-nurse-kevin")
        # K1 (reviews/J1 FIX 3): supplied wins over a reference too -- with a
        # stem that is NOT a shipped id, a swapped supplied flag would take
        # the reference branch and name kevin; the stem must survive.
        self.assertEqual(f("person_x", "peds_nurse_kevin", True), "person_x")

    def test_bake_scalp_decision_uses_figure_id_for_bake_and_the_real_rule(self):
        # J1-4d (reviews/F3c): the materializer must route its figure id
        # through figure_id_for_bake INTO the scalp rule. bake_scalp_decision
        # is the materializer's own pure composition; exec it with the real
        # garment_ops rule (AST, bpy-free -- garment_ops tries import bpy and
        # falls back to None) and assert the decision behaviour per route.
        ops = HERE.parents[3] / "packages/openclinxr/factory-stations/src/body_param/garment_ops.py"
        tree = ast.parse(ops.read_text(encoding="utf-8"))
        fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef)
                  and n.name == "scalp_placeholder_retired_for")
        ns = {}
        exec(compile(ast.Module(body=[fn], type_ignores=[]), str(ops), "exec"), ns)
        retired_for = ns["scalp_placeholder_retired_for"]
        decide = self.ns["bake_scalp_decision"]
        # K1 (reviews/J1 FIX 3): keyword-only signature, called by name here
        # exactly as main calls it -- a positional swap in main is a TypeError
        # at bake time, not a silent wrong decision. Every case below uses
        # distinguishable values (own stem != shipped id, reference set), so
        # a swapped supplied/fitted-hair binding changes the answer.
        # supplied route, no fitted hair (strand station owns hair): own stem, retired
        self.assertEqual(decide(output_stem="person_f3a_41", reference="peds_nurse_kevin",
                                supplied=True, fitted_hair_present=False, retired_for=retired_for),
                         ("person_f3a_41", True))
        # supplied route named like a shipped person: figure id is still the
        # stem ARGUMENT (supplied branch), and retirement follows supplied=True
        # even with a reference that would otherwise name kevin
        fig, retired = decide(output_stem="mpfb-ob-patient-aisha", reference="peds_nurse_kevin",
                              supplied=True, fitted_hair_present=False, retired_for=retired_for)
        self.assertEqual(fig, "mpfb-ob-patient-aisha")
        self.assertTrue(retired)
        # legacy route with fitted hair: shipped id, retired
        self.assertEqual(decide(output_stem="x", reference=None, supplied=False,
                                fitted_hair_present=True, retired_for=retired_for),
                         ("mpfb-ob-patient-aisha", True))
        # legacy route without hair: placeholder kept, reference id
        self.assertEqual(decide(output_stem="x", reference="peds_nurse_kevin", supplied=False,
                                fitted_hair_present=False, retired_for=retired_for),
                         ("mpfb-peds-nurse-kevin", False))
        # keyword-only: positional binding must refuse
        with self.assertRaises(TypeError):
            decide("person_f3a_41", None, True, False, retired_for)

    def test_lab_coat_as_only_upper_refuses_plainly(self):
        # F3c-5: a lab coat is an open-front THIRD layer over a scrub top (the
        # physician route already brings the scrub shirt below it). As the only
        # upper garment it would hang over a bare chest, so the supplied route
        # refuses it plainly, on every role, instead of baking that.
        for coat in ("male_crude_labcoatop.mhclo", "crudelabcoatopen.mhclo"):
            for clinician in (False, True):
                refusals = self.ns["supplied_route_refusals"](**{**self.ok, "upper_name": coat, "clinician": clinician})
                self.assertTrue(
                    any("lab coat" in r.lower() and "scrub" in r.lower() for r in refusals),
                    f"{coat} clinician={clinician}: {refusals}")

    def test_supplied_style_value_behaviour(self):
        # F3c-7: argv wins, phenotype is the fallback, neither -> None (the
        # refusals above then refuse plainly; no shipped person's style).
        f = self.ns["supplied_style_value"]
        self.assertEqual(f("argv_style", {"eyebrow_style": "pheno_style"}, "eyebrow_style"), "argv_style")
        self.assertEqual(f(None, {"eyebrow_style": "pheno_style"}, "eyebrow_style"), "pheno_style")
        self.assertIsNone(f(None, {}, "eyebrow_style"))
        self.assertIsNone(f(None, None, "eyebrow_style"))

    def test_physician_coat_asset_follows_the_body(self):
        # F3c-3/5: the physician production route fits the coat for THIS body
        # over the clinician scrub shirt. Male body -> male coat asset.
        f = self.ns["physician_coat_asset"]
        self.assertEqual(f("adult_male"), (
            "garments/sources/makehuman-community-crude-labcoat-male",
            "male_crude_labcoatop.obj", "male_crude_labcoatop.mhclo"))
        self.assertEqual(f("adult_female"), (
            "garments/sources/makehuman-community-crude-labcoat-female",
            "crudelabcoatopen.obj", "crudelabcoatopen.mhclo"))
        self.assertEqual(f(None)[2], "crudelabcoatopen.mhclo")  # legacy default unchanged

    def test_is_lab_coat_row(self):
        f = self.ns["is_lab_coat_row"]
        g = self.ns["garment_row_for_file"]
        self.assertTrue(f(g("male_crude_labcoatop.mhclo")))
        self.assertTrue(f(g("crudelabcoatopen.mhclo")))
        self.assertFalse(f(g("toigo_basic_tucked_t-shirt.mhclo")))
        self.assertFalse(f(None))


class ScalpRetirementTest(unittest.TestCase):
    """G2-1: on the supplied-person route the hair station owns the hair, so the
    placeholder scalp paint is retired even when the bake fits no hair mesh
    (--hair-style none). Behaviour of the rule itself, extracted from
    garment_ops (the module imports Blender-only siblings)."""

    def _rule(self):
        ops = HERE.parents[3] / "packages/openclinxr/factory-stations/src/body_param/garment_ops.py"
        tree = ast.parse(ops.read_text(encoding="utf-8"))
        fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef)
                  and n.name == "scalp_placeholder_retired_for")
        ns = {}
        exec(compile(ast.Module(body=[fn], type_ignores=[]), str(ops), "exec"), ns)
        return ns["scalp_placeholder_retired_for"]

    def test_supplied_route_retires_scalp_without_a_fitted_hair_mesh(self):
        rule = self._rule()
        self.assertTrue(rule("some_stem", fitted_hair_present=False, supplied_route=True))

    def test_cast_route_without_hair_keeps_the_placeholder(self):
        rule = self._rule()
        self.assertFalse(rule("some_stem", fitted_hair_present=False, supplied_route=False))
        self.assertFalse(rule("some_stem", fitted_hair_present=False))

    def test_fitted_hair_retires_it_on_either_route(self):
        rule = self._rule()
        self.assertTrue(rule("some_stem", fitted_hair_present=True, supplied_route=False))
        self.assertTrue(rule("some_stem", fitted_hair_present=True, supplied_route=True))


class SourcePinTest(unittest.TestCase):
    """F3c-7: behaviour tests replace the figure_id / brow / lash source pins.
    The albedo ordering pin stays: it is a statement-order fact inside one
    Blender block (no bpy-free behaviour surface exists for it; the F3b
    Blender-vs-PIL measurement is the numeric proof)."""

    def setUp(self):
        self.text = MATERIALIZER.read_text(encoding="utf-8")

    def test_albedo_colourscape_before_scale_on_supplied_only(self):
        start = self.text.index("_fam_img = bpy.data.images.load")
        seg = self.text[start:start + 2500]
        scale_at = seg.index("_fam_img.scale(")
        set_at = seg.index('colorspace_settings.name = "sRGB"')
        self.assertLess(set_at, scale_at, "supplied colourscape must be set before scaling/saving")
        self.assertIn("if _SUPPLIED_PHENOTYPE is not None:", seg[:set_at])
        # legacy post-save assignment remains for non-supplied bakes
        self.assertIn("if _SUPPLIED_PHENOTYPE is None:", seg[seg.index("_fam_img.save()"):])


class LowerCoverMeshRuleTest(unittest.TestCase):
    """F3c-6: a library lower is kept by what its MESH does (coverage verdict
    + facet size), never by a name list."""

    def test_median_longest_edge_separates_sparse_from_covering(self):
        # F3c-6 gate metric: cargo fitted median ~104mm (sparse), covering
        # library lowers <=44mm (measured store f3c diagnostics).
        sys.path.insert(0, str(MAKECLOTHES))
        import garment_coverage as gc
        dense = ([(0, 0, 0), (0.02, 0, 0), (0, 0.02, 0), (0.02, 0.02, 0)],
                 [(0, 1, 2), (1, 3, 2)])
        self.assertAlmostEqual(gc.median_longest_edge(*dense), 0.0283, places=4)
        sparse = ([(0, 0, 0), (0.10, 0, 0), (0, 0.10, 0), (0.10, 0.10, 0)],
                  [(0, 1, 2), (1, 3, 2)])
        self.assertGreater(gc.median_longest_edge(*sparse), 0.060)


if __name__ == "__main__":
    unittest.main()
