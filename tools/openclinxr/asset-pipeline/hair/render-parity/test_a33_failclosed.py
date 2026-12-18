#!/usr/bin/env python3
"""A33 S0 negative tests: measurement and capture drivers fail closed.

- a33-measure.py on an empty evidence dir must exit nonzero (missing
  artifacts assert before any photometry is recorded).
- run-captures-a33.sh with no variant argument must exit nonzero, and its
  run_step must propagate subprocess failures (FAIL_CLOSED + exit rc).
- live-clinic depth-mask swap must be per-slot faithful: hidden slots
  preserved, transparent non-depth-writing slots hidden, depth-writing
  slots blackened per slot (source-level contract; the rendered synthetic
  demonstration is measured in a33-measure depthDemo).
"""
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).parent
ROOT = HERE.parents[4]


def test_measure_missing_artifacts_fail_closed():
    with tempfile.TemporaryDirectory() as td:
        out = subprocess.run(
            [sys.executable, str(HERE / "a33-measure.py"), td, td, str(ROOT), td, td],
            capture_output=True, text=True, timeout=120)
        assert out.returncode != 0
        assert "no linear halfbin" in (out.stdout + out.stderr) or "MISSING" in (out.stdout + out.stderr)


def test_capture_driver_requires_variant():
    out = subprocess.run(["zsh", str(HERE / "run-captures-a33.sh")], capture_output=True, text=True, timeout=60)
    assert out.returncode != 0


def test_capture_driver_propagates_failures():
    src = (HERE / "run-captures-a33.sh").read_text()
    assert "FAIL_CLOSED step exit=$rc" in src
    assert "exit $rc" in src


def test_depth_mask_swap_is_per_slot_faithful():
    src = (HERE / "live-clinic-a28.mts").read_text()
    # hidden slots preserved (never rendered as blockers)
    assert 'if(m.visible===false){ hiddenSlotsPreserved++; return m; }' in src
    # transparent non-depth-writing slots hidden, not blackened
    assert 'if(m.transparent===true && m.depthWrite===false){ nonDepthSlotsHidden++;' in src
    # depth-writing slots blackened per-slot preserving side/alphaTest/map
    assert 'side:(m.side??THREE.FrontSide),alphaTest:(m.alphaTest??0),map:(m.map??null)' in src
    # scalp proxy hidden explicitly, never swapped to a blocker
    assert 'if(isScalp){ if(o.visible){o.visible=false; scalpHidden++;} return; }' in src
    # array length preserved (per-slot assignment, not whole-array replace)
    assert 'o.material=Array.isArray(o.material)?mats:mats[0];' in src


if __name__ == "__main__":
    import inspect, sys, tempfile
    failed = 0
    for name, fn in sorted((n, f) for n, f in globals().items() if n.startswith("test_") and callable(f)):
        try:
            if "tmp_path" in inspect.signature(fn).parameters:
                with tempfile.TemporaryDirectory() as d:
                    fn(pathlib.Path(d))
            else:
                fn()
            print(f"PASS {name}")
        except Exception as e:
            failed += 1
            print(f"FAIL {name}: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)
