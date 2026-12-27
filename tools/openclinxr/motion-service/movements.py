"""Movement list: load, validate, and resolve ids / sentences to prompts.

The list is data (movements.json). A request may name a movement id or give a
sentence; a sentence is matched against each movement's patterns in list
order, first match wins (the same shape as the operator demo server.mjs
MOTION_PATTERNS / extractMotionPrompt). An unmatched sentence is used as a
free prompt with every mapped upper-body bone allowed.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

POSTURES = ("seated", "lying", "standing")
MOVEMENTS_PATH = Path(__file__).with_name("movements.json")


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
        for posture in POSTURES:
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


def resolve(request: dict, movements: list[dict]) -> dict:
    """Turn a request into {movement_id, label, prompt, allowed_bones, return_hands}."""
    posture = str(request.get("posture") or "seated").lower()
    if posture not in POSTURES:
        raise ValueError(f"posture must be one of {POSTURES}, got {posture!r}")
    mid = str(request.get("movement") or "").strip()
    sentence = str(request.get("prompt") or "").strip()
    if mid:
        for mov in movements:
            if mov["id"] == mid:
                return {
                    "movement_id": mid,
                    "label": mov["label"],
                    "prompt": prompt_sentence(mov, posture),
                    "allowed_bones": list(mov["allowed_bones"]),
                    "return_hands": list(mov["return_hands"]),
                    "posture": posture,
                }
        raise ValueError(f"unknown movement id: {mid!r}")
    if not sentence:
        raise ValueError("movement or prompt is required")
    mov = match_sentence(sentence, movements)
    if mov is not None:
        return {
            "movement_id": mov["id"],
            "label": mov["label"],
            "prompt": prompt_sentence(mov, posture),
            "allowed_bones": list(mov["allowed_bones"]),
            "return_hands": list(mov["return_hands"]),
            "posture": posture,
        }
    return {
        "movement_id": "free",
        "label": "Free prompt",
        "prompt": " ".join(sentence.split())[:240],
        "allowed_bones": None,  # None means every mapped bone (set by the engine)
        "return_hands": ["wrist.L", "wrist.R"],
        "posture": posture,
    }
