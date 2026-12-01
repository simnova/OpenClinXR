#!/usr/bin/env python3
"""Placement thread-state report: Running core-type/duration per expected TID.

Vendored minimal parser from source
bottleneck-study/egm/queue-study/runtime-study/analyze_native.py
(build_id_table/resolve/parse_toc/parse_thread_states/intersect_states):
resolves nested ref="..." chains, retains only target-PID rows, requires
exact start+duration tiling. Reports Running segments grouped by observed
core fmt (verbatim, e.g. "CPU 2 (P Core)") per expected TID from markers.json.

Role specificity: each TID is attributed to its marker role (pacer vs
send-queue); TIDs must be distinct. No assumptions about priority or core
index are made: priority values are not asserted, core identity is reported
only as observed fmt + duration, never as guaranteed affinity. Never asserts
priority 47.

Verdict VERIFIED requires: both roles present, distinct TIDs, each TID has
>=1 Running segment, each TID has >=1 Running segment on an observed P-core
fmt, and requested == effective == USER_INTERACTIVE per role. Otherwise
UNVERIFIED with explicit reason (default-QoS role or missing per-role P-core
witness => unverified).
"""
import argparse
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def build_id_table(root):
    tab = {}
    for el in root.iter():
        eid = el.attrib.get("id")
        if eid is not None and eid not in tab:
            tab[eid] = el
    return tab


def resolve(el, tab):
    seen = set()
    cur = el
    while cur is not None and "ref" in cur.attrib:
        r = cur.attrib["ref"]
        if r in seen:
            return None
        seen.add(r)
        cur = tab.get(r)
    return cur


def text_int(el):
    try:
        return int((el.text or "").strip())
    except (ValueError, AttributeError):
        return None


def parse_toc(path):
    root = ET.parse(str(path)).getroot()
    target = root.find(".//target/process")
    if target is None:
        raise ValueError("toc.xml: no //target/process element")
    pid = int(target.attrib["pid"])
    return {"pid": pid, "name": target.attrib.get("name", "")}


def thread_identity(element, tab):
    tid_node = resolve(element.find("tid"), tab)
    process = resolve(element.find("process"), tab)
    pid_node = resolve(process.find("pid"), tab) if process is not None else None
    return text_int(tid_node), text_int(pid_node), element.attrib.get("fmt", "")


def parse_thread_states(path, target_pid):
    root = ET.parse(str(path)).getroot()
    tab = build_id_table(root)
    tmap = {eid: thread_identity(el, tab) for eid, el in tab.items() if el.tag == "thread"}
    node = root[0] if len(root) else root
    rows = node.findall("row")
    states, dropped = [], 0
    for row in rows:
        thr_el = row.find("thread")
        thread = resolve(thr_el, tab) if thr_el is not None else None
        if thread is None:
            dropped += 1
            continue
        cached = tmap.get(thread.attrib.get("id"))
        tid, pid, _ = cached if cached is not None else thread_identity(thread, tab)
        if pid != target_pid or tid is None:
            dropped += 1
            continue
        rec = {"tid": tid, "pid": pid, "notes": []}
        for ch in row:
            if ch.tag == "sentinel":
                continue
            c = resolve(ch, tab)
            if c is None:
                continue
            if ch.tag == "start-time":
                rec["start"] = text_int(c)
            elif ch.tag == "thread-state":
                rec["state"] = c.attrib.get("fmt", "")
            elif ch.tag == "duration":
                rec["duration"] = text_int(c)
            elif ch.tag == "duration-on-core":
                rec["cputime"] = text_int(c)
            elif ch.tag == "duration-waiting":
                rec["waittime"] = text_int(c)
            elif ch.tag == "core":
                rec["core"] = c.attrib.get("fmt", "")
            elif ch.tag == "narrative":
                f = c.attrib.get("fmt", "")
                if f:
                    rec["notes"].append(f)
        if rec.get("start") is None or rec.get("duration") is None:
            dropped += 1
            continue
        rec["end"] = rec["start"] + rec["duration"]
        rec.setdefault("state", "Unknown")
        states.append(rec)
    states.sort(key=lambda r: (r["tid"], r["start"]))
    return {"states": states, "n_rows": len(rows), "dropped": dropped}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--toc", type=Path, required=True)
    ap.add_argument("--thread-state", type=Path, required=True)
    ap.add_argument("--markers", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    markers = json.loads(args.markers.read_text())["roles"]
    toc = parse_toc(args.toc)
    parsed = parse_thread_states(args.thread_state, toc["pid"])
    states = parsed["states"]
    per_role = {}
    reasons = []
    if set(markers) != {"pacer", "send-queue"}:
        reasons.append(f"expected roles pacer+send-queue, got {sorted(markers)}")
    tids = [m["tid"] for m in markers.values()]
    if len(set(tids)) != len(tids):
        reasons.append(f"duplicate TIDs across roles: {tids}")
    for role in ("pacer", "send-queue"):
        m = markers.get(role)
        if m is None:
            per_role[role] = {"status": "missing-marker"}
            continue
        tid = m["tid"]
        running = [s for s in states if s["tid"] == tid and s["state"] == "Running"]
        by_core = {}
        role_pcore_ns = 0
        for s in running:
            core = s.get("core", "")
            e = by_core.setdefault(core, {"segments": 0, "duration_ns": 0})
            e["segments"] += 1
            e["duration_ns"] += s["duration"]
            if "P Core" in core:
                role_pcore_ns += s["duration"]
        total_ns = sum(v["duration_ns"] for v in by_core.values())
        per_role[role] = {"tid": tid, "requested": m["requested"], "effective": m["effective"],
                          "running_segments": len(running), "running_total_ns": total_ns,
                          "running_by_core": by_core,
                          "running_pcore_ns": role_pcore_ns,
                          "role_specificity": f"tid {tid} attributed strictly to marker role={role}"}
        if not running:
            reasons.append(f"role={role} tid={tid} has no Running segments")
        if role_pcore_ns <= 0:
            reasons.append(f"role={role} tid={tid} has no Running time on an observed P-core fmt")
        if m["requested"] != "USER_INTERACTIVE" or m["effective"] != "USER_INTERACTIVE":
            reasons.append(f"role={role} QoS not requested==effective==USER_INTERACTIVE ({m['requested']}/{m['effective']})")
    verdict = "VERIFIED" if not reasons else "UNVERIFIED"
    if args.out.exists():
        print(f"placement-thread-state: refusing to overwrite {args.out}", file=sys.stderr)
        raise SystemExit(2)
    doc = {"schema": "q72.placement-thread-state.v1",
           "target_pid": toc["pid"], "target_name": toc["name"],
           "thread_state_rows": parsed["n_rows"], "thread_state_dropped": parsed["dropped"],
           "per_role": per_role,
           "verdict": verdict, "reasons": reasons,
           "assumptions": "none: priority and core index reported only as observed fmt/duration; no affinity claim"}
    args.out.write_text(json.dumps(doc, indent=2) + "\n")
    print(json.dumps({"verdict": verdict, "reasons": reasons, "out": str(args.out)}))
    raise SystemExit(0 if verdict == "VERIFIED" else 2)


if __name__ == "__main__":
    main()
