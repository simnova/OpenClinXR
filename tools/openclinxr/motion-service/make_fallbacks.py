#!/usr/bin/env python3
"""Write the saved fallback clip set for the people of one built bundle.

Usage:
    python make_fallbacks.py <bundle-v1.json> <output-dir> [--stub]
        [--movements raise-right-arm,wave] [--seed 42] [--steps 8]

For every actor in the bundle who carries a saved resting pose, every
movement the service offers for that posture (movements.json, honouring
omit_postures) is generated through the current engine with that pose, and
the result is written to `<output-dir>/<actorId>__<posture>__<movement>.json`
ONLY when it passes its checks (`ok` and `checks.passed`). A clip whose
checks fail is refused: nothing is written for it and the reason is printed.
point-at-monitor needs the bundle's room layout plan: when the bundle
declares one with a bedside-monitor item, a target_direction in the person's
GLB frame is computed from the plan geometry (the same anatomical
decomposition the API uses); without a layout or monitor that movement is
skipped with a recorded reason. Actors without a saved resting pose (e.g.
standing people) are skipped with a recorded reason.

Exit status is 1 only when a generated clip was refused; skipped clips
(no resting pose, a posture that does not offer the movement, no monitor
in the plan) are recorded and do not fail the run (PHY11b review fix: a
standing actor or a lying lean-forward skip used to exit 1 despite every
writable clip being written).

--stub runs the deterministic pattern generator without loading the models
(used by tests). Real runs load Kimodo exactly like server.py.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import movements as movements_mod  # noqa: E402
from engine import MotionEngine  # noqa: E402

POSTURE_ALIASES = {"supine": "lying", "lying": "lying", "seated": "seated", "standing": "standing"}
# Deck tops (m) by support kind, mirroring factory-stations SUPPORT_DECK_TOP_M.
DECK_TOP_M = {"bed": 0.59, "stretcher": 0.725, "exam_table": 0.83}
MONITOR_SCREEN_Y_M = 1.10
SHOULDER_Y_M = {"seated": 1.15, "standing": 1.45}


def _rotate_plan(u: float, v: float, deg: float) -> tuple[float, float]:
    """Rotate a plan vector (x east, z south) by deg in the planner's convention."""
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    return (u * c - v * s, u * s + v * c)


def _plan_item(plan: dict, actor_id: str) -> dict | None:
    for item in plan.get("items", []):
        if item.get("actorId") == actor_id:
            return item
    return None


# Support GLB head-end local axis by kind (room_layout/coordinates.ts
# SUPPORT_HEAD_LOCAL_AXIS; the chair's front axis is +z there too).
HEAD_AXIS = {"bed": "+x", "stretcher": "-z", "exam_table": "-x", "chair": "+z"}


def _yaw_for_local_axis(axis: str, target_r: tuple[float, float]) -> float:
    """three.js yaw whose local axis lands on a runtime XZ direction
    (room_layout/coordinates.ts yawForLocalAxis)."""
    tx, tz = target_r
    return {
        "+x": math.atan2(-tz, tx),
        "-x": math.atan2(tz, -tx),
        "+z": math.atan2(tx, tz),
        "-z": math.atan2(-tx, -tz),
    }[axis]


def monitor_direction_for_actor(
    plan: dict | None, actor_id: str, posture: str, support_kind: str = ""
) -> list[float] | None:
    """Direction to the plan's bedside monitor in the service FK frame.

    The service FK world is the SUPPORT GLB frame (the resting pose's root
    sits in support coordinates), and runtime places that frame by the
    support's yaw, so: plan delta -> runtime delta (planDirectionToRuntime:
    x stays, z flips) -> inverse support yaw. This is the same chain the
    API sender uses (motion-service-port.ts monitorDirectionInPersonFrame
    with the support's headingRadians); the two must agree or a saved
    point clip aims opposite the live one (PHY11b: the old anatomical
    side/torso decomposition assumed every lying support frame had the
    head toward -X, which flipped bed/stretcher aims by 180 deg)."""
    if plan is None:
        return None
    actor_item = _plan_item(plan, actor_id)
    monitor = next((i for i in plan.get("items", []) if i.get("equipmentId") == "bedside-monitor"), None)
    if actor_item is None or monitor is None or "centre" not in actor_item or "centre" not in monitor:
        return None
    dx_plan = float(monitor["centre"]["x"]) - float(actor_item["centre"]["x"])
    dz_plan = float(monitor["centre"]["z"]) - float(actor_item["centre"]["z"])
    vr_x, vr_z = dx_plan, -dz_plan  # plan -> runtime direction
    rot = float(actor_item.get("rotationDeg", 0) or 0)
    if posture == "lying":
        kind = str(actor_item.get("supportKind") or support_kind or "")
        axis = HEAD_AXIS.get(kind)
        if axis is None:
            return None
        local_w = float(actor_item.get("localW", 0) or 0)
        local_d = float(actor_item.get("localD", 0) or 0)
        default_rot = 90.0 if local_d > local_w else 0.0
        head_plan = _rotate_plan(-1.0, 0.0, rot - default_rot)
        theta = _yaw_for_local_axis(axis, (head_plan[0], -head_plan[1]))
        deck = DECK_TOP_M.get(kind, 0.78)
        dy = MONITOR_SCREEN_Y_M - (deck + 0.12)
    elif posture == "standing":
        front_plan = _rotate_plan(0.0, 1.0, rot)
        theta = _yaw_for_local_axis("+z", (front_plan[0], -front_plan[1]))
        dy = MONITOR_SCREEN_Y_M - SHOULDER_Y_M[posture]
    else:  # seated on a chair: support yaw is the chair front yaw (+z axis)
        front_plan = _rotate_plan(0.0, 1.0, rot)
        theta = _yaw_for_local_axis("+z", (front_plan[0], -front_plan[1]))
        dy = MONITOR_SCREEN_Y_M - SHOULDER_Y_M[posture]
    c, s = math.cos(theta), math.sin(theta)
    return [c * vr_x - s * vr_z, dy, s * vr_x + c * vr_z]


def _refusal_reason(result: dict) -> str:
    if isinstance(result.get("checks"), dict) and result["checks"].get("failed"):
        return "checks_failed:" + ",".join(str(f) for f in result["checks"]["failed"])
    return str(result.get("reason") or result.get("status") or "not_ok")


def run_fallbacks(
    engine,
    bundle: dict,
    out_dir: Path,
    movement_ids: list[str] | None = None,
    seed: int = 42,
    steps: int = 8,
) -> dict:
    """Generate + write the fallback set; returns {written, refused, skipped} records."""
    out_dir.mkdir(parents=True, exist_ok=True)
    movements = movements_mod.load_movements()
    plan = None
    layout_path = (bundle.get("room") or {}).get("layoutPlan")
    if layout_path and Path(str(layout_path)).is_file():
        try:
            plan = json.loads(Path(str(layout_path)).read_text())
        except Exception:
            plan = None
    written: list[dict] = []
    refused: list[dict] = []
    skipped: list[dict] = []
    for actor in bundle.get("actors", []):
        actor_id = str(actor.get("actorId") or "")
        pose_path = actor.get("restingPose")
        if not actor_id or not pose_path or not Path(str(pose_path)).is_file():
            skipped.append({"person": actor_id, "reason": "resting_pose_unavailable"})
            continue
        pose = json.loads(Path(str(pose_path)).read_text())
        posture = POSTURE_ALIASES.get(str(pose.get("posture") or "").lower())
        if posture is None:
            skipped.append({"person": actor_id, "reason": f"unknown_posture:{pose.get('posture')!r}"})
            continue
        rig = {"glb": str(actor["glb"])} if actor.get("glb") else {"skeleton": actor.get("skeleton")}
        for mov in movements:
            movement_id = mov["id"]
            if movement_ids is not None and movement_id not in movement_ids:
                continue
            if posture in set(mov.get("omit_postures", [])):
                skipped.append({"person": actor_id, "movement": movement_id, "reason": "posture_not_offered"})
                continue
            request = {
                "movement": movement_id,
                "person": actor_id,
                "posture": posture,
                "rig": rig,
                "resting_pose": pose,
                "duration": 3.0,
                "seed": seed,
                "steps": steps,
                "correct": True,
            }
            if mov.get("needs_target"):
                direction = monitor_direction_for_actor(
                    plan, actor_id, posture, str(pose.get("support_kind") or actor.get("supportKind") or "")
                )
                if direction is None:
                    skipped.append({"person": actor_id, "movement": movement_id, "reason": "monitor_unavailable"})
                    continue
                request["target_direction"] = direction
            try:
                result = engine.generate(request)
            except Exception as exc:  # one bad clip must not lose the rest of the set
                refused.append({"person": actor_id, "movement": movement_id, "reason": f"generation_error:{exc}"})
                continue
            checks = result.get("checks") if isinstance(result, dict) else None
            if (
                isinstance(result, dict)
                and result.get("ok") is True
                and isinstance(checks, dict)
                and checks.get("passed") is True
            ):
                if "target_direction" in request:
                    # The app serves this clip only where the monitor is still in this direction.
                    result = {**result, "target_direction": [float(v) for v in request["target_direction"]]}
                path = out_dir / f"{actor_id}__{posture}__{movement_id}.json"
                path.write_text(json.dumps(result))
                written.append({"person": actor_id, "movement": movement_id, "posture": posture, "path": str(path)})
            else:
                refused.append(
                    {
                        "person": actor_id,
                        "movement": movement_id,
                        "reason": _refusal_reason(result if isinstance(result, dict) else {}),
                    }
                )
    return {"written": written, "refused": refused, "skipped": skipped}


def main() -> None:
    parser = argparse.ArgumentParser(description="Write saved fallback clips for one built bundle")
    parser.add_argument("bundle", help="path to bundle-v1.json")
    parser.add_argument("out_dir", help="folder to write fallback clips into")
    parser.add_argument("--stub", action="store_true", help="pattern generator, no models (tests)")
    parser.add_argument("--movements", default="", help="comma-separated movement ids (default: all offered)")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--steps", type=int, default=8)
    parser.add_argument(
        "--models-dir",
        default=os.environ.get("KIMODO_MODELS_DIR", str(Path.home() / ".openclinxr-tools/motion-service/models")),
    )
    parser.add_argument("--precision", default="bf16", choices=["bf16", "fp16", "fp32"])
    args = parser.parse_args()
    bundle = json.loads(Path(args.bundle).read_text())
    if args.stub:
        from engine import StubGenerator

        generator = StubGenerator()
        generator.ready = True  # type: ignore[attr-defined]
    else:
        from generators import KimodoGenerator, clamp_steps

        generator = KimodoGenerator(args.models_dir, precision=args.precision, steps=clamp_steps(args.steps))
        print(f"[make_fallbacks] loading Kimodo-SOMA-RP-v1.2 + Qwen3 adapter ({args.precision})...", flush=True)
        generator.load(warmup=False)
        print("[make_fallbacks] models ready", flush=True)
    # Offline generation has no caller deadline: give the collision
    # correction the same generous budget the service tests use, instead of
    # the live path's 1.5 s (which deep-breath/lying legitimately exceeds).
    import collision

    collision.CORRECTION_BUDGET_S = 60.0
    engine = MotionEngine(generator)
    movement_ids = [m.strip() for m in args.movements.split(",") if m.strip()] or None
    summary = run_fallbacks(engine, bundle, Path(args.out_dir), movement_ids, seed=args.seed, steps=args.steps)
    for record in summary["written"]:
        print(f"WROTE {record['person']} {record['movement']} -> {record['path']}")
    for record in summary["refused"]:
        print(f"REFUSED {record['person']} {record['movement']}: {record['reason']}")
    for record in summary["skipped"]:
        print(f"SKIPPED {record['person']} {record.get('movement', '')}: {record['reason']}".rstrip())
    print(
        f"SUMMARY written={len(summary['written'])} refused={len(summary['refused'])} skipped={len(summary['skipped'])}"
    )
    sys.exit(1 if summary["refused"] else 0)


if __name__ == "__main__":
    main()
