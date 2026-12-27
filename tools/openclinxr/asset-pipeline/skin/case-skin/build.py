#!/usr/bin/env python3
"""Case-skin CC0 skin tool: case phenotype -> candidate GLB, no paid calls.

Builds one actor's skin maps from its case phenotype and embeds them in a copy
of the shipped GLB. The free route is the only route: CC0 pack skins picked by
tone, $0 redit ops, embed at 2048 px. Under-18 actors are refused before
anything is written.

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/build.py \\
    --glb <in.glb> --out <out.glb> [--provenance in --output-provenance out] [--work dir]

--glb names the actor: its basename (minus .glb) must be a cast.json entry.
--provenance/--output-provenance write the output sidecar: a new top byteLineage
level nesting the previous one (eye-tool shape) plus the CC0 sources and licence.
--work keeps the run stages (default: a fresh temp dir). Blender comes from
OPENCLINXR_BLENDER_53 and must carry MPFB 2.0.18 (base_body asserts both).

Stages: plan_from_case --override ... (cast overrides) -> Blender base_body ->
regions -> gates --columns -> composite (control) -> recipe -> redit_chain ->
embed_skin_glb. Output is deterministic: running it twice gives identical GLB
bytes (the sidecar's correctedAt timestamp is the only per-run value).
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import NoReturn

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[4]
TOOL = "tools/openclinxr/asset-pipeline/skin/case-skin/build.py"
CAST = HERE / "cast.json"
LICENSE = "CC0"


def fail(msg: str) -> "NoReturn":
    raise SystemExit(f"case-skin build: {msg}")


def sh(cmd: list, cwd: Path, extra_env: dict | None = None) -> str:
    env = dict(os.environ)
    env.update(extra_env or {})
    r = subprocess.run([str(c) for c in cmd], cwd=cwd, env=env,
                       capture_output=True, text=True, check=False)
    sys.stdout.write(r.stdout)
    sys.stderr.write(r.stderr)
    if r.returncode:
        fail(f"{' '.join(str(c) for c in cmd[:6])} exited {r.returncode}")
    return r.stdout


def sha_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def blender_bin() -> Path:
    raw = os.environ.get("OPENCLINXR_BLENDER_53", "")
    if not raw:
        fail("OPENCLINXR_BLENDER_53 is unset; set it to the Blender 5.3 binary "
             "(e.g. $HOME/Applications/Blender-5.3.app/Contents/MacOS/Blender)")
    b = Path(raw)
    if not (b.is_file() and os.access(b, os.X_OK)):
        fail(f"OPENCLINXR_BLENDER_53={raw} is not an executable file")
    return b


def nest_verbatim(text: str, before: str, doc: dict) -> str:
    """Put the previous byteLineage back as its original text, so a diff shows only the new level."""
    old = re.search(r'\n +"byteLineage": ', before)
    new = [m for m in re.finditer(r'\n +"byteLineage": ', text)][1:2]
    if not old or not new:
        return text
    dec = json.JSONDecoder()
    _, old_end = dec.raw_decode(before, old.end())
    _, new_end = dec.raw_decode(text, new[0].end())
    out = text[:new[0].start()] + before[old.start():old_end] + text[new_end:]
    return out if json.loads(out) == doc else text


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--provenance", default=None, help="input sidecar to nest under the new level")
    ap.add_argument("--output-provenance", default=None, help="where to write the output sidecar")
    ap.add_argument("--work", default=None, help="run stages dir (default: fresh temp dir)")
    ap.add_argument("--actor", default=None, help="cast.json actorByGlb key; defaults to the input basename (chain replay passes it because intermediate outputs are not named for the actor)")
    ap.add_argument("--phenotype", default=None,
                    help="supplied phenotype JSON for an unregistered person; cast.json membership is not consulted")
    ap.add_argument("--base-skin", default=None, help="base-skins.json id (phenotype route; cast route reads it from cast.json)")
    ap.add_argument("--size", type=int, default=2048, help="embedded skin map size in texels (default 2048)")
    ap.add_argument("--normal-base", default=None,
                    help="base tangent-space normal PNG (CC0 Vitruvian relief) blended into the skin normal map before embed")
    ap.add_argument("--normal-base-mix", type=float, default=0.55, help="normal_base RNM blend mix in [0, 1]")
    a = ap.parse_args()
    if bool(a.provenance) != bool(a.output_provenance):
        fail("--provenance and --output-provenance must be given together")
    in_glb, out_glb = Path(a.glb), Path(a.out)
    base = a.actor or (in_glb.name[:-4] if in_glb.name.endswith(".glb") else in_glb.name)
    py = sys.executable
    cenv = {"PYTHONPATH": str(HERE)}
    if a.phenotype:
        entry = {"caseId": "factory_person", "actorId": base, "overrides": {}}
        ph_doc = json.loads(Path(a.phenotype).read_text())
        if isinstance(ph_doc, dict):
            entry["caseId"] = ph_doc.get("caseId") or entry["caseId"]
            entry["actorId"] = ph_doc.get("actorId") or ph_doc.get("id") or base
        work = Path(a.work) if a.work else Path(tempfile.mkdtemp(prefix="case-skin-"))
        run = work / "run"
        sh([py, "-m", "pipeline.plan_from_case", "--phenotype-json", a.phenotype,
            "--actor", entry["actorId"], "--run", run,
            *(("--base-skin", a.base_skin) if a.base_skin else ())],
           HERE, cenv)
    else:
        cast = json.loads(CAST.read_text()).get("actorByGlb", {})
        if base not in cast:
            fail(f"{base} is not in cast.json actorByGlb; refusing")
        entry = cast[base]
        work = Path(a.work) if a.work else Path(tempfile.mkdtemp(prefix="case-skin-"))
        run = work / "run"
        overrides = [f"{k}={v}" for k, v in (entry.get("overrides") or {}).items()]
        sh([py, "-m", "pipeline.plan_from_case", "--case", entry["caseId"],
            "--actor", entry["actorId"], "--run", run, *(x for o in overrides for x in ("--override", o)),
            *(("--base-skin", entry["baseSkin"]) if "baseSkin" in entry else ())],
           HERE, cenv)
    sh([blender_bin(), "--background", "--factory-startup",
        "--python", HERE / "blender" / "base_body.py", "--",
        "--phenotype", run / "base" / "phenotype.json", "--out", run / "base"], REPO_ROOT)
    sh([py, "-m", "pipeline.regions", "--run", run], HERE, cenv)
    sh([py, "-m", "pipeline.gates", "--run", run, "--columns"], HERE, cenv)
    sh([py, "-m", "pipeline.composite", "--run", run], HERE, cenv)
    sh([py, "-m", "optimise.recipe", "--run", run, "--from", "control",
        "--out", run / "chain.json"], HERE, cenv)
    sh([py, "-m", "optimise.redit_chain", "--run", run, "--chain", run / "chain.json",
        "--out", run / "redit"], HERE, cenv)
    redit_steps = sorted(p for p in (run / "redit").iterdir() if p.is_dir())
    if not redit_steps:
        fail("redit_chain produced no step dirs")
    final_skin = redit_steps[-1]
    if a.normal_base:
        if not Path(a.normal_base).is_file():
            fail(f"--normal-base {a.normal_base} is not a file")
        blended_skin = run / "normal-base"
        sh([py, "-m", "ops.normal_base", "--src", final_skin, "--dst", blended_skin,
            "--base", a.normal_base, "--mix", str(a.normal_base_mix)], HERE, cenv)
        final_skin = blended_skin
    embed_args = [py, HERE / "embed_skin_glb.py", "--glb", in_glb, "--skin", final_skin,
                  "--out", out_glb, "--size", str(a.size), "--maps", "albedo,normal,roughness",
                  "--actor", base]
    embed_args += ["--skip-cast-check"] if a.phenotype else ["--cast", CAST]
    sh(embed_args, REPO_ROOT)

    pick = json.loads((run / "base" / "base-pick.json").read_text())
    cc0 = [{"id": pick["id"], "png": pick["png"], "sha256": pick["sha256"],
            "license": pick.get("license", LICENSE)}]
    print(f"SOURCES cc0={json.dumps(cc0)}")
    print(f"BUILT {out_glb} sha={sha_file(out_glb)} bytes={out_glb.stat().st_size}")

    if a.provenance:
        prev_sidecar = Path(a.provenance)
        prev = json.loads(prev_sidecar.read_text()) if prev_sidecar.is_file() else {}
        raw = out_glb.read_bytes()
        level = {
            "correctedBy": TOOL,
            "correctedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "recordedBefore": {
                "outputSha256": prev.get("outputSha256"),
                "outputBytes": prev.get("outputBytes"),
                "byteLineage": prev.get("byteLineage"),
            },
            "preImageSha256": sha_file(in_glb),
            "preImageBytes": in_glb.stat().st_size,
            "derivationArgv": ["mise", "exec", "--", "python3", TOOL, "--glb", "{pre}", "--out", "{out}"],
            "reproduction": "byte-identical to the shipped file",
            "why": f"case-skin CC0 rebuild for {entry['caseId']}/{entry['actorId']}",
            "cc0Sources": cc0,
            "license": LICENSE,
        }
        sc = dict(prev)
        sc["outputSha256"] = hashlib.sha256(raw).hexdigest()
        sc["outputBytes"] = len(raw)
        sc["byteLineage"] = level
        sc["caseSkinR1"] = {
            "tool": TOOL,
            "caseId": entry["caseId"],
            "actorId": entry["actorId"],
            "overrides": entry.get("overrides", {}),
            "cc0Sources": cc0,
            "license": LICENSE,
            "maps": "albedo,normal,roughness",
            "size": a.size,
        }
        dest = Path(a.output_provenance)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            raw_text = prev_sidecar.read_text() if prev_sidecar.is_file() else ""
            m = re.search(r'\n( +)"', raw_text)
            indent = len(m.group(1)) if m else 2
        except OSError:
            indent = 2
        dest.write_text(nest_verbatim(json.dumps(sc, indent=indent, ensure_ascii=False) + "\n", raw_text, sc))
        print(f"SIDECAR {dest}")


if __name__ == "__main__":
    main()
