#!/usr/bin/env python3
"""Parse once-per-role q72-sched stderr markers.

Default marker contract (transport + pinned quic-go, Q72_SCHED_BUNDLE=1):
  q72-sched role=<pacer|send-queue> tid=<mach-tid> requested=<QoS> effective=<QoS>

Coordination: explicit role regex arguments OR generic JSON marker mode.
  --pacer-regex REGEX --send-queue-regex REGEX
each must contain named groups (?P<tid>\\d+) (?P<requested>\\S+) (?P<effective>\\S+).
Defaults match the contract above. --generic-json also writes the markers
array verbatim for coordinator-side parsing.

Enforces: exactly one match per role (once-per-role), requested ==
effective == USER_INTERACTIVE, distinct TIDs across roles. Anything else
fails closed (exit 2) with an explicit reason; no priority/core-index
assumptions are made here.
"""
import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT_PACER = r"q72-sched\s+role=pacer\s+tid=(?P<tid>\d+)\s+requested=(?P<requested>\S+)\s+effective=(?P<effective>\S+)"
DEFAULT_SENDQ = r"q72-sched\s+role=send-queue\s+tid=(?P<tid>\d+)\s+requested=(?P<requested>\S+)\s+effective=(?P<effective>\S+)"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--spool", type=Path, required=True, help="driver spool log containing stderr markers")
    ap.add_argument("--pacer-regex", default=DEFAULT_PACER)
    ap.add_argument("--send-queue-regex", default=DEFAULT_SENDQ)
    ap.add_argument("--out", type=Path, required=True, help="markers.json output (new file)")
    ap.add_argument("--generic-json", action="store_true", help="also print markers array as generic JSON to stdout")
    args = ap.parse_args()
    text = args.spool.read_text(errors="replace")
    roles = {"pacer": args.pacer_regex, "send-queue": args.send_queue_regex}
    compiled = {}
    for role, pat in roles.items():
        try:
            compiled[role] = re.compile(pat)
        except re.error as e:
            print(f"parse-markers: invalid regex for role={role}: {e}", file=sys.stderr)
            raise SystemExit(2)
        for g in ("tid", "requested", "effective"):
            if g not in compiled[role].groupindex:
                print(f"parse-markers: role={role} regex missing named group (?P<{g}>...)", file=sys.stderr)
                raise SystemExit(2)
    markers = {}
    for role, rx in compiled.items():
        hits = list(rx.finditer(text))
        if len(hits) == 0:
            print(f"parse-markers: UNVERIFIED role={role} missing (0 matches)", file=sys.stderr)
            raise SystemExit(2)
        if len(hits) != 1:
            print(f"parse-markers: UNVERIFIED role={role} not once-per-role ({len(hits)} matches)", file=sys.stderr)
            raise SystemExit(2)
        m = hits[0]
        tid = int(m.group("tid"))
        req, eff = m.group("requested"), m.group("effective")
        if tid <= 0:
            print(f"parse-markers: UNVERIFIED role={role} non-positive tid={tid}", file=sys.stderr)
            raise SystemExit(2)
        markers[role] = {"role": role, "tid": tid, "requested": req, "effective": eff}
    tids = [v["tid"] for v in markers.values()]
    if len(set(tids)) != len(tids):
        print(f"parse-markers: UNVERIFIED duplicate TIDs across roles: {markers}", file=sys.stderr)
        raise SystemExit(2)
    for role, m in markers.items():
        if m["requested"] != "USER_INTERACTIVE" or m["effective"] != "USER_INTERACTIVE":
            print(f"parse-markers: UNVERIFIED role={role} QoS not USER_INTERACTIVE: {m}", file=sys.stderr)
            raise SystemExit(2)
    if args.out.exists():
        print(f"parse-markers: refusing to overwrite {args.out}", file=sys.stderr)
        raise SystemExit(2)
    doc = {"schema": "q72.placement-markers.v1",
           "roles": markers,
           "role_specificity": "tid per role from explicit role regex; no cross-role inference"}
    args.out.write_text(json.dumps(doc, indent=2) + "\n")
    slim = {"roles": {k: {"tid": v["tid"], "effective": v["effective"]} for k, v in markers.items()},
            "out": str(args.out)}
    print(json.dumps(slim))
    if args.generic_json:
        print(json.dumps(list(markers.values())))


if __name__ == "__main__":
    main()
