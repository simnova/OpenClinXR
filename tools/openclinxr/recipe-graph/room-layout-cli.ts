/**
 * LAY1 room_layout step tool: plan the room BEFORE room_chain builds it.
 *
 *   pnpm exec tsx tools/openclinxr/recipe-graph/room-layout-cli.ts \
 *     --input <room-layout-input.json> --out <room-layout-plan.json> --seed <int>
 *
 * The input file is written by compile from the saved case (actors and
 * placements, equipment strings, learning objectives, measured GLB sizes,
 * faculty moves, the built room's recipe). The plan is deterministic and
 * rule-based; a refusal ("does not fit") is a valid plan outcome recorded
 * in the JSON, so this tool exits 0 whenever it wrote a plan. Arguments go
 * through node:util parseArgs so the recipe graph describes this tool from
 * its own parser, like every other station tool.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

import { planRoomLayout, type RoomLayoutCaseInput } from "@openclinxr/factory-stations/room-layout";

const USAGE = "usage: room-layout-cli.ts --input <input.json> --out <plan.json> --seed <int> [--input-sha256 <hex>] [--plan-sha256 <hex>]\n";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      input: { type: "string" },
      out: { type: "string" },
      seed: { type: "string" },
      "input-sha256": { type: "string" },
      "plan-sha256": { type: "string" },
    },
    allowPositionals: false,
  });
  const inputPath = values.input;
  const outPath = values.out;
  if (inputPath === undefined || outPath === undefined) {
    process.stderr.write(USAGE);
    return 2;
  }
  let input: RoomLayoutCaseInput;
  try {
    const text = readFileSync(inputPath, "utf8");
    const expected = values["input-sha256"];
    if (expected !== undefined && createHash("sha256").update(text).digest("hex") !== expected) {
      throw new Error("the case changed since this step was prepared; build again");
    }
    input = JSON.parse(text) as RoomLayoutCaseInput;
  } catch (err) {
    process.stderr.write(`room_layout: cannot read input ${inputPath}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  if (values.seed !== undefined) {
    const seed = Number(values.seed);
    if (Number.isFinite(seed)) input = { ...input, seed: Math.trunc(seed) };
  }
  const plan = planRoomLayout(input);
  const expectedPlan = values["plan-sha256"];
  if (expectedPlan !== undefined && createHash("sha256").update(JSON.stringify(plan)).digest("hex") !== expectedPlan) {
    process.stderr.write("room_layout: the room planner changed since this step was prepared; build again\n");
    return 2;
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(plan, null, 2)}\n`);
  if (plan.refusal !== undefined) {
    process.stdout.write(`room_layout: refused — ${plan.refusal}\n`);
  } else {
    process.stdout.write(
      `room_layout: planned ${plan.room.widthM.toFixed(1)} × ${plan.room.depthM.toFixed(1)} m ${plan.roomTypeLabel} with ${plan.items.length} item(s), ${plan.problems.length} problem(s)\n`,
    );
  }
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    process.stderr.write(`room_layout: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
