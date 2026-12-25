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
 * given (not name-calibrated).
 *
 * --age <years> [--sex female|male] (S1d, optional): passed to the station;
 * when age is given, a style the menu withholds for this person (e.g. a
 * child's high ponytail) is refused with the menu's reason. Without age
 * only head size, measured at run, decides child or adult.
 */
import { planHairGenerate, runHairGenerate } from "@openclinxr/factory-stations";

function flagValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const actorId = flagValue(args, "--actor-id");
  const glb = flagValue(args, "--glb");
  const styleId = flagValue(args, "--style-id");
  const colour = flagValue(args, "--colour") ?? flagValue(args, "--color");
  const out = flagValue(args, "--out");
  const seedRaw = flagValue(args, "--seed");
  const ageRaw = flagValue(args, "--age");
  const sexRaw = flagValue(args, "--sex");
  if (!actorId || !glb || !styleId || !colour || !out || seedRaw === undefined) {
    process.stderr.write(
      "usage: hair-station-cli.ts --actor-id <id> --glb <path.glb> --style-id <menu-id> " +
        "--colour <name|#rrggbb> --seed <int> --out <dir> [--age <years> --sex <female|male>] [--install] [--plan]\n",
    );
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
    ...(args.includes("--install") ? { install: true } : {}),
  };
  if (args.includes("--plan")) {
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
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
