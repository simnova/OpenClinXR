import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runMotionRetarget } from "@openclinxr/factory-stations";

// The Blender step is replaced by a command that only succeeds; the check itself reads shipped figures.
const HUMANOIDS = join(import.meta.dirname, "../../../../../apps/ui-xr/public/generated-humanoids");
const CLIP = "openclinxr_retarget_walk_source";
const run = (movementGate: { sourceGlb: string; sourceClip: string; boundGlb: string; clipName?: string }) =>
  runMotionRetarget({ actorId: "actor_a", clipId: "walk" }, { blender: "/usr/bin/true", extraArgs: [], movementGate });

describe("a bound clip is compared with its source", () => {
  it("reports a pass for the same walk on two shipped figures", async () => {
    const result = await run({
      sourceGlb: join(HUMANOIDS, "mpfb-clinical-nurse-adult.glb"),
      sourceClip: CLIP,
      boundGlb: join(HUMANOIDS, "mpfb-clinical-physician-adult.glb"),
    });
    expect(result["movementGateError"]).toBeUndefined();
    const report = result["movementGate"] as { pass: boolean; romRatios: unknown[] };
    expect(report.pass).toBe(true);
    expect(report.romRatios).toHaveLength(10);
  });

  it("records a missing clip as an error and still returns the bind result", async () => {
    const figure = join(HUMANOIDS, "mpfb-clinical-nurse-adult.glb");
    const result = await run({ sourceGlb: figure, sourceClip: "no_such_clip", boundGlb: figure });
    expect(result["blenderExit"]).toBe(0);
    expect(result["movementGate"]).toBeUndefined();
    expect(String(result["movementGateError"])).toContain("no_such_clip");
  });
});
