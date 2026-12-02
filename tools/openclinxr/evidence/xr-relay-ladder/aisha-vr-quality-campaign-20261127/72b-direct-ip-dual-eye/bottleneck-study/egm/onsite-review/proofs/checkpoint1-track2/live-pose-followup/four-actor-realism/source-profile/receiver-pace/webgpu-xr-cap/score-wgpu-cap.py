#!/usr/bin/env python3
"""score-wgpu-cap.py — CPU-only scorer for the plain XRGPUBinding cap proof.

Reads a CDP result.json (as written by wgpu-cap-60612-cdp.mjs) or a bare
__wcapDiag JSON, and gates actual off-head physical capability. No ADB,
no browser, no GPU use here: pure JSON logic.

  python3 score-wgpu-cap.py <result.json|diag.json>

PASS (capable) requires ALL:
  - diag.ready true (adapter/device prepared before gesture)
  - request.status == resolved (nested recorder, real gesture request)
  - diag.supported == true (page gate: eyes L+R, viewports>0, >=1 submit)
  - hasXR/hasGPU/hasBinding true, sessionSupported true
  - adapterNull false, deviceNull false
  - extTexType == 'function' (availability only; NOT a decode claim)
  - colorFormat in allow-list
  - eyeOrder contains left+right, viewportL/R w/h>0 finite
  - descL/descR present and distinct JSON
  - xrCallbacks >= 90 (real session RAFs counted on device)
  - trackedTwoView >= 90 for FULL-90, >=1 for CAPABILITY (reported separately)
  - submitted >= 1 and syncErrors from draw == 0 on the submit path is
    implied by supported; asyncErrors are RECORDED (not auto-fail) but shown
  - synthetic sample, if present, must carry synthetic:true and must never
    be confused with hardware decoded import (scorer enforces the label)

Exit 0 on PASS-capable (prints tier), 2 on FAIL, 3 on usage/bad json.
"""
import json
import math
import sys

ALLOW = {"rgba8unorm", "rgba8unorm-srgb", "bgra8unorm", "bgra8unorm-srgb"}


def load(p):
    with open(p) as f:
        return json.load(f)


def diag_of(doc):
    if isinstance(doc, dict) and "diag" in doc and isinstance(doc["diag"], dict):
        return doc["diag"]
    if isinstance(doc, dict) and "finalDiag" in doc and isinstance(doc["finalDiag"], dict):
        return doc["finalDiag"]
    return doc if isinstance(doc, dict) else {}


def finite_pos(x):
    return isinstance(x, (int, float)) and math.isfinite(x) and x > 0


def main():
    if len(sys.argv) != 2:
        print("usage: score-wgpu-cap.py <result.json|diag.json>", file=sys.stderr)
        return 3
    doc = load(sys.argv[1])
    d = diag_of(doc)
    req = d.get("request") or doc.get("requestStatus") or doc.get("request")
    req_status = req.get("status") if isinstance(req, dict) else req
    fails = []

    def need(cond, msg):
        if not cond:
            fails.append(msg)

    need(d.get("ready") is True, "ready(prepared adapter/device) != true")
    need(req_status == "resolved", f"nested request.status != resolved (got {req_status!r})")
    need(d.get("supported") is True, f"page supported != true (reason={d.get('reason')!r})")
    need(d.get("hasXR") is True, "hasXR != true")
    need(d.get("hasGPU") is True, "hasGPU != true")
    need(d.get("hasBinding") is True, "hasBinding(XRGPUBinding) != true")
    need(d.get("sessionSupported") is True, "isSessionSupported(immersive-vr) != true")
    need(d.get("adapterNull") is False, "adapter null (xrCompatible request failed)")
    need(d.get("deviceNull") is False, "device null")
    need(d.get("extTexType") == "function", f"importExternalTexture not function (got {d.get('extTexType')!r})")
    need(d.get("colorFormat") in ALLOW, f"colorFormat not allow-listed (got {d.get('colorFormat')!r})")
    need(d.get("layerCreated") is True, "projection layer not created")
    eyes = d.get("eyeOrder") or []
    need("left" in eyes and "right" in eyes, f"eyeOrder missing L+R (got {eyes!r})")
    vl, vr = d.get("viewportL") or {}, d.get("viewportR") or {}
    need(finite_pos(vl.get("width")) and finite_pos(vl.get("height")), f"viewportL invalid ({vl!r})")
    need(finite_pos(vr.get("width")) and finite_pos(vr.get("height")), f"viewportR invalid ({vr!r})")
    dl, dr = json.dumps(d.get("descL"), sort_keys=True), json.dumps(d.get("descR"), sort_keys=True)
    need(d.get("descL") is not None and d.get("descR") is not None, "view descriptors missing")
    need(dl != dr, "view descriptors not distinct per eye")
    cb, tr, sub = int(d.get("xrCallbacks") or 0), int(d.get("trackedTwoView") or 0), int(d.get("submitted") or 0)
    need(cb >= 90, f"real XR callbacks <90 (got {cb})")
    need(sub >= 1, f"submitted <1 (got {sub})")
    # synthetic isolation label enforcement
    se = d.get("synthExt")
    if se is not None:
        need(se.get("synthetic") is True, "synthetic sample missing synthetic:true label")
    tier = "FULL-90" if tr >= 90 else ("CAPABILITY" if tr >= 1 else "NO-TRACK")
    need(tr >= 1, f"no tracked two-view frame (got {tr})")

    out = {
        "tier": tier if not fails else "FAIL",
        "requestStatus": req_status,
        "callbacks": cb,
        "trackedTwoView": tr,
        "submitted": sub,
        "colorFormat": d.get("colorFormat"),
        "eyeOrder": eyes,
        "viewportL": vl,
        "viewportR": vr,
        "asyncErrors": d.get("asyncErrors"),
        "asyncErrorFirst": d.get("asyncErrorFirst"),
        "syncErrors": d.get("syncErrors"),
        "synthExt": se,
        "fails": fails,
    }
    print(json.dumps(out, indent=2))
    return 0 if not fails else 2


if __name__ == "__main__":
    sys.exit(main())
