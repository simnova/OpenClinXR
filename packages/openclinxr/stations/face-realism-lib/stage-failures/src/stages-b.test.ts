import { describe, expect, it } from "vitest";
import { blenderExceptionLine, buildStage4BlenderArgv } from "@station-face-realism-lib/stage-failures";

describe("stage-4 Blender invocation", () => {
  it("passes --python-exit-code 1 fail-closed", () => {
    const argv = buildStage4BlenderArgv("/repo/mat.py", ["--output", "out.glb"]);
    expect(argv).toContain("--python-exit-code");
    const flagAt = argv.indexOf("--python-exit-code");
    expect(argv[flagAt + 1]).toBe("1");
    // flag sits between --background and --python (established fail-closed order)
    expect(argv.indexOf("--background")).toBeLessThan(flagAt);
    expect(flagAt).toBeLessThan(argv.indexOf("--python"));
  });

  it("puts the last traceback line into the exception message", () => {
    const failure = Object.assign(new Error("Command failed"), {
      stdout: Buffer.from(
        "Blender 5.1\nTraceback (most recent call last):\n  File \"mat.py\", line 1\nRuntimeError: boom reason\n\nInfo: buffered output\nBlender quit\n",
        "utf8",
      ),
      stderr: Buffer.from("", "utf8"),
    });
    expect(blenderExceptionLine(failure)).toContain("RuntimeError: boom reason");
  });
});
