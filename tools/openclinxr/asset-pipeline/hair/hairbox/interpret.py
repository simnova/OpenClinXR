"""Hair description -> groom parameters, using the playbook lexicon (longest phrase wins).

This is the deterministic stand-in for the language understanding the "model in the box"
would do. Unknown words are reported back, so new vocabulary can be added to the playbook.
"""
import re


def _find(text, phrases):
    hits = [(len(p), p) for p in phrases if re.search(r"(?<![a-z])" + re.escape(p) + r"(?![a-z])", text)]
    return max(hits)[1] if hits else None


def interpret(description, playbook):
    text = " " + description.lower().replace("-", " ").replace("_", " ") + " "
    text_raw = description.lower()
    lex = playbook["lexicon"]
    d = playbook["defaults"]
    out = {"notes": []}

    hits = {}
    for style, words in lex["style"].items():
        w = _find(text_raw, words) or _find(text, [x.replace("-", " ") for x in words])
        if w:
            hits[style] = w
    # A named part is structure; "pulled back" is a modifier on top of it. With both, keep the
    # part and raise its pull-back ("side part, slightly pulled back").
    parts = [s for s in hits if s != "swept-back"]
    out["pull_back"] = None
    if "ponytail" in hits:                      # "pulled back into a ponytail" is a ponytail
        best = ("ponytail", hits["ponytail"])
    elif parts and "swept-back" in hits:
        best = max(((s, hits[s]) for s in parts), key=lambda x: len(x[1]))
        slight = re.search(r"(slightly|a bit|a little|loosely)\s+(\w+\s+)?" + re.escape(hits["swept-back"]), text_raw)
        out["pull_back"] = 0.5 if slight else 0.7
    elif hits:
        best = max(hits.items(), key=lambda x: len(x[1]))
    else:
        best = None
    out["style"] = best[0] if best else d["style"]
    out["notes"].append(f"style={out['style']}" + (f" ('{best[1]}')" if best else " (default)")
                        + (f" pull_back={out['pull_back']}" if out["pull_back"] is not None else ""))

    # Modifiers: fringe / bangs, fade, ponytail tie height.
    out["fringe"] = None
    fr = None
    for kind, words in lex.get("fringe", {}).items():
        w = _find(text, words)
        if w and (fr is None or len(w) > len(fr[1])):
            fr = (kind, w)
    if fr:
        out["fringe"] = fr[0]
        out["notes"].append(f"fringe={fr[0]} ('{fr[1]}')")
        if not best and fr[0] in ("blunt", "curtain"):
            out["style"] = "center-part"           # bangs with no named part: no visible side part
            out["notes"][0] = "style=center-part (implied by the fringe)"
    out["fade"] = None
    fd = None
    for kind, spec in lex.get("fade", {}).items():
        w = _find(text, spec["words"])
        if w and (fd is None or len(w) > len(fd[1])):
            fd = (kind, w)
    if fd:
        spec = lex["fade"][fd[0]]
        out["fade"] = dict({k: v for k, v in spec.items() if k != "words"}, kind=fd[0])
        out["notes"].append(f"fade={fd[0]} ('{fd[1]}')")
    short_styles = lex.get("short_styles", ["crop"])
    if not best and out["fade"]:
        # A fade with no named style: a men's short top (crop), fringe or not.
        out["style"] = "crop"
        out["notes"][0] = "style=crop (implied by the fade)"
    if out["fringe"] and out["style"] in short_styles and out["fringe"] in ("blunt", "curtain"):
        out["fringe"] = "textured"                 # a fringe on a short cut ends mid-forehead
        out["notes"].append("fringe=textured (short cut)")
    out["curl"] = None
    cu = None
    for kind, spec in lex.get("curl", {}).items():
        w = _find(text, spec["words"])
        if w and (cu is None or len(w) > len(cu[1])):
            cu = (kind, w)
    if cu:
        spec = lex["curl"][cu[0]]
        out["curl"] = {"radius": spec["radius"], "period": spec["period"], "kind": cu[0]}
        out["notes"].append(f"curl={cu[0]} ('{cu[1]}')")
    out["tie_u"] = None
    if out["style"] in ("ponytail", "bun"):
        for kind, spec in lex.get("tie", {}).items():
            # Hyphenated phrases match the raw text; spaced phrases match the
            # normalized text (mirrors the style lookup above).
            if _find(text_raw, spec["words"]) or _find(text, [x.replace("-", " ") for x in spec["words"]]):
                out["tie_u"] = spec["u"]
                out["notes"] = [n for n in out["notes"] if not n.startswith("tie=")]
                out["notes"].append(f"tie={kind}")

    side = None
    for s, words in lex["part_side"].items():
        if _find(text, words):
            side = s
    if side and out["style"] == "side-part":
        out["part_side"] = side

    length = None
    for name, spec in lex["length"].items():
        w = _find(text, spec["words"])
        if w and (length is None or len(w) > len(length[1])):
            length = (name, w)
    out["length"] = length[0] if length else d["length"]
    out["length_stated"] = bool(length)
    if not length and (out["style"] in lex.get("short_styles", ["crop"]) or out["fade"]):
        out["length"] = "short"                    # a men's short cut or a fade is short unless told otherwise
    if not length and out["style"] in ("bun", "ponytail"):
        out["length"] = "long"                     # long enough to tie
    out["floor"] = lex["length"][out["length"]]["floor"]
    out["strand_len"] = lex["length"][out["length"]].get("strand_len")
    out["hem"] = lex["length"][out["length"]].get("hem", 0.04)
    out["notes"].append(f"length={out['length']} (floor {out['floor']:+.2f} m)")

    colour = _find(text, list(lex["color"]))
    hexm = re.search(r"#[0-9a-f]{6}", text_raw)
    out["color"] = hexm.group(0) if hexm else (lex["color"][colour] if colour else d["color"])
    out["notes"].append(f"color={out['color']}" + (f" ('{colour}')" if colour else ""))

    vol = _find(text, list(lex["volume"]))
    out["volume"] = lex["volume"][vol] if vol else d["volume"]
    tex = _find(text, list(lex["texture"]))
    out["wave"] = lex["texture"][tex] if tex else d["wave"]
    if tex:
        out["notes"].append(f"texture={tex}")

    known = set()
    for group in ("style", "part_side", "fringe"):
        for words in lex[group].values():
            known.update(w for p in words for w in p.split())
    for group in ("length", "fade", "tie", "curl"):
        for spec in lex.get(group, {}).values():
            known.update(w for p in spec["words"] for w in p.split())
    for group in ("color", "volume", "texture"):
        known.update(w for p in lex[group] for w in p.split())
    filler = {"a", "an", "the", "with", "and", "hair", "hairstyle", "of", "in", "on", "slightly", "very",
              "little", "bit", "that", "is", "length", "style", "cut", "to", "at", "it", "into", "up", "tied", "back",
               "classic", "modern", "sides", "side", "top", "clean", "sharp", "fresh", "haircut", "messy", "mens",
               "men's", "guy", "male", "his", "on", "long", "short", "neat", "textured"}
    words = set(re.findall(r"[a-z]+", text)) - known - filler
    out["unknown_words"] = sorted(words)
    return out
