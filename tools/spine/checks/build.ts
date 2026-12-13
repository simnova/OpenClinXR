import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Check, fail, runCmd, tailOf, tmpDir } from "../lib.js";

async function assertGateRejectsBadFile(): Promise<void> {
  const dir = tmpDir("spine-build-plant-");
  const bad = join(dir, "bad-type.ts");
  writeFileSync(bad, "export const plantedTypeError: number = 'not a number';\n");
  const result = await runCmd("pnpm", ["exec", "tsc", "--noEmit", "--strict", bad], { timeoutMs: 120_000 });
  if (result.code === 0) fail("type gate accepted a file with a type error");
  if (!/error TS\d+/.test(result.output)) {
    fail(`type gate failed for the wrong reason (expected a TS type error, got exit ${result.code})\n${tailOf(result.output, 20)}`);
  }
}

export const buildCheck: Check = {
  name: "build",
  risk: "A clean checkout no longer builds, so nothing can be deployed.",
  run: async () => {
    const result = await runCmd("pnpm", ["packages:build"], { timeoutMs: 1_200_000 });
    if (result.code !== 0) fail(`packages:build exited ${result.code}\n${tailOf(result.output)}`);
  },
  plant: async () => {
    // Planted break (PLAN Stage 1): a type error in a runtime package must fail the build gate.
    await assertGateRejectsBadFile();
  },
};
