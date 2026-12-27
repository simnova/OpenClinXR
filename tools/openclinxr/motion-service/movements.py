"""Movement list: load, validate, and resolve ids / sentences to prompts.

The list is data (movements.json) and carries each movement's kind:
"keyed" (calculated peak pose passed to Kimodo as key poses, Kimodo fills
between) or "calculated" (no Kimodo; the track is computed in calculated.py).
A request may name a movement id or give a sentence; a sentence is matched
against each movement's patterns in list order, first match wins. Combined
turn-head patterns (both ways, and the direction-less generic) come before
the single-direction turn patterns in list order and use lookaheads so
"turn your head left" still reaches turn-head-left.

A movement may omit a posture (omit_postures, currently lean-forward lying);
resolving it for that posture is an error the caller can see, not a silent
substitute. An unmatched sentence is a free prompt: it goes to Kimodo with
only upper-body bones allowed (arms, head, trunk above the pelvis) -- never
legs or pelvis, in any posture.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

POSTURES = ("seated", "lying", "standing")
MOVEMENTS_PATH = Path(__file__).with_name("movements.json")
KINDS = ("keyed", "calculated")

# Free prompts: arms, head and trunk only. spine01 (the pelvis-adjacent
# joint) and every leg/pelvis bone stay out in every posture.
FREE_ALLOWED_BONES = [
    "spine02",
    "spine03",
    "spine04",
    "neck02",
    "neck03",
    "head",
    "shoulder01.L",
    "upperarm01.L",
    "lowerarm01.L",
    "lowerarm02.L",
    "wrist.L",
    "shoulder01.R",
    "upperarm01.R",
    "lowerarm01.R",
    "lowerarm02.R",
    "wrist.R",
]


def prompt_sentence(mov: dict, posture: str) -> str:
    raw = mov.get("prompts", {}).get(posture, "")
    if isinstance(raw, list):
        return " ".join(raw)
    return str(raw)


def load_movements(path: Path | None = None) -> list[dict]:
    data = json.loads((path or MOVEMENTS_PATH).read_text())
    movements = data["movements"]
    validate_movements(movements)
    return movements


def validate_movements(movements: list[dict]) -> None:
    seen: set[str] = set()
    for mov in movements:
        mid = mov.get("id", "")
        if not mid or mid in seen:
            raise ValueError(f"movement id missing or duplicated: {mid!r}")
        seen.add(mid)
        if mov.get("kind") not in KINDS:
            raise ValueError(f"{mid}: kind must be one of {KINDS}, got {mov.get('kind')!r}")
        omit = set(mov.get("omit_postures", []))
        for posture in POSTURES:
            if posture in omit:
                if prompt_sentence(mov, posture).strip():
                    raise ValueError(f"{mid}: prompts[{posture}] present but posture is omitted")
                continue
            sentence = prompt_sentence(mov, posture)
            if not sentence.strip():
                raise ValueError(f"{mid}: no {posture} prompt sentence")
            lowered = sentence.lower()
            if "folded on" in lowered or "on one side" in lowered:
                raise ValueError(f"{mid}: {posture} sentence uses a known-bad resting shape")
        if not mov.get("allowed_bones"):
            raise ValueError(f"{mid}: allowed_bones is empty")
        for pat in mov.get("patterns", []):
            re.compile(pat)  # raises on a bad pattern at load, not per request
        for hand in mov.get("return_hands", []):
            if hand not in mov.get("allowed_bones", []) and hand not in ("wrist.L", "wrist.R"):
                raise ValueError(f"{mid}: return hand {hand} is not a wrist")


def match_sentence(text: str, movements: list[dict]) -> dict | None:
    lowered = " ".join(text.lower().split())
    for mov in movements:
        for pat in mov["patterns"]:
            if re.search(pat, lowered):
                return mov
    return None


def _resolved(mov: dict, posture: str) -> dict:
    return {
        "movement_id": mov["id"],
        "label": mov["label"],
        "kind": mov["kind"],
        "prompt": prompt_sentence(mov, posture),
        "allowed_bones": list(mov["allowed_bones"]),
        "return_hands": list(mov.get("return_hands", [])),
        "needs_target": bool(mov.get("needs_target", False)),
        "posture": posture,
    }


def resolve(request: dict, movements: list[dict]) -> dict:
    """Turn a request into {movement_id, kind, label, prompt, allowed_bones, ...}."""
    posture = str(request.get("posture") or "seated").lower()
    if posture not in POSTURES:
        raise ValueError(f"posture must be one of {POSTURES}, got {posture!r}")
    mid = str(request.get("movement") or "").strip()
    sentence = str(request.get("prompt") or "").strip()
    mov = None
    if mid:
        for cand in movements:
            if cand["id"] == mid:
                mov = cand
                break
        if mov is None:
            raise ValueError(f"unknown movement id: {mid!r}")
    elif sentence:
        mov = match_sentence(sentence, movements)
    else:
        raise ValueError("movement or prompt is required")
    if mov is not None:
        if posture in set(mov.get("omit_postures", [])):
            raise ValueError(
                f"{mov['id']} is not applicable for posture {posture!r} "
                f"(omitted in movements.json: {', '.join(mov.get('omit_postures', []))})"
            )
        return _resolved(mov, posture)
    return {
        "movement_id": "free",
        "label": "Free prompt",
        "kind": "kimodo",
        "prompt": " ".join(sentence.split())[:240],
        "allowed_bones": list(FREE_ALLOWED_BONES),
        "return_hands": ["wrist.L", "wrist.R"],
        "needs_target": False,
        "posture": posture,
    }
