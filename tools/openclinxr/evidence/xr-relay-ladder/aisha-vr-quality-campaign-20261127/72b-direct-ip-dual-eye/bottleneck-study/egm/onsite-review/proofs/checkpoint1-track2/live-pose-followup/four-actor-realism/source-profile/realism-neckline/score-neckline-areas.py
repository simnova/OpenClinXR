#!/usr/bin/env python3
"""Score the fixed Ward collar ROIs using the existing lossless image reader."""
import argparse
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("run", type=Path)
args = parser.parse_args()
source = Path(__file__).resolve().parent.parent / "visual-lab/compare-shots.py"
spec = spec_from_file_location("q72_png", source)
png = module_from_spec(spec)
spec.loader.exec_module(png)

boxes = {"tight": (450, 1050, 900, 1300), "right": (900, 1050, 1300, 1350),
         "clone": (1000, 650, 1500, 950)}
phases = ["a", "b"]
if (args.run / "shots/base.c.png").is_file():
    phases.append("c")

def areas(tag, pose):
    w,h,channels,pixels=png.decode_png(args.run / "shots" / f"{tag}.{pose}.png")
    assert (w,h)==(3584,1792) and channels in (3,4)
    def measure(box):
        x0,y0,x1,y1=box
        count=0
        for y in range(y0,y1):
            for offset in range((y*w+x0)*channels,(y*w+x1)*channels,channels):
                r,g,b=pixels[offset:offset+3]
                if 95<r<185 and 55<g<130 and 85<b<165 and r-g>15 and r-b<55:
                    count+=1
        return count
    return {key:measure(box) for key,box in boxes.items()}

reports={f"{tag}.{pose}":areas(tag,pose) for tag in ("base","candidate") for pose in phases}
gate={
    "tight_a_down":reports["candidate.a"]["tight"]<reports["base.a"]["tight"],
    "right_a_down":reports["candidate.a"]["right"]<reports["base.a"]["right"],
    "clone_a_not_up":reports["candidate.a"]["clone"]<=reports["base.a"]["clone"],
}
for pose in phases[1:]:
    gate[f"heldout_{pose}_not_up"]=all(reports[f"candidate.{pose}"][key]<=reports[f"base.{pose}"][key] for key in boxes)
doc={"scope":"neckline fixed ROI gate, left eye", "areas":reports, "gates":gate, "pass":all(gate.values())}
(args.run/"neckline-gates.json").write_text(json.dumps(doc,indent=2)+"\n")
print(json.dumps(doc))
raise SystemExit(0 if doc["pass"] else 1)
