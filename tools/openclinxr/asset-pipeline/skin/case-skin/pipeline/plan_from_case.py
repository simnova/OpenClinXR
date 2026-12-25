"""Case blueprint -> <run>/plan.json and <run>/base/phenotype.json. The case is the phenotype source.

  python3 -m pipeline.plan_from_case --case <caseId> --actor <actorId> --run <run dir>
      [--override <key=value> ...]

Case-skin (free route only): overrides fill fields the case leaves empty (from
cast.json). An override that contradicts a value the case DOES set is refused,
as is any override of `age`. plan refuses (non-zero, writing nothing) when the
case age is below 18, missing, or not a number: this tool never builds a child.

Order (operator, 2026-11-24): case description -> Anny body -> MakeHuman matched to Anny -> this skin
station. Every stage reads the case, so the plan copies the case phenotype verbatim (eye_color, hair_color,
age, ...) from the scenario-fixtures export; nothing is copied from an Anny manifest. toneLab is the
`tone_anchors_Lab` entry for the case skin_tone in skin/families/tone-report.json.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import NoReturn

from lib.paths import repo_root

FIXTURE = "packages/openclinxr/scenario-fixtures/generated/actor-phenotype.v1.json"
TONES = "tools/openclinxr/asset-pipeline/skin/families/tone-report.json"
SKINS_DIRS = tuple(f".openclinxr-local/provider-cache/skins/sources/{s}/extracted"
                   for s in ("makehuman-skins01", "makehuman-skins02", "makehuman-system-skins"))
# Case spellings of one anchored tone. tone-report.json falsifier.detail: "warm_medium(medium_warm)"
# (the case fixtures use both words; the report counts them as one tone).
TONE_ALIASES = {"medium_warm": "warm_medium"}
# tone-report.json measured warm_light on a lit reference image; used as albedo it reads grey-green in the
# app. This is the face-mask median of the asthma parent's shipped albedo, which reads as light skin there.
ALBEDO_TONES = {"warm_light": [66.0, 14.6, 24.7]}


def sex(gender_presentation: object) -> str:
    """Same word rule as body_param._gender_presentation_to_macro: 'female' before 'male'."""
    text = str(gender_presentation).lower()
    if "female" in text:
        return "female"
    if "male" in text:
        return "male"
    raise SystemExit(f"plan_from_case: gender_presentation {gender_presentation!r} has no sex signal")


def refuse(reason: str) -> "NoReturn":
    """All refusals exit non-zero before anything is written ( UNDER-18 and override rules)."""
    raise SystemExit(f"plan_from_case refused: {reason}")


def check_age(value: object) -> float:
    """The case age, years. Refuses missing / non-numeric / under-18 (never builds a child)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        refuse(f"age {value!r} is missing or not a number; refusing (under-18 rule)")
    if not (value >= 18):  # also catches NaN
        refuse(f"age {value!r} is below 18; refusing (under-18 rule)")
    return float(value)


def apply_overrides(ph: dict, overrides: dict) -> tuple[dict, dict]:
    """Fill fields the case leaves empty. An override that contradicts a value the
    case DOES set is refused, and `age` may never be overridden."""
    applied: dict = {}
    for k, v in overrides.items():
        if k == "age":
            refuse("overrides may not set or change age")
        cur = ph.get(k)
        if cur is not None and cur != "" and cur != v:
            refuse(f"override {k}={v!r} contradicts case value {cur!r}")
        if cur != v:
            ph[k] = v
            applied[k] = v
    return ph, applied


def _plan_from(case: str, actor: str, ph_in: dict, overrides: dict | None, source: str) -> dict:
    root = repo_root()
    ph = dict(ph_in)
    _, applied = apply_overrides(ph, overrides or {})
    age = check_age(ph.get("age"))
    tone = ph.get("skin_tone")
    if not tone:
        raise SystemExit(f"plan_from_case: phenotype for {case}/{actor} carries no skin_tone; refusing (no tone is invented)")
    anchors = json.loads((root / TONES).read_text())["tone_anchors_Lab"]
    anchor = TONE_ALIASES.get(tone, tone)
    if anchor not in anchors:
        raise SystemExit(f"plan_from_case: no tone anchor for {tone!r} in {TONES}")
    return {"actorId": actor, "caseId": case, "phenotype": ph, "sex": sex(ph.get("gender_presentation")),
            "skinsDirs": list(SKINS_DIRS), "toneLab": ALBEDO_TONES.get(anchor, anchors[anchor]), "toneToken": tone, "toneAnchor": anchor,
            "maxUsd": 0, "overridesApplied": applied, "ageYears": age,
            "phenotypeSource": source}


def plan(case: str, actor: str, overrides: dict | None = None) -> dict:
    root = repo_root()
    entries = json.loads((root / FIXTURE).read_text())["entries"]
    if case not in entries or actor not in entries[case]:
        raise SystemExit(f"plan_from_case: {case}/{actor} not in {FIXTURE}")
    return _plan_from(case, actor, entries[case][actor]["phenotype"], overrides,
                      f"{FIXTURE} entries.{case}.{actor}")


def plan_from_phenotype_file(path: "str | Path", overrides: dict | None = None,
                             case: str | None = None, actor: str | None = None) -> dict:
    """Plan from a supplied phenotype JSON (an unregistered person).

    The file is either a flat phenotype dict, or {"caseId", "actorId", "phenotype"}
    ({"id"} is accepted as the actorId). --case/--actor override the file's ids.
    The under-18 refusal and tone rules are the same as the fixture path.
    """
    p = Path(path)
    if not p.is_file():
        raise SystemExit(f"plan_from_case: phenotype file {p} not found")
    doc = json.loads(p.read_text())
    if isinstance(doc, dict) and isinstance(doc.get("phenotype"), dict):
        ph = doc["phenotype"]
        case = case or doc.get("caseId") or "factory_person"
        actor = actor or doc.get("actorId") or doc.get("id")
    else:
        ph = doc
        case = case or "factory_person"
        actor = actor or doc.get("actorId") or doc.get("id") if isinstance(doc, dict) else actor
    if not isinstance(ph, dict) or not ph:
        raise SystemExit(f"plan_from_case: phenotype file {p} carries no phenotype object")
    if not actor:
        raise SystemExit(f"plan_from_case: phenotype file {p} carries no actorId/id and --actor was not given")
    return _plan_from(str(case), str(actor), ph, overrides, f"phenotype-json {p}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", default=None)
    ap.add_argument("--actor", default=None)
    ap.add_argument("--phenotype-json", default=None,
                    help="supplied phenotype JSON for an unregistered person; --case/--actor then optional")
    ap.add_argument("--run", required=True)
    ap.add_argument("--override", action="append", default=[],
                    help="key=value filling a field the case leaves empty; may be repeated")
    ap.add_argument("--base-skin", default=None, help="base-skins.json id to use instead of the nearest-tone pick")
    a = ap.parse_args()
    overrides: dict = {}
    for item in a.override:
        if "=" not in item:
            refuse(f"override {item!r} is not key=value")
        k, v = item.split("=", 1)
        overrides[k] = v
    if a.phenotype_json:
        p = plan_from_phenotype_file(a.phenotype_json, overrides, a.case, a.actor)
    elif a.case and a.actor:
        p = plan(a.case, a.actor, overrides)
    else:
        ap.error("--case and --actor are required unless --phenotype-json is given")
    if a.base_skin:
        p["basePick"] = a.base_skin
    run = Path(a.run)
    (run / "base").mkdir(parents=True, exist_ok=True)
    (run / "plan.json").write_text(json.dumps(p, indent=1) + "\n")
    (run / "base" / "phenotype.json").write_text(json.dumps(p["phenotype"], indent=1) + "\n")
    print(json.dumps({"run": str(run), "phenotype": p["phenotype"], "toneLab": p["toneLab"],
                      "overridesApplied": p["overridesApplied"]}))


if __name__ == "__main__":
    main()
