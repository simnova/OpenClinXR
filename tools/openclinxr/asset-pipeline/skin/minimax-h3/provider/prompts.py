"""Phenotype -> prompt text (the single owner of prompt construction).

Order follows the MiniMax guidance: task, layout, subject, material, exclusions.
References are named <Picture N> in the order they are sent.
"""
from __future__ import annotations

import json

from lib import skinlib as L

D = json.loads((L.DATA / "descriptors.json").read_text())


def _ladder(table, value) -> str:
    v = float(value or 0.0)
    for threshold, words in table:
        if v >= threshold:
            return words
    return table[-1][1]


def subject(phenotype: dict, sex: str) -> str:
    tone = D["tone"].get(phenotype.get("skin_tone"), D["tone"]["default"])
    return (f"a {int(phenotype['age'])}-year-old {D['sex'][sex]} with {tone}, "
            f"{_ladder(D['flush'], phenotype.get('flush'))} and "
            f"{_ladder(D['age_wrinkle'], phenotype.get('age_wrinkle'))}")


def edit_prompt(phenotype: dict, sex: str, region: str, with_portrait: bool) -> str:
    unit = D["unit"][region]
    parts = [
        "Task: retouch <Picture 1>, a flattened UV texture map of human skin for a 3D character, "
        f"showing the {unit}. Output the same texture map with realistic skin detail added.",
        "Layout: <Picture 2> is a layout guide with the same framing. Grey is the skin area to retouch. "
        "Red outlines mark the eyelids and lips: keep them exactly where they are. Blue marks the edge "
        "of the texture island. Keep the framing, size, orientation and every feature position of "
        "<Picture 1> unchanged.",
        f"Subject: the skin belongs to {subject(phenotype, sex)}.",
    ]
    if with_portrait:
        parts.append("<Picture 3> is a photograph of the same person: match its skin tone, "
                     "skin texture and apparent age.")
    parts += [
        "Material: photographic albedo, evenly lit by flat diffuse light, with fine pores, subtle "
        "natural colour variation and fine vellus texture.",
        "Exclusions: no shadows, no highlights, no specular shine, no makeup. Do not add, move or "
        "duplicate eyes, mouths, lips, nostrils, eyebrows or hair. No tattoos, scars, text, letters, "
        "numbers, logos, borders or background. Do not draw the guide colours.",
    ]
    return "\n".join(parts)


def portrait_prompt(phenotype: dict, sex: str) -> str:
    hair = str(phenotype.get("hair_color", "brown")).replace("_", " ")
    eyes = str(phenotype.get("eye_color", "brown")).replace("_", " ")
    top = str(phenotype.get("clothing_color", "grey")).replace("_", " ")
    return "\n".join([
        f"Task: a head-and-shoulders studio photograph of {subject(phenotype, sex)}.",
        f"Details: {hair} hair, {eyes} eyes, a plain {top} crew-neck top, facing the camera, "
        "neutral expression, centred, head and shoulders filling the frame.",
        "Light: flat, even, diffuse light from the front, no shadows on the face, plain mid-grey background.",
        "Exclusions: no text, letters or numbers, no jewellery, no makeup.",
    ])


PURPOSE = ("Purpose: reference material for a virtual standardized patient in a medical education "
           "simulation (clinical skills training); the skin must look clinically realistic.")


def turnaround_prompt(phenotype: dict, sex: str) -> str:
    """Route D, step D1: the target person in the exemplar's pose, framing, clothing and light.
    Always clothed in minimal underwear (operator exception to the Non-Goals, 2026-11-20); the
    unclothed variant was refused by MiniMax moderation (run5) and removed."""
    hair = str(phenotype.get("hair_color", "brown")).replace("_", " ")
    clothes = ("a plain grey strapless bandeau top and plain grey boy-short briefs"
               if sex == "female" else "plain grey boxer briefs")
    return "\n".join([
        f"Task: a full-body character turnaround of {subject(phenotype, sex)}, for a 3D character reference sheet.",
        PURPOSE,
        "Layout: two views side by side on one image: the front view on the left half, the back view "
        "on the right half, same scale, whole body from head to bare feet visible in both.",
        f"Pose and clothing: T-pose, arms straight out to the sides at shoulder height, palms down, "
        f"legs straight and slightly apart; {hair} hair cut very short; {clothes}, barefoot, so the skin "
        "of the arms, legs, torso and face is visible.",
        "Light: flat, even, shadowless studio light from all sides, plain light-grey background.",
        "Exclusions: no text, letters or numbers, no jewellery, no makeup, no props.",
    ])


def analogy_prompt(phenotype: dict, sex: str, region: str) -> str:
    """Route D, step D2. Pictures: 1 exemplar UV crop, 2 its layout guide, 3 the exemplar person
    rendered from that texture (T-pose front | back), 4 the target person (same pose)."""
    unit = D["unit"][region]
    return "\n".join([
        "Task: <Picture 1> is a flattened UV texture map of human skin for a 3D character, showing the "
        f"{unit}. <Picture 3> shows the person that texture produces when it is wrapped on the 3D body "
        "(T-pose, front view left, back view right). <Picture 4> shows a different person in the same "
        "pose. Output the texture map for the person in <Picture 4>, in exactly the layout of <Picture 1>.",
        PURPOSE,
        "Layout: <Picture 2> is a layout guide with the same framing as <Picture 1>. Grey is the skin area. "
        "Red outlines mark the eyelids and lips: keep them exactly where they are. Blue marks the edge "
        "of the texture island. Keep the framing, size, orientation and every feature position of "
        "<Picture 1> unchanged. It is a flat unwrapped map, not a photograph of a body.",
        f"Subject: the skin belongs to {subject(phenotype, sex)}; match the skin tone, skin texture and "
        "apparent age of the person in <Picture 4>.",
        "Material: flat unlit albedo, with fine pores, subtle natural colour variation and fine vellus texture.",
        "Exclusions: no shading, no shadows, no highlights, no specular shine, no makeup, no 3D relief. "
        "Do not add, move or duplicate eyes, mouths, lips, nostrils, eyebrows or hair. No tattoos, "
        "scars, text, letters, numbers, logos, borders or background. Do not draw the guide colours.",
    ])


# --- Round 3 (design "Round 3"); minimal, exploratory -----------------------------------

R3_MATERIAL = ("Material: flat unlit albedo colour map as read by a 3D renderer: no lighting, no "
               "shading, no depth, no 3D relief; fine pores, subtle natural colour variation and fine "
               "vellus texture.")
R3_EXCLUDE = ("Exclusions: no shadows, no highlights, no specular shine, no makeup. Do not add, move or "
              "duplicate eyes, mouths, lips, nostrils, eyebrows or hair. No tattoos, scars, text, letters, "
              "numbers, logos, borders or background.")


def r3_edit_prompt(phenotype: dict, sex: str, region: str, guide: bool, rotated: bool) -> str:
    unit = "face, shown upright" if (region == "face" and rotated) else D["unit"][region]
    layout = ("Layout: <Picture 2> is a layout guide with the same framing. Grey is the skin area to "
              "retouch. Red outlines mark the eyelids and lips: keep them exactly where they are. Blue "
              "marks the edge of the texture island. Do not draw the guide colours. " if guide else "Layout: ")
    layout += ("Keep the framing, size, orientation and every feature position of <Picture 1> unchanged; "
               "areas outside the skin stay as they are.")
    return "\n".join([
        "Task: retouch <Picture 1>, a flattened UV texture map of human skin for a 3D character, "
        f"showing the {unit}. Output the same texture map with realistic skin detail added.",
        layout, f"Subject: the skin belongs to {subject(phenotype, sex)}.", R3_MATERIAL, R3_EXCLUDE])


def r3_atlas_prompt(phenotype: dict, sex: str) -> str:
    return "\n".join([
        "Task: retouch <Picture 1>, the complete flattened UV texture atlas of a human body for a 3D "
        "character (separate islands for the head, torso, arms, hands, legs and feet). Output the same "
        "atlas with realistic skin detail added.",
        "Layout: keep every island's position, shape, size and orientation exactly; areas outside the "
        "islands and the flat grey patch stay unchanged.",
        f"Subject: the skin belongs to {subject(phenotype, sex)}.", R3_MATERIAL, R3_EXCLUDE])


SWATCH_PART = {"cheek": "cheek", "forearm": "inner forearm", "hand": "back of the hand"}


def r3_swatch_prompt(phenotype: dict, sex: str, part: str) -> str:
    return "\n".join([
        f"Task: a flat square texture sample of the {SWATCH_PART[part]} skin of {subject(phenotype, sex)}, "
        "about 4 cm across, skin filling the whole frame edge to edge.",
        R3_MATERIAL,
        "Exclusions: only skin in frame: no eyes, lips, nostrils, nails, knuckles, hair, jewellery, "
        "tattoos, text or background. No shadows, no highlights, no specular shine, no makeup."])


def closeup_prompt(phenotype: dict, sex: str) -> str:
    """Detail target: forearm and back of the hand of the target person, flat light (operator 2026-11-20)."""
    return "\n".join([
        f"Task: a close-up photograph of the left forearm and the back of the left hand of {subject(phenotype, sex)}.",
        PURPOSE,
        "Framing: the arm is horizontal, palm down, from just below the elbow to the fingertips, "
        "spanning the image width, sharp focus on the skin; plain light-grey background.",
        "Light: flat, even, shadowless studio light from all sides.",
        "Exclusions: no text, letters or numbers, no jewellery, no watch, no nail polish, no tattoos, no props.",
    ])


def render_edit_prompt(phenotype: dict, sex: str, view: str, young: bool = False) -> str:
    """Render-space edit: <Picture 1> is a flat-lit render of the case body; H3 adds skin detail in
    place, and the result is projected back onto the texture (render_edit.py)."""
    what = {"face": "a front view of the head and neck", "hand": "a top view of the back of the hand and the forearm",
            "face34L": "a three-quarter view of the head", "face34R": "a three-quarter view of the head",
            "neck": "a front view of the neck and upper chest",
            "palm": "a view of the palm of the hand and the inner forearm",
            "uarm": "a front view of the shoulder and upper arm", "legs": "a front view of the legs and feet"}[view]
    keep = {"face": "the eyes, eyelids, nose, nostrils, lips and ears", "hand": "the fingers, knuckles, nails and wrist",
            "face34L": "the eye, eyelids, nose, lips and ear", "face34R": "the eye, eyelids, nose, lips and ear",
            "neck": "the jaw line, chin, neck and collarbones",
            "palm": "the fingers, palm creases, thumb and wrist",
            "uarm": "the shoulder, armpit, elbow and the grey garment", "legs": "the knees, ankles, feet, toes and the grey garment"}[view]
    return "\n".join([
        f"Task: retouch <Picture 1>, a render of a 3D character showing {what}, lit by flat, even, shadowless "
        "light. Output the same image with photographic skin detail added to the skin.",
        PURPOSE,
        f"Layout: keep the framing, size, outline and the position and shape of {keep} exactly as in "
        "<Picture 1>; keep the plain white background.",
        f"Subject: the skin belongs to {subject(phenotype, sex)}." if not young else
        f"Subject: the skin belongs to a healthy {int(phenotype['age'])}-year-old {D['sex'][sex]} with smooth "
        f"{D['tone'].get(phenotype.get('skin_tone'), D['tone']['default'])}.",
        ("Material: fine pores, fine lines, subtle natural colour variation and fine vellus texture, at the "
         "same skin tone as <Picture 1>; keep the flat, even light.") if not young else
        ("Material: fine pores, subtle natural colour variation and fine vellus texture of young adult skin, "
         "at the same skin tone as <Picture 1>; do not add wrinkles or deepen existing lines; keep the flat, even light."),
        "Exclusions: no new shadows, highlights or shine; no eyebrows, no hair, no makeup, no jewellery, "
        "no tattoos, no text, letters or numbers.",
    ])
