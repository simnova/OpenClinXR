#!/usr/bin/env python3
"""A27: lab-frame cameras for the matched comparison.

The parity-lab app branch renders bind-pose hair through a camera transplanted
relatively from the clinic frozen camera (boneLab * inv(boneClinic) * camClinic).
This computes the same transform in Python (boneLab = groomWorldLab *
inv(headLocalToBone)) and writes r21-format camera jsons at 5120 and 1280 for
the harness/Cycles lab-frame consumers, plus the lab-vs-clinic settled-guide
displacement statistics (the guide-freeze caveat of the lab route).

Usage: a27-prep-lab.py APP_CAP_DIR GUIDE_JSON_CANDIDATE ATTACHMENT_JSON GLB_KEY \
         RELATIVE_JSON FROZEN_CAMJSON VIEW CLINIC_GUIDES_BIN OUT_PREFIX
"""
import json, pathlib, sys
import numpy as np

cap_dir, cand_json, attach_json, glb_key, rel_json, frozen_json, view, clinic_bin, out_prefix = sys.argv[1:10]
# locate guides json/bin in cap dir (tag includes slug)
import glob
gj = sorted(glob.glob(f"{cap_dir}/guides-*.json"))[0]
gb = sorted(glob.glob(f"{cap_dir}/guides-settled-*.bin"))[0]
ginfo = json.load(open(gj))
ci = ginfo["capsulesInfo"]
groom_world = np.array(ci["groomMatrixWorld"], dtype=np.float64).reshape(4, 4, order="F")
att = json.load(open(attach_json))[glb_key]
m_g2b = np.array(att["headLocalToBone"], dtype=np.float64).reshape(4, 4)  # row-major stored = groom->bone
bone_lab = groom_world @ np.linalg.inv(m_g2b)
rel = json.load(open(rel_json))[view]
bone_clinic = np.array(rel["boneMatrix"], dtype=np.float64).reshape(4, 4, order="F")
cam_clinic = np.array(rel["camMatrix"], dtype=np.float64).reshape(4, 4, order="F")
rel_rot = (bone_lab @ np.linalg.inv(bone_clinic))
cam_lab = rel_rot @ cam_clinic
frozen = json.load(open(frozen_json))[view]
centre_clinic = np.array(frozen["centre"] + [1.0])
up_clinic = np.array(frozen["Y"], dtype=np.float64)
target_lab = (rel_rot @ centre_clinic)[:3]
up_lab = rel_rot[:3, :3] @ up_clinic
up_lab = up_lab / np.linalg.norm(up_lab)
pos_lab = cam_lab[:3, 3]

def write_cameras(path, res):
    doc = {"cameras": {view: {
        "position": pos_lab.tolist(), "target": target_lab.tolist(), "up": up_lab.tolist(),
        "vfovDeg": frozen["fov"], "resolution": res, "near": 0.02, "far": 100.0,
        "derivedFrom": "A27 lab relative transplant from clinic frozen camera",
    }}, "convention": "lab bind world, canonical lab points (settled lab guides)"}
    pathlib.Path(path).write_text(json.dumps(doc, indent=1) + "\n")

write_cameras(out_prefix + "-5120.json", [5120, 4000])
write_cameras(out_prefix + ".json", [1280, 1000])

# lab-vs-clinic settled guide displacement (groom space, xyz only)
lab_bin = np.fromfile(gb, dtype="<f4").reshape(-1, 4)[:, :3].astype(np.float64)
clinic = np.fromfile(clinic_bin, dtype="<f4").reshape(-1, 4)[:, :3].astype(np.float64)
assert lab_bin.shape == clinic.shape, (lab_bin.shape, clinic.shape)
d = np.linalg.norm(lab_bin - clinic, axis=1)
stats = {"guidePointCount": int(len(d)), "rmsM": float(np.sqrt((d ** 2).mean())),
         "meanM": float(d.mean()), "maxM": float(d.max()),
         "labGuidesBin": gb, "clinicGuidesBin": clinic_bin,
         "labGroomMatrixWorld": ci["groomMatrixWorld"], "boneLabMatrix": bone_lab.ravel(order="F").tolist()}
pathlib.Path(out_prefix + "-guidediff.json").write_text(json.dumps(stats, indent=1) + "\n")
print(json.dumps({k: stats[k] for k in ("rmsM", "meanM", "maxM")}, indent=1))
print("wrote", out_prefix + "-5120.json", "position", pos_lab.tolist())
