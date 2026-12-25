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
             "supplied_route_refusals", "explicit_garment_refusal"}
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
        for fname, (library, slot, klass, plain) in table.items():
            self.assertTrue(library.startswith(("makeclothes_library_", "openclinxr_")), fname)
            self.assertIn(slot, ("upper", "lower", "shoe"), fname)
            self.assertIn(klass, ("tucked", "loose", "dress"), fname)
            self.assertTrue(plain, fname)
        libraries = [row[0] for row in table.values()]
        self.assertEqual(len(libraries), len(set(libraries)), "duplicate library names")

    def test_crudegown_is_long_dress_not_gown(self):
        row = self.ns["garment_row_for_file"]("crudegown.mhclo")
        self.assertEqual(row, ("makeclothes_library_gown", "upper", "dress", "Long dress"))

    def test_hospital_gown_row_is_first_party_dress(self):
        row = self.ns["garment_row_for_file"]("hospital_gown")
        self.assertEqual(row[2], "dress")
        self.assertEqual(row[3], "Hospital gown")
        self.assertTrue(row[0].startswith("openclinxr_"), row)

    def test_cast_bind_check_resolves_every_library_name(self):
        sys.path.insert(0, str(MAKECLOTHES))
        import cast_bind_check as cbc
        for fname, (library, slot, klass, plain) in self.ns["GARMENTS_BY_FILE"].items():
            if library.startswith("openclinxr_"):
                continue  # first-party: cast_bind_check handles by prefix
            mesh = f"{library}_mpfb_test_subject_mesh"
            self.assertIsNotNone(cbc.library_of(mesh), f"{fname} -> {mesh} has no cast_bind_check row")

    def test_refit_sees_every_non_shoe_library_name(self):
        sys.path.insert(0, str(MAKECLOTHES))
        import garment_refit as gr
        for fname, (library, slot, klass, plain) in self.ns["GARMENTS_BY_FILE"].items():
            if slot == "shoe" or library.startswith("openclinxr_"):
                continue
            mesh = f"{library}_mpfb_test_subject_mesh"
            self.assertTrue(any(k in mesh for k in gr.ORDER), f"{fname} -> {mesh} invisible to garment_refit ORDER")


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
    def setUp(self):
        self.text = MATERIALIZER.read_text(encoding="utf-8")

    def test_scalp_id_comes_from_helper(self):
        self.assertIn("_figure_id = figure_id_for_bake(", self.text)
        self.assertIn("scalp_placeholder_retired_for(\n        _figure_id", self.text)

    def test_albedo_colourscape_before_scale_on_supplied_only(self):
        start = self.text.index("_fam_img = bpy.data.images.load")
        seg = self.text[start:start + 2500]
        scale_at = seg.index("_fam_img.scale(")
        set_at = seg.index('colorspace_settings.name = "sRGB"')
        self.assertLess(set_at, scale_at, "supplied colourscape must be set before scaling/saving")
        self.assertIn("if _SUPPLIED_PHENOTYPE is not None:", seg[:set_at])
        # legacy post-save assignment remains for non-supplied bakes
        self.assertIn("if _SUPPLIED_PHENOTYPE is None:", seg[seg.index("_fam_img.save()"):])

    def test_supplied_route_ignores_none_keyed_tables(self):
        self.assertIn("args.eyebrow_style", self.text)
        self.assertIn("args.lash_style", self.text)


class HospitalGownStepTest(unittest.TestCase):
    """F3b-4: the shipped gown step strips replaced upper/lower garments (incl.
    a library dress) from ANY adult input and keeps footwear/hair/eyes."""

    def test_strip_regexes_cover_replaced_garments_only(self):
        import re as _re
        text = (HERE / "bake_mpfb_gown_inspect.py").read_text(encoding="utf-8")
        upper = _re.search(r"UPPER_REDUNDANT_RE = re\.compile\(r\"([^\"]+)\"", text).group(1)
        lower = _re.search(r"LOWER_GARMENT_RE = re\.compile\(r\"([^\"]+)\"", text).group(1)
        for name in ("makeclothes_library_gown_mpfb_person_x_mesh",
                     "makeclothes_library_toigo_t_shirt_mpfb_person_x_mesh",
                     "makeclothes_library_male_polo_shirt_mpfb_person_x_mesh",
                     "makeclothes_library_scrub_shirt_mpfb_person_x_mesh",
                     "makeclothes_library_lab_coat_mpfb_person_x_mesh"):
            self.assertRegex(name, upper)
        for name in ("makeclothes_library_female_tight_jeans_pants_mpfb_person_x_mesh",
                     "makeclothes_library_cargo_pants_mpfb_person_x_mesh"):
            self.assertRegex(name, lower)
        for name in ("makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_person_x_mesh",
                     "makeclothes_library_hair_toigo_blunt_bob_mpfb_person_x_mesh",
                     "makeclothes_library_eyes_low_poly_mpfb_person_x_mesh"):
            self.assertNotRegex(name, upper)
            self.assertNotRegex(name, lower)

    def test_gown_phenotype_is_argued_not_hardcoded_to_one_person(self):
        text = (HERE / "bake_mpfb_gown_inspect.py").read_text(encoding="utf-8")
        self.assertIn('"skin_tone": args.skin_tone', text)
        self.assertIn('add_argument("--skin-tone", default="warm_medium")', text)


if __name__ == "__main__":
    unittest.main()
