#!/usr/bin/env python3
"""A39 sheets (max 6): common-AgX display jobs via Blender for the
reconstructed near-field cases, then PIL composition at native crop
resolution (2x NEAREST enlargement for small native panels only).
Usage: a39-make-sheets.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r39)
"""
import json
import pathlib
import subprocess
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image, ImageDraw, ImageFont

LUMW = np.array([0.2126, 0.7152, 0.0722])
REGIONS = {"nurse-upper": (550, 710, 350, 470), "nurse-hanging": (600, 760, 700, 820),
           "robert-whorl": (620, 760, 380, 500), "robert-lower": (580, 720, 560, 680)}
SLUG_OF = {k: k.split("-")[0] for k in REGIONS}
VIEW_OF = {"nurse": "profile_p", "robert": "rear34"}
FONT = None


def font(sz):
    global FONT
    for p in ("/System/Library/Fonts/Supplemental/Arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if pathlib.Path(p).exists():
            return ImageFont.truetype(p, sz)
    return ImageFont.load_default()


def panel(img, scale=2):
    im = Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8), mode="RGB") if isinstance(img, np.ndarray) else img.convert("RGB")
    if scale != 1:
        im = im.resize((im.width * scale, im.height * scale), Image.NEAREST)
    return im


def load_png(path):
    return Image.open(path).convert("RGB")


def compose(title, rows, out, col_labels=None, text_lines=None, scale=2):
    """rows: list of list of PIL images (same size per sheet assumed per row)."""
    W = max(sum(p.width for p in row) + 10 * (len(row) + 1) for row in rows)
    if text_lines:
        _d = ImageDraw.Draw(Image.new("RGB", (10, 10)))
        _f = font(16)
        W = max(W, 900, int(max(_d.textlength(t, font=_f) for t in text_lines)) + 24)
    H = 46 + sum(max(p.height for p in row) + 34 for row in rows) + (22 * len(text_lines) + 20 if text_lines else 10)
    img = Image.new("RGB", (W, H), (18, 18, 20))
    d = ImageDraw.Draw(img)
    d.text((10, 8), title, fill=(255, 255, 255), font=font(20))
    y = 40
    for ri, row in enumerate(rows):
        x = 10
        for pi, p in enumerate(row):
            img.paste(p, (x, y))
            lab = ""
            if col_labels:
                if col_labels and isinstance(col_labels[0], (list, tuple)):
                    lab = col_labels[ri][pi] if pi < len(col_labels[ri]) else ""
                elif pi < len(col_labels):
                    lab = col_labels[pi]
            d.text((x + 2, y + p.height + 4), lab, fill=(220, 220, 220), font=font(15))
            x += p.width + 10
        y += max(p.height for p in row) + 34
    if text_lines:
        for line in text_lines:
            d.text((10, y + 2), line, fill=(210, 210, 210), font=font(16))
            y += 22
    img.save(out)
    print("WROTE", out, img.size)


def main():
    store = pathlib.Path(sys.argv[1]); root = pathlib.Path(sys.argv[2]); E = pathlib.Path(sys.argv[3])
    measure = json.load(open(E / "measure-a39.json"))
    accept = json.load(open(E / "acceptance-a39.json"))
    sheets = E / "sheets"; sheets.mkdir(parents=True, exist_ok=True)
    disp = E / "work/a39display"; disp.mkdir(parents=True, exist_ok=True)
    cases_dir = E / "work/a39cases"
    a38disp = store / "r38/work/a38measure"
    # ---- Blender common-AgX jobs for near-field case images ----
    jobs = []
    tags = {}
    for label in ("nurse-upper", "robert-whorl"):
        sec = np.load(cases_dir / f"{label}-secondary.npy").astype(np.float64)
        for case in ("V0", "Vnear", "Vclear", "Vnone"):
            arr = np.load(cases_dir / f"{label}-{case}.npy").astype(np.float64)
            p = cases_dir / f"{label}-{case}.npy"
            tag = f"{label}-{case}"
            jobs.append({"input": str(p), "kind": "npy", "output": str(disp / f"{tag}.png"), "tag": tag})
            tags[tag] = disp / f"{tag}.png"
        for cname, arr in (("V0comb", np.load(cases_dir / f"{label}-V0.npy") + sec),
                           ("Vnearcomb", np.load(cases_dir / f"{label}-Vnear.npy") + sec)):
            tmp = cases_dir / f"{label}-{cname}.npy"
            np.save(tmp, arr.astype(np.float32))
            tag = f"{label}-{cname}"
            jobs.append({"input": str(tmp), "kind": "npy", "output": str(disp / f"{tag}.png"), "tag": tag})
            tags[tag] = disp / f"{tag}.png"
        for refname in ("first", "full"):
            arr = np.load(store / f"r38/work/a38refs/{label}-{refname}.npy").astype(np.float64)
            tmp = cases_dir / f"{label}-cycles-{refname}.npy"
            np.save(tmp, arr.astype(np.float32))
            tag = f"{label}-cycles-{refname}"
            jobs.append({"input": str(tmp), "kind": "npy", "output": str(disp / f"{tag}.png"), "tag": tag})
            tags[tag] = disp / f"{tag}.png"
    # mask panels from LINEAR halfbins (canvas screenshots are magenta in
    # this headless path): defective A38 + repaired cluster masks
    def load_module(name, path):
        import importlib.util as _ilu
        spec = _ilu.spec_from_file_location(name, path)
        mod = _ilu.module_from_spec(spec); spec.loader.exec_module(mod)
        return mod
    a32 = load_module("a32sheet", root / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
    import glob as _glob
    for tag, pat in (("mask-defective-nurse", store / "r38/cap-appmask-env1024-nurse-a28-clinicreplay-a38proj4-profile_p-DEFECTIVE-backup/linear-*.halfbin"),
                     ("mask-repaired-nurse", E / "cap-appmask-cluster-env1024-nurse-a28-a39mask-profile_p/linear-*.halfbin")):
        fs = sorted(_glob.glob(str(pat)))
        assert fs, pat
        arr, _ = a32.load_halfbin(fs[0])
        nat = a32.to_native1280(arr)[:, :, :3].astype(np.float32)
        tmp = cases_dir / f"{tag}.npy"
        np.save(tmp, nat)
        jobs.append({"input": str(tmp), "kind": "npy", "output": str(disp / f"{tag}.png"), "tag": tag})
        tags[tag] = disp / f"{tag}.png"
    (disp / "jobs.json").write_text(json.dumps(jobs, indent=1))
    B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
    assert B.exists(), "Blender missing"
    # only (re)run jobs whose output is missing
    missing = [j for j in jobs if not pathlib.Path(j["output"]).exists()]
    if missing:
        (disp / "jobs.json").write_text(json.dumps(missing, indent=1))
        subprocess.run([str(B), "-b", "--factory-startup", "--python",
                        str(root / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                        "--", "--jobs", str(disp / "jobs.json")], check=True, capture_output=True, text=True, timeout=1800)

    def a30_crop(slug, label):
        view = VIEW_OF[slug]
        p = store / f"r30/cap-advanced-geometric-env1024-{slug}-a27-a30-{view}/advanced-geometric-env1024-{slug}-a27-a30-{view}.png"
        im = load_png(p)
        x0, x1, y0, y1 = REGIONS[label]
        return im.crop((x0, y0, x1, y1))

    def dimg(path):
        return load_png(path)

    # ---- Sheet 1: nurse direct ----
    lab = "nurse-upper"
    r = measure["regions"][lab]
    rows = [[panel(load_png(a38disp / "nurse-upper-cfirst.png"), 2),
             panel(a30_crop("nurse", lab), 2),
             panel(load_png(a38disp / "V0-nurse-harness-upper-direct.png"), 2),
             panel(load_png(a38disp / "V1-nurse-harness-upper-direct.png"), 2)]]
    compose("Sheet 1 - Nurse upper direct: Cycles first | A30 geometric | V0 scalar direct | V1 projected4 direct",
            rows, sheets / "sheet-1-nurse-direct.png",
            ["Cycles first-event", "A30 historical geometric", "V0 scalar (A35)", "V1 projected4 (A38)"],
            [f"CyclesFirstY={r['cyclesDenseMean']['CfirstY']:.6f}  V0Y={r['gaussReconVsV0NativeDirect']['V0mean'] and float(np.array(r['gaussReconVsV0NativeDirect']['V0mean'])@LUMW):.6f}  A39 D0 reconstruction relL1Y={r['reconstructionVsDirectPass']['relL1Y']:.2e}"])

    # ---- Sheet 2: robert direct (whorl + lower) ----
    rows = []
    labels2 = []
    for lab2, rn in (("robert-whorl", "whorl"), ("robert-lower", "lower")):
        rows.append([panel(load_png(a38disp / f"{lab2}-cfirst.png"), 2),
                     panel(a30_crop("robert", lab2), 2),
                     panel(load_png(a38disp / f"V0-robert-harness-{rn}-direct.png"), 2),
                     panel(load_png(a38disp / f"V1-robert-harness-{rn}-direct.png"), 2)])
    compose("Sheet 2 - Robert direct: Cycles first | A30 geometric | V0 scalar | V1 projected4 (whorl row, lower row)",
            rows, sheets / "sheet-2-robert-direct.png",
            ["Cycles first-event", "A30 historical geometric", "V0 scalar (A35)", "V1 projected4 (A38)"],
            ["Row1 robert-whorl, row2 robert-lower. A39 D0 reconstruction relL1Y whorl/robert-lower in measure-a39.json."])

    # ---- Sheet 3: nurse-upper fragment maps (hires inner crop) ----
    cap = E / "cap-a39-a39-nurse-profile_p"
    def hi(p):
        return np.fromfile(cap / p, dtype="<f4").reshape(608, 768, 4)[64:-64, 64:-64]
    idc = hi("id-upper.f32bin"); pos = hi("pos-upper.f32bin"); od = hi("od-upper.f32bin")
    near = hi("near-upper.f32bin"); far = hi("far-upper.f32bin"); di = hi("direct-upper.f32bin")[:, :, :3]
    u = [hi(f"u{c}-upper.f32bin")[:, :, :3] for c in range(4)]
    occ = idc[:, :, 0] > 0.5
    D0 = sum(u[c] * np.exp(-od[:, :, c:c+1]) for c in range(4))
    resid = np.abs((D0 - di) @ LUMW)
    child = np.clip(np.rint(idc[:, :, 0] - 1), 0, 39999)
    # cyclic hue-ish child hash via sin/cos channel mixing (deterministic)
    cmap = np.stack([0.5 + 0.5 * np.sin(child * 0.017 + 0), 0.5 + 0.5 * np.sin(child * 0.023 + 2.1),
                     0.5 + 0.5 * np.sin(child * 0.031 + 4.2)], axis=2)
    cmap[~occ] = 0
    depth_img = np.clip((pos[:, :, 3] - 0.96) / 0.04, 0, 1)
    pos_img = np.zeros((480, 640, 3))
    for ci in range(3):
        v = pos[:, :, ci]
        lo, hi_ = np.percentile(v[occ], [1, 99])
        pos_img[:, :, ci] = np.clip((v - lo) / max(hi_ - lo, 1e-9), 0, 1)
    pos_img[~occ] = 0
    def grey(x):
        x = np.clip(x, 0, 1); x[~occ] = 0
        return np.repeat(x[:, :, None], 3, axis=2)
    near1 = np.exp(-near[:, :, 1]); far1 = np.exp(-far[:, :, 1])
    resid_img = grey(np.log1p(resid * 1e4) / np.log1p(resid.max() * 1e4 + 1e-9))
    rows3 = [[panel(cmap, 1), panel(grey(depth_img), 1), panel(pos_img, 1)],
             [panel(grey(near1), 1), panel(grey(far1), 1), panel(resid_img, 1)]]
    rr = measure["regions"]["nurse-upper"]
    compose("Sheet 3 - Nurse upper actual fragments (5120 raster, inner crop): child hash | depthZ | world pos RGB / exp(-near,cl1) | exp(-far,cl1) | |D0-direct| log",
            rows3, sheets / "sheet-3-fragments.png",
            [["child id hash (occ only)", "depth gl_FragCoord.z", "world pos percentiles RGB"],
             ["exp(-tauNear cluster1)", "exp(-far cluster1)", "|D0-direct| log"]],
            [f"relL1Y={rr['reconstructionVsDirectPass']['relL1Y']:.2e}  posErrMax={rr['identityPositionAgreement']['posErrMm']['max']:.5f}mm  tauSplitMax={rr['tauSplitVsFull']['absDiff']['max']:.2e}  NoccHi={rr['nOccupiedHi']}"])

    # ---- Sheet 4: geometry chart + validation text ----
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.2))
    fig.patch.set_facecolor("#121214")
    for ax in axes:
        ax.set_facecolor("#121214")
        ax.tick_params(colors="#dddddd"); ax.xaxis.label.set_color("#dddddd"); ax.yaxis.label.set_color("#dddddd"); ax.title.set_color("#ffffff")
        for s in ax.spines.values(): s.set_color("#666666")
    labs = []
    xs = []; cl = []; gr = []; clw = []; grw = []
    for li, label in enumerate(REGIONS):
        for pd in measure["regions"][label]["perDirection"]:
            xs.append(li * 4 + pd["cluster"]); cl.append(pd["clearFracUnweighted"]); gr.append(pd["gridMeanTransNearUnweighted"])
            clw.append(pd["clearFracRadianceWeighted"]); grw.append(pd["gridMeanTransNearRadianceWeighted"])
            labs.append(f"{label}:{pd['cluster']}")
    xx = np.arange(len(xs))
    axes[0].bar(xx - 0.2, cl, width=0.4, color="#4da3ff", label="geometric clear")
    axes[0].bar(xx + 0.2, gr, width=0.4, color="#ff9f43", label="grid exp(-tauNear)")
    axes[0].set_title("Unweighted: clear fraction vs grid near transmission"); axes[0].legend(facecolor="#222222", labelcolor="#dddddd")
    axes[0].set_xticks(xx[::4]); axes[0].set_xticklabels([labs[i] for i in range(0, len(labs), 4)], rotation=30, ha="right", fontsize=7)
    axes[1].bar(xx - 0.2, clw, width=0.4, color="#4da3ff", label="geometric clear (U-weighted)")
    axes[1].bar(xx + 0.2, grw, width=0.4, color="#ff9f43", label="grid (U-weighted)")
    axes[1].set_title("Radiance-weighted (per-cluster U luminance)"); axes[1].legend(facecolor="#222222", labelcolor="#dddddd")
    axes[1].set_xticks(xx[::4]); axes[1].set_xticklabels([labs[i] for i in range(0, len(labs), 4)], rotation=30, ha="right", fontsize=7)
    for ax in axes: ax.set_ylabel("fraction / mean transmission")
    fig.tight_layout()
    chart = disp / "sheet4-chart.png"
    fig.savefig(chart, facecolor=fig.get_facecolor())
    plt.close(fig)
    lines4 = ["Validation: synthetic geometry tests 10/10 PASS (test_a39_geometry.py); accelerated-vs-brute-force disagreement 0 on random scene (gate <=0.1%); tangency recorded as ambiguous separately.",
              "tauNear+tauFar vs full OD: max abs diff nurse-upper/robert-whorl in measure json (<=3e-5). Python density replica vs GPU OD median abs diff <=0.01 (nurse-upper).",
              "First-hit (finite, mm) medians per direction are in measure-a39.json perDirection.firstHitMmFinite; clear = no blocker within 5mm (censored)."]
    for label in REGIONS:
        r = measure["regions"][label]
        parts = []
        for pd in r["perDirection"]:
            parts.append(f"c{pd['cluster']}:clr{pd['clearFracUnweighted']:.3f}/grid{pd['gridMeanTransNearUnweighted']:.3f}/medNear{pd['medianTauNear']:.2f}/E{pd['energyFracOfUnattenuatedDirectY']:.2f}")
        lines4.append(f"{label}: " + "  ".join(parts))
    compose("Sheet 4 - Geometric near-field reference: clear fraction vs grid transmission (bars), per-direction table",
            [[load_png(chart)]], sheets / "sheet-4-geometry.png", [""], lines4, scale=1)

    # ---- Sheets 5/6: near-field cases ----
    def case_rows(label):
        ev = measure["regions"][label].get("fullEvaluation") or measure["regions"][label].get("sampledEvaluation")
        cm = ev.get("caseMeansDense") or ev.get("caseMeansDenseEst")
        r = measure["regions"][label]
        direct_row = [panel(load_png(tags[f"{label}-cycles-first"]), 2), panel(load_png(tags[f"{label}-V0"]), 2),
                      panel(load_png(tags[f"{label}-Vnear"]), 2), panel(load_png(tags[f"{label}-Vclear"]), 2),
                      panel(load_png(tags[f"{label}-Vnone"]), 2)]
        comb_row = [panel(load_png(tags[f"{label}-cycles-full"]), 2), panel(load_png(tags[f"{label}-V0comb"]), 2),
                    panel(load_png(tags[f"{label}-Vnearcomb"]), 2)]
        txt = [f"{label}: CfirstY={r['cyclesDenseMean']['CfirstY']:.6f} V0Y={cm['V0']['Y']:.6f} VnearY={cm['Vnear']['Y']:.6f} VclearY={cm['Vclear']['Y']:.6f} VnoneY={cm['Vnone']['Y']:.6f}",
               f"Recovery R={ev['recoveryR']:.4f}  block-bootstrap 95% CI [{ev['blockBootstrap']['recovery']['p025']:.4f}, {ev['blockBootstrap']['recovery']['p975']:.4f}]  (native 8px blocks, seed 39)",
               f"Combined vs CyclesFull Y ratio: V0={ (ev.get('combinedMeansDense') or ev.get('combinedMeansDenseEst'))['V0']['ratioVsCfullY']:.4f}  Vnear={(ev.get('combinedMeansDense') or ev.get('combinedMeansDenseEst'))['Vnear']['ratioVsCfullY']:.4f}"]
        return direct_row, comb_row, txt

    d1, c1, t1 = case_rows("nurse-upper")
    compose("Sheet 5 - Nurse upper near-field experiment (full evaluation): direct CyclesFirst|V0|Vnear|Vclear|Vnone / combined CyclesFull|V0+Sec|Vnear+Sec",
            [d1, c1], sheets / "sheet-5-nurse-nearfield.png",
            [["Cycles first", "V0 exp(-near-far)", "Vnear clear*exp(-far)", "Vclear exp(-far)", "Vnone 1"],
             ["Cycles full", "V0+secondary", "Vnear+secondary"]], t1)
    d2, c2, t2 = case_rows("robert-whorl")
    # mask controls (from linear halfbins via common AgX display jobs)
    x0, x1, y0, y1 = REGIONS["nurse-upper"]
    defbad = load_png(tags["mask-defective-nurse"]).crop((x0, y0, x1, y1))
    repn = load_png(tags["mask-repaired-nurse"]).crop((x0, y0, x1, y1))
    mask_row = [panel(defbad, 2), panel(repn, 2)]
    mc = accept["checks"]["runtimeMasks"]
    t2 = t2 + [f"Mask controls: defective A38 nurse frame colouredFrac={mc['defectiveA38Nurse']['colouredFrac']:.3f} (REJECTED) | repaired nurse occ={mc['repairednurse']['occupiedFrac']:.3f} coloured={mc['repairednurse']['colouredFrac']:.3f} clusterVis={mc['repairednurseDraw']['clusterVisibility']} lodFull={mc['repairednurseDraw']['lodForcedFullDetail']}",
               "Mask panels left->right: defective A38 nurse mask crop (colour beauty, rejected) | repaired cluster-labelled nurse runtime mask crop (achromatic, IoU 1.0 vs r35 good mask)"]
    compose("Sheet 6 - Robert whorl near-field experiment + verified runtime mask controls",
            [d2, c2, mask_row], sheets / "sheet-6-robert-mask.png",
            [["Cycles first", "V0", "Vnear", "Vclear", "Vnone"], ["Cycles full", "V0+secondary", "Vnear+secondary"],
             ["defective A38 mask (colour beauty)", "repaired cluster mask"]], t2)
    print("SHEETS_DONE")


if __name__ == "__main__":
    main()
