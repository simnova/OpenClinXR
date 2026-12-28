/**
 * hair_generate station CLI (S1): one command per groom.
 *
 *   pnpm exec tsx tools/openclinxr/asset-pipeline/hair/hair-station-cli.ts \
 *     --actor-id nurse_a \
 *     --glb apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb \
 *     --style-id straight-long-side-part --colour "dark brown" --seed 7 \
 *     --out /tmp/hair-out [--install] [--plan]
 *
 * --plan prints the dry-run plan JSON and spawns nothing. A build prints one
 * JSON result line (bytes, sha256, guides, seconds, install path).
 *
 * --colour accepts a colour name (or case word like dark_brown) from
 * HAIR_COLOURS in hair_generate/menu.ts, resolved to its measured material
 * colour, or a custom #rrggbb hex, which stays a material colour exactly as
 * given (not name-calibrated). Short styles are drawn darker than long ones,
 * because short hair barely shades itself.
 *
 * strand-hair.json also carries `browColor`, the eyebrow colour that goes with
 * the hair (a shade darker); the app tints the person's fitted eyebrows with
 * it, so a new hair colour never needs a new body.
 *
 * --age <years> [--sex female|male] (S1d, optional): passed to the station;
 * when age is given, a style the menu withholds for this person (e.g. a
 * child's high ponytail) is refused with the menu's reason. Without age
 * only head size, measured at run, decides child or adult.
 *
 * G1: arguments go through node:util parseArgs (option keys are the dests:
 * "actor-id", glb, "style-id", colour, seed, age, sex, out, install, plan)
 * so the recipe graph can describe this CLI from its own parser, like every
 * other station tool.
 */
import { parseArgs } from "node:util";

import { planHairGenerate, runHairGenerate } from "@openclinxr/factory-stations";

const USAGE =
  "usage: hair-station-cli.ts --actor-id <id> --glb <path.glb> --style-id <menu-id> " +
  "--colour <name|#rrggbb> --seed <int> --out <dir> [--age <years> --sex <female|male>] [--install] [--plan]\n";

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      "actor-id": { type: "string" },
      glb: { type: "string" },
      "style-id": { type: "string" },
      colour: { type: "string" },
      color: { type: "string" },
      seed: { type: "string" },
      age: { type: "string" },
      sex: { type: "string" },
      out: { type: "string" },
      install: { type: "boolean" },
      plan: { type: "boolean" },
    },
    allowPositionals: false,
  });
  const actorId = values["actor-id"];
  const glb = values.glb;
  const styleId = values["style-id"];
  const colour = values.colour ?? values.color;
  const out = values.out;
  const seedRaw = values.seed;
  const ageRaw = values.age;
  const sexRaw = values.sex;
  if (!actorId || !glb || !styleId || !colour || !out || seedRaw === undefined) {
    process.stderr.write(USAGE);
    return 2;
  }
  const input = {
    actorId,
    glbPath: glb,
    styleId,
    colour,
    seed: Number(seedRaw),
    outDir: out,
    ...(ageRaw !== undefined ? { age: Number(ageRaw) } : {}),
    ...(sexRaw !== undefined ? { sex: sexRaw } : {}),
    ...(values.install === true ? { install: true } : {}),
  };
  if (values.plan === true) {
    const planned = planHairGenerate(input);
    process.stdout.write(`${JSON.stringify(planned)}\n`);
    return planned.issues === undefined ? 0 : 2;
  }
  const result = await runHairGenerate(input);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    // parseArgs failures (unknown/missing-value flags) keep the usage words.
    process.stderr.write(message.includes("Unknown option") || message.includes("must be") ? `${USAGE}${message}\n` : `${message}\n`);
    process.exit(message.includes("Unknown option") ? 2 : 1);
  },
);
