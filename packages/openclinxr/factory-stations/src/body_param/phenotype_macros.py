from __future__ import annotations

# ── #329 case-authored phenotype → MPFB macro dict ─────────────────────────────
# The case definition authors a CLINICAL phenotype (height_cm, age in YEARS, bmi,
# build, gender_presentation, ...). The MPFB body generator consumes MACRO floats
# (0..1). Nothing translated between them, so an authored height never reached a
# vertex and an unauthored body class was the median human at 0.5.
#
# #328 closed the height half of this gap on the materializer rail by solving the
# height macro against MPFB's OWN exported body (bake-measure-interpolate; a closed
# form is refused because stature is a function of height AND age AND gender — the
# Anny header measures `(height_cm-85)/115` wrong by up to 47 cm). This issue joins
# the CHAIN: the macro dict below is derived from the case's authored phenotype, and
# the height macro is solved against the model via the SAME probe machinery #328
# proved (one copy lives in materialize_mpfb_humanoid_candidate.py; imported lazily
# so there is no second solver — D1).
#
# The non-height translations are DETERMINISTIC case→macro maps anchored to MPFB's
# macro.json band semantics (data/targets/macrodetails/macro.json), not clinical
# claims: gender 0=female..1=male, age 0..0.1875=baby..child, 0.1875..0.5=child..
# young, 0.5..1=young..old, weight 0=min..1=max, muscle 0=min..1=max. A body that
# looks like the person the case describes is NOT claimed (the planted contract's
# NOT TESTED); the claim is that the case's authored values reach the generator and
# the height is honoured against the model's own measurement.

_AUTHORED_MACRO_KEYS = (
    "gender",
    "age",
    "muscle",
    "weight",
    "proportions",
    "height",
    "cupsize",
    "firmness",
)


def _clamp01(value: float) -> float:
    return min(max(float(value), 0.0), 1.0)


# CH2: a child body is built only from age 6 to 17. Below 6 is a plain
# refusal (no body, no approximation) in every builder that reads a case
# age; 18 and over is the adult path and is untouched here.
CHILD_BODY_MIN_AGE = 6.0
CHILD_BODY_MAX_AGE = 17.999


def authored_age_classification(age: object) -> str:
    """CH2b: THE one age decision every builder shares (generate_mesh.py,
    the MPFB materializer; compile.ts mirrors it in shared-schemas).

    Returns "missing" (None/absent), "invalid" (text, bool, NaN, infinity —
    an unnamed age is never read as an adult), "under_6" (a real number
    below 6, so 5.99 refuses), "child" (6 up to but not including 18, so
    17.5 is a child) or "adult" (18 and over).
    """
    if age is None:
        return "missing"
    if isinstance(age, bool) or not isinstance(age, (int, float)):
        return "invalid"
    years = float(age)
    if years != years or years in (float("inf"), float("-inf")):
        return "invalid"
    if years < CHILD_BODY_MIN_AGE:
        return "under_6"
    if years < 18.0:
        return "child"
    return "adult"


def child_body_age_refusal(age: object) -> str | None:
    """Plain refusal sentence for an age that may not build a child body.

    Fires for "under_6" and "invalid"/"missing" classifications (CH2b: NaN,
    null and text ages refuse instead of silently reading as adults);
    returns None for "child" and "adult". Callers whose age is genuinely
    optional (generate_mesh's absent-age adult default) classify the raw
    authored value themselves and only call this on a present age.
    """
    classification = authored_age_classification(age)
    if classification == "under_6":
        return (
            f"refusing: child body age {float(age):g} is below 6; children under 6 "
            "are not built (CH2)"
        )
    if classification == "invalid":
        return (
            f"refusing: child body age {age!r} is not a usable number of years; "
            "children under 6 are not built and an unnamed age is never read "
            "as an adult (CH2)"
        )
    if classification == "missing":
        return (
            "refusing: no child body age is stated; children under 6 are not "
            "built and an unnamed age is never read as an adult (CH2)"
        )
    return None


# CH2b: a supplied child's case weight reaches the body by VOLUME, not by
# the adult BMI anchor in _bmi_to_weight_macro below (BMI 25 ≈ average is
# an adult anchor; it left the heavy 10-year-old Leo 30% light). The solve
# probes the model's own closed, helper-free body mesh volume at the case
# height and bisects the weight macro (bounded [0, 1], a fixed small
# number of probes) so volume × BODY_DENSITY_KG_PER_LITRE matches the case
# weight. Within 5% is the target; a nearest endpoint within 15% builds
# with a plain warning naming both numbers; beyond 15% the build refuses.
BODY_DENSITY_KG_PER_LITRE = 1.0
WEIGHT_SOLVE_TARGET_TOLERANCE = 0.05
WEIGHT_SOLVE_REFUSE_TOLERANCE = 0.15
WEIGHT_SOLVE_BISECT_STEPS = 8

# CH2c heavy children: measured hard caps for the two-stage extension past
# the authored weight range (owner decision 2026-12-27). Leo (10 y, 140 cm,
# 48 kg) probes at the CORRECT stature (height re-solved per variant),
# face-normal flips vs the weight-1/no-fat base at the same stature:
#   Anny:  fat set clean to 0.45 at w=1 (0.48 flips at the lateral waist);
#          fat 0.45 + w>=1.87 flips 2 faces; (fat 0.40, w 2.0) clean,
#          47.94 kg at 140 cm.
#   MPFB:  fat 0.32 already flips 4 faces at the lateral waist at correct
#          stature; extension-only is clean to e=1.5 (45.3 kg) and
#          (fat 0.25, e=1.0) is clean at 46.5 kg (fat 0.28 flips 4,
#          fat 0.18 + e=1.5 flips 1) — caps fat 0.25 / weight-equivalent
#          3.0 (e = (w-1)/2), the last measured clean endpoint pair.
# Caps are the last MEASURED clean endpoints on the walked path, per model;
# the solve stops at them and the 5%/15% tiers judge the result. The same
# stock fat/measure shapes (labels/paths below) drive both models.
CHILD_FAT_CAP_ANNY = 0.40
CHILD_FAT_CAP_MPFB = 0.25
CHILD_WEIGHT_EXT_CAP = 2.0
CHILD_WEIGHT_CAP_MPFB = 3.0
# (local-change label, MPFB target path) — the stock fat/measure set:
# waist/hips/thigh/upperarm/bust circumferences, limb fat both sides,
# buttocks volume, belly bulge. Every shape is a bundled stock target;
# the only solved numbers are the uniform fat scale and the weight macro.
CHILD_FAT_TARGETS = (
    ("measure-waist-circ-incr", "torso/measure-waist-circ-incr.target.gz"),
    ("measure-hips-circ-incr", "torso/measure-hips-circ-incr.target.gz"),
    ("measure-thigh-circ-incr", "legs/measure-thigh-circ-incr.target.gz"),
    ("measure-upperarm-circ-incr", "arms/measure-upperarm-circ-incr.target.gz"),
    ("measure-bust-circ-incr", "torso/measure-bust-circ-incr.target.gz"),
    ("l-upperleg-fat-incr", "legs/l-upperleg-fat-incr.target.gz"),
    ("r-upperleg-fat-incr", "legs/r-upperleg-fat-incr.target.gz"),
    ("l-upperarm-fat-incr", "arms/l-upperarm-fat-incr.target.gz"),
    ("r-upperarm-fat-incr", "arms/r-upperarm-fat-incr.target.gz"),
    ("l-lowerarm-fat-incr", "arms/l-lowerarm-fat-incr.target.gz"),
    ("r-lowerarm-fat-incr", "arms/r-lowerarm-fat-incr.target.gz"),
    ("buttocks-volume-incr", "buttocks/buttocks-volume-incr.target.gz"),
    ("bulge-incr", "pelvis/bulge-incr.target.gz"),
)
CHILD_FAT_LABELS = tuple(label for label, _path in CHILD_FAT_TARGETS)


class WeightSolveRefused(RuntimeError):
    """The nearest reachable body is beyond the 15% refusal tolerance."""

    def __init__(self, info: dict):
        self.info = info
        range_text = (
            f"the measured clean caps (weight macro <= {info['weightCap']:g}, "
            f"fat scale <= {info['fatCap']:g})"
            if "weightCap" in info and "fatCap" in info
            else "the weight macro range (0..1)"
        )
        super().__init__(
            "refusing: case weight "
            f"{info['targetKg']:g} kg cannot be reached within {range_text}; "
            f"the nearest body measures {info['achievedKg']:.1f} kg "
            f"({info['errorPercent']:.1f}% away, beyond 15%); no body is built"
        )


def target_weight_kg(authored: dict) -> float | None:
    """The case weight in kg: authored weight_kg, else bmi × height²."""
    weight = authored.get("weight_kg")
    if isinstance(weight, (int, float)) and not isinstance(weight, bool):
        kg = float(weight)
        if kg == kg and kg > 0:
            return kg
    bmi = authored.get("bmi")
    height_cm = authored.get("height_cm")
    if (
        isinstance(bmi, (int, float)) and not isinstance(bmi, bool)
        and isinstance(height_cm, (int, float)) and not isinstance(height_cm, bool)
    ):
        bmi_f, height_f = float(bmi), float(height_cm)
        if bmi_f == bmi_f and height_f == height_f and bmi_f > 0 and height_f > 0:
            return bmi_f * (height_f / 100.0) ** 2
    return None


def solve_weight_macro_for_volume(probe_litres, target_kg: float, *, density: float = BODY_DENSITY_KG_PER_LITRE) -> tuple[float, dict]:
    """Bisect the weight macro in [0, 1] so probe volume × density hits target_kg.

    `probe_litres(weight_macro)` returns the closed helper-free body volume
    in litres at the case height. Fixed probing: the two endpoints, then
    WEIGHT_SOLVE_BISECT_STEPS bisection probes, then one final probe at the
    rounded macro actually returned — deterministic for a given model.
    Returns (macro, info); raises WeightSolveRefused (carrying the same
    info) when even the nearest endpoint is beyond 15% of the target.
    """
    target = float(target_kg)
    if target != target or target <= 0:
        raise ValueError(f"refusing: case weight {target_kg!r} kg is not a usable positive number")
    probes = 0

    def probe(macro_value: float) -> float:
        nonlocal probes
        probes += 1
        return float(probe_litres(macro_value)) * density

    lo, hi = 0.0, 1.0
    kg_lo = probe(lo)
    kg_hi = probe(hi)
    info: dict = {
        "targetKg": target,
        "densityKgPerLitre": density,
        "probes": probes,
        "method": (
            "bisection on the weight macro (bounded 0..1, "
            f"{WEIGHT_SOLVE_BISECT_STEPS} fixed steps after the endpoints) so the "
            "closed helper-free body mesh volume at the case height times the "
            "stated density matches the case weight"
        ),
    }

    def finish(macro_value: float, achieved_kg: float) -> tuple[float, dict]:
        error = abs(achieved_kg - target) / target
        rounded = round(float(macro_value), 4)
        if rounded != float(macro_value):
            achieved_kg = probe(rounded)
            error = abs(achieved_kg - target) / target
            macro_value = rounded
        info.update({
            "weightMacro": float(macro_value),
            "achievedKg": achieved_kg,
            "errorFraction": error,
            "errorPercent": error * 100.0,
            "probes": probes,
        })
        if error > WEIGHT_SOLVE_REFUSE_TOLERANCE:
            info["outcome"] = "refused_beyond_15pct"
            raise WeightSolveRefused(info)
        if error <= WEIGHT_SOLVE_TARGET_TOLERANCE:
            info["outcome"] = "within_5pct"
            info["warning"] = None
        else:
            info["outcome"] = "nearest_warning"
            info["warning"] = (
                f"WARNING: case weight {target:g} kg cannot be reached by the weight "
                f"macro range (0..1); the nearest body measures {achieved_kg:.1f} kg "
                f"({error * 100.0:.1f}% away) and is built as the nearest"
            )
        return float(macro_value), info

    f_lo = kg_lo - target
    f_hi = kg_hi - target
    if f_lo >= 0 and f_hi >= 0:
        return finish(lo, kg_lo)
    if f_lo <= 0 and f_hi <= 0:
        return finish(hi, kg_hi)
    # Target bracketed between the endpoints: bisect on the sign change.
    for _ in range(WEIGHT_SOLVE_BISECT_STEPS):
        mid = (lo + hi) / 2.0
        kg_mid = probe(mid)
        if (kg_mid - target) * f_lo <= 0:
            hi, f_hi = mid, kg_mid - target
        else:
            lo, f_lo = mid, kg_mid - target
    solved = (lo + hi) / 2.0
    return finish(solved, probe(solved))


def solve_child_weight_for_volume(probe_litres, target_kg: float, *, fat_cap: float, weight_cap: float = CHILD_WEIGHT_EXT_CAP, density: float = BODY_DENSITY_KG_PER_LITRE) -> tuple[float, float, dict]:
    """CH2c staged child weight solve: weight macro in [0,1] at fat 0, then
    the stock fat/measure set (uniform scale in [0, fat_cap]) at weight 1,
    then the weight macro past 1.0 up to weight_cap at fat = fat_cap —
    linear extension of the same stock shapes, stopping at the measured
    clean caps above. `probe_litres(weight_macro, fat_scale)` returns the
    closed helper-free body volume in litres at the case height (the
    caller maps weight>1 to its model's extension: Anny extrapolates the
    macro; MPFB extends phenotype state keys, e = (weight-1)/2).

    Fixed probing per stage (endpoints + WEIGHT_SOLVE_BISECT_STEPS, final
    probe at the rounded values) — deterministic. Returns
    (weight_macro, fat_scale, info); raises WeightSolveRefused with the
    final info when even the capped endpoint is beyond 15%.
    """
    target = float(target_kg)
    if target != target or target <= 0:
        raise ValueError(f"refusing: case weight {target_kg!r} kg is not a usable positive number")
    probes = 0

    def probe(macro_value: float, fat: float) -> float:
        nonlocal probes
        probes += 1
        return float(probe_litres(float(macro_value), float(fat))) * density

    info: dict = {
        "targetKg": target,
        "densityKgPerLitre": density,
        "fatCap": fat_cap,
        "weightCap": weight_cap,
        "method": (
            "staged volume solve: weight macro in [0,1] at fat 0; then the stock "
            "fat/measure shape set (uniform scale) at weight 1 up to the measured "
            "clean cap; then the weight macro extended past 1.0 (linear extension "
            "of the same stock shapes) up to the measured clean cap; volume x "
            f"{density:g} kg/L matches the case weight"
        ),
    }

    def finish(weight_macro: float, fat: float, achieved_kg: float, stage: str) -> tuple[float, float, dict]:
        rounded_w = round(float(weight_macro), 4)
        rounded_f = round(float(fat), 4)
        if rounded_w != float(weight_macro) or rounded_f != float(fat):
            achieved_kg = probe(rounded_w, rounded_f)
            weight_macro, fat = rounded_w, rounded_f
        error = abs(achieved_kg - target) / target
        info.update({
            "weightMacro": float(weight_macro),
            "fatScale": float(fat),
            "achievedKg": achieved_kg,
            "errorFraction": error,
            "errorPercent": error * 100.0,
            "probes": probes,
            "stage": stage,
        })
        if error > WEIGHT_SOLVE_REFUSE_TOLERANCE:
            info["outcome"] = "refused_beyond_15pct"
            raise WeightSolveRefused(info)
        if error <= WEIGHT_SOLVE_TARGET_TOLERANCE:
            info["outcome"] = "within_5pct"
            info["warning"] = None
        else:
            info["outcome"] = "nearest_warning"
            info["warning"] = (
                f"WARNING: case weight {target:g} kg cannot be reached within the measured "
                f"clean caps (weight macro <= {weight_cap:g}, fat scale <= {fat_cap:g}); "
                f"the nearest body measures {achieved_kg:.1f} kg ({error * 100.0:.1f}% away) "
                "and is built as the nearest"
            )
        return float(weight_macro), float(fat), info

    def bisect(lo, hi, f_lo, f_hi, value):
        """value(x) -> kg; f_lo/f_hi are kg-target at the ends. Monotone assumed."""
        for _ in range(WEIGHT_SOLVE_BISECT_STEPS):
            mid = (lo + hi) / 2.0
            kg_mid = value(mid)
            if (kg_mid - target) * f_lo <= 0:
                hi, f_hi = mid, kg_mid - target
            else:
                lo, f_lo = mid, kg_mid - target
        solved = (lo + hi) / 2.0
        return solved, value(solved)

    # Stage A: weight macro [0,1] at fat 0 (CH2b behaviour, unchanged).
    kg_lo = probe(0.0, 0.0)
    kg_hi = probe(1.0, 0.0)
    if kg_lo >= target and kg_hi >= target:
        return finish(0.0, 0.0, kg_lo, "weight_in_range")
    if kg_lo <= target <= kg_hi:
        solved, kg = bisect(0.0, 1.0, kg_lo - target, kg_hi - target, lambda w: probe(w, 0.0))
        return finish(solved, 0.0, kg, "weight_in_range")
    if kg_hi < target:
        # Stage B: fat set at weight 1.
        kg_cap = probe(1.0, fat_cap)
        if kg_cap < target:
            # Stage C: extend the weight macro at fat = cap.
            kg_ext = probe(weight_cap, fat_cap)
            if kg_ext < target:
                return finish(weight_cap, fat_cap, kg_ext, "capped_both")
            solved, kg = bisect(1.0, weight_cap, kg_cap - target, kg_ext - target, lambda w: probe(w, fat_cap))
            return finish(solved, fat_cap, kg, "weight_extended_at_fat_cap")
        solved, kg = bisect(0.0, fat_cap, kg_hi - target, kg_cap - target, lambda f: probe(1.0, f))
        return finish(1.0, solved, kg, "fat_at_weight_1")
    # Target below the range: nearest endpoint (weight 0), tiers in finish().
    return finish(0.0, 0.0, kg_lo, "weight_in_range")


def assert_child_body_age(age: object) -> None:
    """Raise ValueError with the plain refusal when `child_body_age_refusal` fires."""
    refusal = child_body_age_refusal(age)
    if refusal is not None:
        raise ValueError(refusal)


# #670 — MPFB2 is a build-time tool (outputs ours, ledger row 100) and its bundled
# data/targets are CC0 1.0 (ledger row 101, verified 2026-08-12 #343). The macro
# values these cells publish are produced by this stage's own translators.
BODY_CELL_LICENCE = "MPFB2 build-time tool (row 100); MPFB2 data/targets CC0 1.0 (row 101)"


def _gender_presentation_to_macro(gender_presentation: object) -> float | None:
    """Parse a case-authored gender_presentation string into the MPFB gender macro
    (0.0 female .. 1.0 male). None when the presentation carries no sex signal."""
    text = str(gender_presentation).strip().lower()
    if not text or text == "none":
        return None
    # "female" CONTAINS the substring "male" — check female FIRST (word-boundary
    # order), or every female presentation reads as ambiguous.
    if "female" in text:
        return 0.0
    if "male" in text:
        return 1.0
    return None  # e.g. "child" — no sex signal; caller keeps the neutral default


def _years_to_age_macro(years: object) -> float:
    """Deterministic years→age-macro map anchored to macro.json's band boundaries.

    macro.json: age 0..0.1875 = baby..child, 0.1875..0.5 = child..young, 0.5..1.0 =
    young..old. The map is monotonic and passes through those anchors; it is a
    TRANSLATION of the authored years, not a claim that MPFB's age target is a
    validated clinical age model.
    """
    y = float(years)
    if y <= 1.0:
        return 0.02  # infant edge of the child band
    if y <= 12.0:
        return 0.05 + (y - 1.0) / 11.0 * (0.1875 - 0.05)  # baby..child → child band
    if y <= 18.0:
        return 0.1875 + (y - 12.0) / 6.0 * (0.5 - 0.1875)  # child → young
    if y <= 65.0:
        return 0.5 + (y - 18.0) / 47.0 * (0.85 - 0.5)  # young → middle-aged
    return _clamp01(0.85 + (y - 65.0) / 25.0 * 0.15)  # middle-aged → old


# #670 — THE body cells this stage can bake: the cartesian product of the age bands
# _years_to_age_macro actually implements (its five predicates + its own 90-year
# ceiling) with the three sex outcomes of _gender_presentation_to_macro. This is the
# single literal for the capability catalog — generate_body_cell_capability_manifest.py
# derives packages/openclinxr/asset-registry/src/body-cell-capability-manifest.json from
# THIS pack by calling these two translators (never a second table), so a change here IS
# the published capability. Stature is deliberately NOT an axis: height stays the #328
# solve-against-authored-height_cm path, which snapping to band ticks would fight.
# Empty cells stay in the pack: the factory can bake them whether or not the scenario
# bank currently occupies them (the bank occupies 4 of the 15).
BODY_CELL_PACK = [
    {
        "id": f"{age_band}_{sex}",
        "ageBand": age_band,
        "sex": sex,
        "yearsLo": years_lo,
        "yearsHi": years_hi,
        # Computed BY CALLING _years_to_age_macro at the band midpoint — the same
        # §9h discipline as the iris manifest's probe. Never retype the number.
        "ageMacro": round(_years_to_age_macro((years_lo + years_hi) / 2.0), 4),
        "genderMacro": _gender_presentation_to_macro(sex),
        "licence": BODY_CELL_LICENCE,
    }
    for age_band, years_lo, years_hi in (
        ("infant", 0.0, 1.0),
        ("child", 1.0, 12.0),
        ("young", 12.0, 18.0),
        ("adult", 18.0, 65.0),
        ("older", 65.0, 90.0),
    )
    for sex in ("female", "male", "unspecified")
]


def _bmi_to_weight_macro(bmi: object) -> float:
    """Deterministic bmi→weight-macro map (0=minweight .. 1=maxweight in macro.json).

    Anchored at bmi 25 (WHO normal/overweight boundary) ≈ the averageweight midpoint
    (0.5); linear to 0.05 at bmi 14 and 1.0 at bmi 35. A translation, not a clinical
    body-composition claim.
    """
    b = float(bmi)
    return _clamp01(0.05 + (b - 14.0) / 21.0 * 0.95)


def _build_to_muscle_macro(build: object) -> float:
    """Deterministic build-descriptor→muscle-macro map (0=minmuscle .. 1=maxmuscle).

    Authoring a `muscle` float takes precedence over the descriptor (checked by the
    caller). Unknown descriptors keep the neutral 0.5 (average) default.
    """
    text = str(build).strip().lower()
    if any(k in text for k in ("slender", "lean", "thin", "slim", "asthma", "frail")):
        return 0.3
    if any(k in text for k in ("athletic", "muscular", "fit", "toned")):
        return 0.7
    if any(k in text for k in ("heavy", "obese", "large", "stout", "stocky")):
        return 0.45
    return 0.5  # average / standard / unknown


def derive_macro_dict_from_authored_phenotype(
    authored: dict,
    *,
    base_macro: dict | None = None,
) -> tuple[dict, dict]:
    """#329 — translate a CASE-authored clinical phenotype into the MPFB macro dict.

    Every key `apply_macros`/`HumanService.create_human` consumes is produced here
    from an authored clinical key or a documented neutral default; the returned
    (macro, derivation) pair records WHICH authored key drove WHICH macro so the
    report can show that `bmi`/`build`/`gender_presentation` reached the generator
    instead of dying at the materializer.

    `height` is deliberately left at the base/default value — the caller solves it
    against the model's own body via solve_height_macro_from_stature (a closed-form
    height map is the refused treatment, see the module header).
    """
    if base_macro is None:
        base_macro = {}
    macro = {
        "gender": 0.5,
        "age": 0.5,
        "muscle": 0.5,
        "weight": 0.5,
        "proportions": 0.5,
        "height": 0.5,
        "cupsize": 0.5,
        "firmness": 0.5,
        "race": {"asian": 0.33, "caucasian": 0.33, "african": 0.33},
    }
    if base_macro:
        for k in _AUTHORED_MACRO_KEYS:
            if k in base_macro:
                macro[k] = float(base_macro[k])
        if isinstance(base_macro.get("race"), dict):
            macro["race"].update({k: float(v) for k, v in base_macro["race"].items()})

    derivation: dict[str, str] = {}

    # gender ← gender_presentation string (0=female .. 1=male); authored float wins.
    if isinstance(authored.get("gender"), (int, float)):
        macro["gender"] = _clamp01(authored["gender"])
        derivation["gender"] = "authored gender float"
    else:
        gp = _gender_presentation_to_macro(authored.get("gender_presentation"))
        if gp is not None:
            macro["gender"] = gp
            derivation["gender"] = "gender_presentation"
        else:
            derivation["gender"] = "default 0.5 (no sex signal in gender_presentation)"

    # age ← authored age in YEARS (the case's `age: 8` is years, not the MPFB macro).
    if isinstance(authored.get("age"), (int, float)):
        macro["age"] = round(_years_to_age_macro(authored["age"]), 4)
        derivation["age"] = "age (years) -> macro.json bands"
    else:
        derivation["age"] = "default 0.5 (no authored age)"

    # weight ← authored bmi (monotonic map); authored weight float wins.
    if isinstance(authored.get("weight"), (int, float)):
        macro["weight"] = _clamp01(authored["weight"])
        derivation["weight"] = "authored weight float"
    elif isinstance(authored.get("bmi"), (int, float)):
        macro["weight"] = round(_bmi_to_weight_macro(authored["bmi"]), 4)
        derivation["weight"] = "bmi -> weight macro"
    else:
        derivation["weight"] = "default 0.5 (no authored bmi/weight)"

    # muscle ← authored build descriptor (or authored muscle float).
    if isinstance(authored.get("muscle"), (int, float)):
        macro["muscle"] = _clamp01(authored["muscle"])
        derivation["muscle"] = "authored muscle float"
    elif authored.get("build"):
        macro["muscle"] = _build_to_muscle_macro(authored["build"])
        derivation["muscle"] = "build -> muscle macro"
    else:
        derivation["muscle"] = "default 0.5 (no authored build/muscle)"

    for key in ("proportions", "cupsize", "firmness"):
        if isinstance(authored.get(key), (int, float)):
            macro[key] = _clamp01(authored[key])
            derivation[key] = f"authored {key}"
        else:
            derivation[key] = f"default 0.5 (no authored {key})"

    # height is solved by the caller (never mapped here).
    derivation["height"] = "SOLVED against the model (bake-measure-interpolate, #328 machinery)"
    return macro, derivation
