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
            self.assertTrue(offer.startswith(("pass", "fail")), f"{fname}: offer {offer!r}")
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
        # supplied route, no fitted hair (strand station owns hair): own stem, retired
        self.assertEqual(decide("person_f3a_41", None, True, False, retired_for),
                         ("person_f3a_41", True))
        # supplied route named like a shipped person still never takes her id
        fig, retired = decide("mpfb-ob-patient-aisha", None, True, False, retired_for)
        self.assertEqual(fig, "mpfb-ob-patient-aisha")  # its OWN stem here coincides; supplied keeps stem
        self.assertTrue(retired)
        # legacy route with fitted hair: shipped id, retired
        self.assertEqual(decide("x", None, False, True, retired_for),
                         ("mpfb-ob-patient-aisha", True))
        # legacy route without hair: placeholder kept
        self.assertEqual(decide("x", "peds_nurse_kevin", False, False, retired_for),
                         ("mpfb-peds-nurse-kevin", False))
        # wiring: main actually calls the composition with the garment_ops rule
        text = MATERIALIZER.read_text(encoding="utf-8")
        self.assertIn("_figure_id, _scalp_retired = bake_scalp_decision(", text)
        self.assertIn("scalp_placeholder_retired_for)", text)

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


def load_gown_pure_namespace():
    """Exec the pure (bpy-free) anatomy helpers of the gown cage builder."""
    import math as _math
    tree = ast.parse((HERE / "bake_mpfb_gown_inspect.py").read_text(encoding="utf-8"))
    names = {"_row_weights", "gown_anatomy", "gown_ring_anchor_ys", "sleeve_axis_points", "sleeve_ring_radii"}
    funcs = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
    assert {n.name for n in funcs} == names, {n.name for n in funcs}
    ns = {"math": _math}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), "bake_mpfb_gown_inspect.py", "exec"), ns)
    return ns


class GownAnatomyTest(unittest.TestCase):
    """F3c-1: the cage is derived from THIS body's measured landmarks, not the
    shipped aisha body's absolute heights (probe: neck01 centroid aisha 1.429,
    F24 1.427, F41 1.459, M67 1.524; aisha neck-dominant minY 1.3829 == the old
    hard-coded scoop 1.3834)."""

    def _rows(self, neck_y, upperleg_y, height=1.75):
        # one weighted row per landmark group + a neck-dominant row at neck_y-0.045
        def row(y, groups):
            return (0.0, y, 0.0, groups)
        return [
            row(upperleg_y, {"upperleg01.L": 1.0}),
            row(upperleg_y + 0.07, {"spine05": 1.0}),
            row(neck_y - 0.36, {"spine03": 1.0}),
            row(neck_y - 0.06, {"clavicle.L": 0.5}),
            row(neck_y, {"neck01": 1.0}),
            row(neck_y - 0.045, {"neck01": 0.9, "head": 0.1}),  # dominant neck
            (0.0, 0.0, 0.0, {"foot.L": 1.0}),
            (0.0, height, 0.0, {"head": 1.0}),
            (0.20, neck_y - 0.10, 0.05, {"upperarm01.L": 0.8}),
            (0.38, neck_y - 0.30, 0.09, {"lowerarm01.L": 0.8}),
            (-0.20, neck_y - 0.10, 0.05, {"upperarm01.R": 0.8}),
            (-0.38, neck_y - 0.30, 0.09, {"lowerarm01.R": 0.8}),
        ]

    def test_top_anchor_follows_this_bodys_neck(self):
        ns = load_gown_pure_namespace()
        tall = ns["gown_anatomy"](self._rows(neck_y=1.524, upperleg_y=0.852))
        anchors = ns["gown_ring_anchor_ys"](tall)
        self.assertGreater(anchors[-1], 1.50)  # old fixed top ring was 1.44 (aisha)
        self.assertAlmostEqual(anchors[-1], tall["neck_y"] + 0.011 * tall["scale"], places=6)
        short = ns["gown_anatomy"](self._rows(neck_y=1.427, upperleg_y=0.759, height=1.646))
        self.assertAlmostEqual(ns["gown_ring_anchor_ys"](short)[-1],
                                 short["neck_y"] + 0.011 * short["scale"], places=6)

    def test_scoop_mid_is_this_bodys_neck_base(self):
        ns = load_gown_pure_namespace()
        a = ns["gown_anatomy"](self._rows(neck_y=1.524, upperleg_y=0.852))
        # neck-dominant rows start at neck_y-0.045 in this fixture
        self.assertAlmostEqual(a["neck_min_y"], 1.524 - 0.045, places=6)

    def test_anchors_increase_and_hem_is_mid_thigh(self):
        ns = load_gown_pure_namespace()
        for neck_y, leg_y, h in ((1.429, 0.786, 1.666), (1.427, 0.759, 1.646), (1.524, 0.852, 1.750)):
            a = ns["gown_anatomy"](self._rows(neck_y, leg_y, h))
            ys = ns["gown_ring_anchor_ys"](a)
            self.assertEqual(ys, sorted(ys))
            self.assertEqual(len(set(ys)), len(ys))
            self.assertLess(ys[0], leg_y)  # hem below the upperleg centroid

    def test_sleeve_stations_follow_the_arm_axis(self):
        ns = load_gown_pure_namespace()
        pts = ns["sleeve_axis_points"]((0.20, 1.32, 0.05), (0.38, 1.12, 0.09))
        ts = [t for t, _ in pts]
        self.assertEqual(ts[0], 0.0)          # first station ON the shoulder point (inside the torso wall)
        self.assertLessEqual(max(ts), 0.60)  # short exam sleeve: ends before the elbow
        for _t, p in pts:
            # every station lies ON the shoulder->elbow axis (z drifts with the arm)
            self.assertAlmostEqual(p[2], 0.05 + (_t * 0.04), places=6)

    def test_sleeve_ring_centres_on_the_arm_not_z0(self):
        ns = load_gown_pure_namespace()
        # band around an arm whose centre is z=0.10 (the old code centred rings at z=0)
        band = [(0.30, 1.10, 0.10), (0.30, 1.16, 0.10), (0.30, 1.13, 0.04), (0.30, 1.13, 0.16)]
        axis = (1.0, -0.55, 0.22)
        n = sum(c * c for c in axis) ** 0.5
        axis = tuple(c / n for c in axis)
        _ru, _rv, u, v, centre = ns["sleeve_ring_radii"](band, (0.30, 1.13, 0.10), axis, 0.018)
        self.assertEqual(centre, (0.30, 1.13, 0.10))
        # radii enclose every band point in the ring plane
        for p in band:
            du = sum((p[i] - centre[i]) * u[i] for i in range(3))
            dv = sum((p[i] - centre[i]) * v[i] for i in range(3))
            self.assertLessEqual((du / _ru) ** 2 + (dv / _rv) ** 2, 1.0 + 1e-9, p)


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
