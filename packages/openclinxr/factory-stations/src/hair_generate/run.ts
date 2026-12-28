import { execFile } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import type { StationPlanResult, StationRunner } from "@openclinxr/factory-station-core/runner";
import { browHexFor, hairMaterialHexFor } from "./hair-colours-drawn.js";
import { HAIR_COLOURS, hairAudienceGroupFor, hairStyleById, resolveHairColour, type HairAudienceGroup } from "./menu.js";

const execFileAsync = promisify(execFile);

export const HAIR_GENERATE_STAGE_REL =
  "packages/openclinxr/factory-stations/src/hair_generate/stage.py";
export const HAIR_GENERATE_GENERATOR_REL =
  "tools/openclinxr/asset-pipeline/hair/hairbox/generate.py";
export const HAIR_GENERATE_SHIP_REL =
  "tools/openclinxr/asset-pipeline/hair/strand-hair/ship_strand_hair.py";

type GlbJson = {
  materials?: Array<{ name?: string }>;
  skins?: Array<{ joints?: number[] }>;
  nodes?: Array<{ name?: string }>;
};

/** Read only the GLB JSON chunk (the binary chunk is never touched at plan time). */
function readGlbJson(glbPath: string): GlbJson {
  const fd = openSync(glbPath, "r");
  try {
    const head = Buffer.alloc(20);
    const read = readSync(fd, head, 0, 20, 0);
    if (read < 20 || head.toString("utf8", 0, 4) !== "glTF") {
      throw new Error("not a GLB file (bad magic)");
    }
    const jsonLength = head.readUInt32LE(12);
    if (head.toString("utf8", 16, 20) !== "JSON") throw new Error("first GLB chunk is not JSON");
    const jsonBytes = Buffer.alloc(jsonLength);
    readSync(fd, jsonBytes, 0, jsonLength, 20);
    return JSON.parse(jsonBytes.toString("utf8")) as GlbJson;
  } finally {
    closeSync(fd);
  }
}

/**
 * Mirror of ship_strand_hair.head_of's acceptance rule, checked at plan time
 * from the GLB JSON alone: a skin joint named "head" and at least one
 * mpfb_skin* material. Anny rigs carry `anny_generated_pbr` (+ a native scalp
 * hair surface) and no mpfb_skin* primitive, so head_of finds no head
 * triangles on them and they are refused here with that reason.
 */
function glbSupportIssue(glbPath: string): string | null {
  let doc: GlbJson;
  try {
    doc = readGlbJson(glbPath);
  } catch (error) {
    return `cannot read GLB JSON in ${path.basename(glbPath)}: ${error instanceof Error ? error.message : String(error)}`;
  }
  const nodeNames = doc.nodes ?? [];
  const headJoint = (doc.skins ?? []).some((skin) =>
    (skin.joints ?? []).some((joint) => nodeNames[joint]?.name?.toLowerCase() === "head"),
  );
  if (!headJoint) {
    return `unsupported actor GLB ${path.basename(glbPath)}: no skin joint named "head" (ship_strand_hair.head_of needs one)`;
  }
  const materialNames = (doc.materials ?? []).map((m) => m.name ?? "");
  if (!materialNames.some((name) => name.startsWith("mpfb_skin"))) {
    return (
      `unsupported actor GLB ${path.basename(glbPath)}: ship_strand_hair.head_of only accepts ` +
      `mpfb_skin* skin primitives (found materials: ${materialNames.slice(0, 8).join(", ")}); ` +
      `Anny rigs (anny_generated_pbr) are refused — missing: an mpfb_skin* head-weighted primitive set`
    );
  }
  return null;
}

function resolveInRepo(value: string): string {
  return path.isAbsolute(value) ? path.normalize(value) : path.join(repoRoot(), value);
}

export function planHairGenerate(input: unknown): StationPlanResult {
  const checked = factoryStationSchemas.hair_generate["~standard"].validate(input);
  if (checked.issues !== undefined) return checked;
  const value = checked.value as Record<string, unknown>;
  const styleId = String(value["styleId"]);
  const colour = String(value["colour"]);
  const seed = value["seed"] as number;
  const glbPath = String(value["glbPath"]);
  const outDir = String(value["outDir"]);
  const issues: string[] = [];

  const age = value["age"] as number | undefined;
  const sex = value["sex"] as "female" | "male" | undefined;
  const ageGiven = age !== undefined;
  const ageValid = ageGiven && Number.isFinite(age) && age >= 0;
  if (ageGiven && !ageValid) {
    issues.push(`age must be a nonnegative number, got ${String(age)}`);
  }
  const style = hairStyleById(styleId);
  if (!style) {
    issues.push(
      `unknown styleId "${styleId}": expected one of the hair menu ids (see HAIR_STYLE_MENU in hair_generate/menu.ts)`,
    );
  } else if (ageValid) {
    // S1d: when age is given, refuse a style the menu withholds (notOffered)
    // for this person, with the menu's plain reason verbatim. With sex too,
    // the candidate group is that person's audience group; with age only,
    // both groups of the age band are candidates (child vs adult is known,
    // sex is not). Without age there is no age-based refusal here — only
    // head size, measured by stage.py at run, decides child or adult.
    const candidates: readonly HairAudienceGroup[] =
      sex !== undefined
        ? [hairAudienceGroupFor(age as number, sex)]
        : (age as number) < 18
          ? ["girl", "boy"]
          : ["adult-female", "adult-male"];
    for (const group of candidates) {
      const reason = style.notOffered?.[group];
      if (reason !== undefined) {
        issues.push(reason);
        break;
      }
    }
  }
  const resolvedColour = resolveHairColour(colour);
  if (!resolvedColour) {
    issues.push(
      `unknown colour "${colour}": expected a colour name from HAIR_COLOURS in hair_generate/menu.ts ` +
        `(e.g. "dark brown" or the case word "dark_brown", "grey") or a custom material #rrggbb hex`,
    );
  } else if (ageValid && (age as number) < 18 && resolvedColour.name !== null) {
    // CH4: grey-family hair stays withheld from children (menu.ts
    // greyFamilyShare is 0 under 18; an explicit grey request refuses
    // plainly instead of being honoured or swapped). A custom #rrggbb
    // material hex is not a named grey and stays allowed as documented.
    const entry = HAIR_COLOURS.find((c) => c.name === resolvedColour.name);
    if (entry?.greyFamily === true) {
      issues.push(
        `grey-family hair colour "${resolvedColour.name}" is not offered to a child: grey colours are withheld ` +
          `from children aged 6 to 17 (choose a natural colour from HAIR_COLOURS)`,
      );
    }
  }
  if (!Number.isInteger(seed) || seed < 0) {
    issues.push(`seed must be a nonnegative integer, got ${String(seed)}`);
  }
  const glbAbs = resolveInRepo(glbPath);
  if (!existsSync(glbAbs)) {
    issues.push(`missing GLB: ${glbPath} (resolved ${glbAbs})`);
  } else if (!glbPath.toLowerCase().endsWith(".glb")) {
    issues.push(`glbPath must end in .glb: ${glbPath}`);
  } else {
    const support = glbSupportIssue(glbAbs);
    if (support) issues.push(support);
  }
  if (outDir.trim().length === 0) issues.push("outDir must be a non-empty path");

  if (issues.length > 0) return { issues: issues.map((message) => ({ message })) };
  const entry = style as NonNullable<ReturnType<typeof hairStyleById>>;
  const materialHex = resolvedColour ? hairMaterialHexFor(resolvedColour, entry.lengthClass) : undefined;
  return {
    value: checked.value,
    plan: {
      mode: "dry-run",
      stationId: "hair_generate",
      actorId: value["actorId"],
      glbPath: glbAbs,
      styleId,
      label: entry.label,
      description: entry.description,
      lengthClass: entry.lengthClass,
      physics: entry.physics,
      colour,
      // colourHex is the MATERIAL hex (generator colour + index entry). For a
      // named colour, colourNameHex is the name colour a person should see;
      // for a custom #rrggbb input it is null (custom hex stays a material
      // colour exactly as given — see resolveHairColour in menu.ts).
      colourHex: materialHex,
      colourMaterialHex: materialHex,
      colourNameHex: resolvedColour?.nameHex ?? null,
      browHex: resolvedColour ? browHexFor(resolvedColour) : null,
      colourName: resolvedColour?.name ?? null,
      colourLabel: resolvedColour?.label ?? null,
      age: ageGiven ? age : null,
      sex: sex ?? null,
      audienceGroup: ageValid && sex !== undefined ? hairAudienceGroupFor(age as number, sex) : null,
      seed,
      outDir: resolveInRepo(outDir),
      install: value["install"] === true,
      generatorScript: path.join(repoRoot(), HAIR_GENERATE_GENERATOR_REL),
      generatorScriptRel: HAIR_GENERATE_GENERATOR_REL,
      shipScriptRel: HAIR_GENERATE_SHIP_REL,
      stageScript: path.join(repoRoot(), HAIR_GENERATE_STAGE_REL),
      stageScriptRel: HAIR_GENERATE_STAGE_REL,
      processIsolation: "fresh_subprocess",
      headScaling:
        "stage.py measures head radii at run; a child-sized head (measuredScaleUp>1.05 vs canonical adult mean radii 0.09 m) " +
        "is generated on a uniformly scaled GLB copy and the groom is scaled back by 1/generateScaleUp; gathered styles " +
        "generate on the original GLB (generation scale 1, no scale-back); adult heads are untouched",
      outputs: ["hair.cxrhair", "manifest.json", "strand-hair.json"],
    },
  };
}

export type HairGenerateRunOptions = {
  /** Python argv prefix; default `mise exec -- python3` (the repo python). */
  pythonArgv?: string[];
  timeoutMs?: number;
  env?: Record<string, string>;
};

async function runPythonJson(
  pythonArgv: string[],
  args: string[],
  opts: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<Record<string, unknown>> {
  const [head, ...rest] = pythonArgv;
  const { stdout, stderr } = await execFileAsync(head as string, [...rest, ...args], {
    cwd: opts.cwd,
    timeout: opts.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: opts.env,
  });
  const lines = String(stdout).trim().split("\n").filter((line) => line.trim().length > 0);
  const last = lines[lines.length - 1] ?? "";
  try {
    return JSON.parse(last) as Record<string, unknown>;
  } catch {
    throw new Error(`hair_generate: python stage did not print JSON (stderr tail: ${String(stderr).slice(-400)})`);
  }
}

/**
 * Unique spawn of hairbox/generate.py (via stage.py prepare/finish). Tests must
 * call plan(), not run(), except for refusal paths that spawn nothing.
 */
export async function runHairGenerate(
  input: unknown,
  options: HairGenerateRunOptions = {},
): Promise<Record<string, unknown>> {
  const started = Date.now();
  const planned = planHairGenerate(input);
  if (planned.issues !== undefined) {
    throw new Error(planned.issues.map((issue) => issue.message).join("; "));
  }
  const plan = planned.plan;
  const pythonArgv = options.pythonArgv ?? ["mise", "exec", "--", "python3"];
  const timeoutMs = options.timeoutMs ?? 1_800_000;
  const env = { ...process.env, ...(options.env ?? {}) };
  const cwd = repoRoot();
  const stageScript = String(plan["stageScript"]);
  const generatorScript = String(plan["generatorScript"]);
  const glbAbs = String(plan["glbPath"]);
  const outDir = String(plan["outDir"]);
  const work = mkdtempSync(path.join(tmpdir(), `hair-generate-${process.pid}-`));
  try {
    const styleId = String(plan["styleId"]);
    const gathered = styleId.startsWith("ponytail-") || styleId.startsWith("bun-");
    const prepared = await runPythonJson(
      pythonArgv,
      [
        stageScript,
        "prepare",
        "--glb",
        glbAbs,
        "--work",
        work,
        "--style-id",
        styleId,
        ...(gathered ? ["--groom-only"] : []),
      ],
      { cwd, timeoutMs, env },
    );
    const requestPath = path.join(work, "request.json");
    writeFileSync(
      requestPath,
      JSON.stringify({
        version: 1,
        avatar: String(prepared["avatarForGenerate"]),
        description: String(plan["description"]),
        seed: plan["seed"],
        color: String(plan["colourHex"]),
      }),
      "utf8",
    );
    const generated = await runPythonJson(pythonArgv, [generatorScript, requestPath, "--out", outDir], {
      cwd,
      timeoutMs,
      env,
    });
    const finished = await runPythonJson(
      pythonArgv,
      [
        stageScript,
        "finish",
        "--glb",
        glbAbs,
        "--out",
        outDir,
        "--scale-up",
        String(prepared["generateScaleUp"] ?? prepared["scaleUp"]),
        "--measured-scale-up",
        String(prepared["measuredScaleUp"] ?? prepared["scaleUp"]),
        "--colour",
        String(plan["colourHex"]),
        "--brow-colour",
        String(plan["browHex"]),
        "--install",
        plan["install"] === true ? "true" : "false",
        "--style-id",
        String(plan["styleId"]),
      ],
      { cwd, timeoutMs, env },
    );
    const manifest = JSON.parse(readFileSync(path.join(outDir, "manifest.json"), "utf8")) as Record<string, unknown>;
    const counts = (manifest["counts"] ?? {}) as Record<string, unknown>;
    return {
      stationId: "hair_generate",
      status: "built",
      actorId: plan["actorId"],
      styleId: plan["styleId"],
      label: plan["label"],
      description: plan["description"],
      colour: plan["colour"],
      colourHex: plan["colourHex"],
      colourMaterialHex: plan["colourMaterialHex"],
      colourNameHex: plan["colourNameHex"],
      colourName: plan["colourName"],
      colourLabel: plan["colourLabel"],
      age: plan["age"],
      sex: plan["sex"],
      audienceGroup: plan["audienceGroup"],
      seed: plan["seed"],
      glbPath: glbAbs,
      outDir,
      hairPath: path.join(outDir, "hair.cxrhair"),
      manifestPath: path.join(outDir, "manifest.json"),
      bytes: finished["bytes"],
      sha256: finished["sha256"],
      guides: finished["guides"] ?? counts["guides"],
      children: finished["children"] ?? counts["children"],
      seconds: Math.round(((Date.now() - started) / 1000) * 10) / 10,
      headScaleUp: prepared["measuredScaleUp"] ?? prepared["scaleUp"],
      generationScaleUp: prepared["generateScaleUp"] ?? finished["generationScaleUp"],
      headRadii: prepared["radii"],
      headScalingApplied: finished["headScalingApplied"] === true,
      headBone: finished["headBone"],
      installed: finished["installed"] === true,
      installPath: finished["installFile"] ?? null,
      generator: generated,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export const hairGenerateRunner: StationRunner = {
  stationId: "hair_generate",
  validate: (value) => factoryStationSchemas.hair_generate["~standard"].validate(value),
  plan: planHairGenerate,
  run: (value) => runHairGenerate(value),
};
