import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { responseClipForBodyRegion } from "@openclinxr/scenario-fixtures/scenario-bank";
import { type ClipMeasurement, compileRegionClip } from "./guard-clip-compile.js";
import { buildContext, buildProfile, requestedRegions, surfaceCandidatesForRegion } from "./guard-clip-context.js";
import type { GuardClipToAppend } from "./guard-clip-geometry.js";
import { parseGlb } from "./guard-clip-glb.js";
import { graftAnimationsToGlbBytes, preservationProof, sha256Hex } from "./guard-clip-graft.js";
import { lyingSpineLocals } from "./guard-clip-lying-pose.js";

export type { GuardClipToAppend } from "./guard-clip-geometry.js";
export { appendAnimationsToGlbBytes, graftAnimationsToGlbBytes } from "./guard-clip-graft.js";

/**
 * add-missing-guard-clips.ts — one repeatable recipe step: compile every guard clip the cases
 * can ask for (scenario-bank guarding touch rows union the motion-compiler compliance region
 * table) that a patient GLB does not already carry, and graft the missing ones in.
 *
 * Motion is authored by the EXISTING motion compiler (`guard_body_region` primitive) and bake
 * (`bakeMotionProgramToGlb`), never by hand: per region the recipe plans one program from the
 * bank row (or a habitus-table row for regions the bank does not author yet), derives the
 * skeleton profile from the patient rig itself, overrides that region's anchor with a
 * mesh-surface wrist target (below), compiles with a preserved contact window, bakes, and
 * grafts the baked tracks by joint name.
 *
 * WHY THE ANCHOR IS OVERRIDDEN. The region-anchor producer places anchors from the skeleton
 * alone, at the body's reference depth: on the shipped gown patients those points sit inside
 * the torso (measured 0.16 m behind the gown front surface) and on the contralateral side of
 * the bind frame's anatomical right, so a wrist placed on the bare anchor is inside the body.
 * The recipe instead derives each region's surface point S by raycasting the patient's own
 * skinned gown+body mesh at the app's pressed-region centre (the xy centres the clinical
 * touch runtime registers, restated in guard-clip-context.ts), aims the palm centre at
 * S + outwardNormal * clearance by damped iteration on the wrist target through the contact
 * path (so the hand orientation the contact solver chooses is the one iterated on), and
 * grows clearance until the posed hand's signed distance to the torso stops penetrating.
 * The wrist target is therefore data derived from the patient mesh; every rotation still
 * comes from the solver. `--replace region,...` rebuilds clips the file already carries
 * under the same names, in place.
 *
 * LYING POSE. The contact is solved for the pose the clip is played in: the patient's
 * spine locals from the real supine plant on the ED stretcher (guard-clip-lying-pose.ts)
 * replace bind in the profile and in the skinned torso, and each region's surface point
 * is the posed position of its bind surface vertex. A clip solved standing rests off by
 * the torso bend in bed; solved lying it rests on the surface it is played against.
 *
 * WHOLE ARM CHAIN. Each rebuilt clip also carries constant bind-value tracks for every
 * arm bone below the chest that the compiler does not emit (clavicle, shoulder01, the
 * *02 twist helpers, metacarpals, finger middles and distals), so playback drives the
 * entire chain at the values it was solved with; the runtime blends in from the planted
 * pose and back out over the clip's first/last 0.3 s.
 *
 * HOLD + REST CLOSE. A preserved contact window (the guard fixture's own fractions and
 * tolerances) holds the hand on target; a final rest key appended one step past the settle
 * closes the one-shot at the bind pose, matching the shipped RLQ clip's rest->peak->rest
 * shape and the runtime's LoopOnce clamp. Appending the rig's own bind quaternion authors no
 * pose.
 *
 * BYTE PRESERVATION. The graft is raw GLB surgery: the BIN chunk is append-only (the input
 * buffer bytes are a byte-identical prefix of the output), only `buffers[0].byteLength`,
 * appended `bufferViews`/`accessors`, and appended `animations` change in the JSON. A plain
 * glTF round trip would drop the `OPENCLINXR_skin_shade` material extension; raw JSON
 * preserves every unknown extension verbatim. The tool proves preservation by re-parsing its
 * own output and deep-comparing every pre-existing section, and reports the proof.
 *
 * GATES (a failing clip is left out and reported, never shipped): at the hold, the palm
 * centre and the index, middle and ring fingertips each within 0.03 m of the clothed
 * surface and none deeper than 0.01 m, palm normal within 35 degrees of the inward surface
 * normal, wrist-to-target error, elbow flexion against the average habitus limit, shoulder
 * bend against the solver's engineering clamp, posed hand/forearm signed distance to the
 * torso mesh, and per-frame joint step at 60 fps against the walk clip's 6-degree
 * frame-step limit. notEvidenceFor: clinical_validity, biomechanical_validity,
 * production_animation_quality, exam_equivalence, scoring, learner_readiness.
 *
 * Split (GUARD2): guard-clip-geometry.ts (arithmetic/FK), guard-clip-glb.ts (raw GLB reads,
 * skinning, torso distance), guard-clip-graft.ts (byte-append graft + preservation proof),
 * guard-clip-context.ts (patient context, inventory, profile, surface points),
 * guard-clip-compile.ts (per-region compile + hold measurement), guard-clip-lying-pose.ts
 * (the planted lying spine, from the real pose code). This file is the CLI.
 */

function syncProvenance(args: {
  provenancePath: string;
  outputPath: string;
  inputBytes: Uint8Array;
  outputBytes: Uint8Array;
  report: Record<string, unknown>;
}): void {
  const record = JSON.parse(readFileSync(args.provenancePath, "utf8")) as Record<string, unknown>;
  const inputSha = sha256Hex(args.inputBytes);
  if (record["outputSha256"] !== inputSha) {
    throw new Error(`syncProvenance: sidecar outputSha256 ${record["outputSha256"]} != input GLB sha ${inputSha} — refusing to restamp a sidecar that does not describe the input bytes`);
  }
  record["outputSha256"] = sha256Hex(args.outputBytes);
  record["outputBytes"] = args.outputBytes.byteLength;
  const entry = {
    kind: "add_missing_guard_clips",
    tool: "tools/openclinxr/factory/add-missing-guard-clips.ts",
    at: new Date().toISOString(),
    inputSha256: inputSha,
    inputBytes: args.inputBytes.byteLength,
    outputSha256: record["outputSha256"],
    outputBytes: args.outputBytes.byteLength,
    clips: args.report["clips"],
  };
  if (Array.isArray(record["operations"])) record["operations"] = [...(record["operations"] as unknown[]), entry];
  else if (Array.isArray(record["stages"])) record["stages"] = [...(record["stages"] as unknown[]), { stage: "add-missing-guard-clips", ...entry }];
  else record["operations"] = [entry];
  writeFileSync(args.provenancePath, `${JSON.stringify(record, null, 1)}\n`, "utf8");
}

function parseArgs(args: string[]): { help: true } | Record<string, string> {
  if (args.includes("--help") || args.includes("-h")) return { help: true };
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("--")) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`add-missing-guard-clips: ${arg} requires a value`);
      out[arg] = value;
      i += 1;
    }
  }
  return out;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if ("help" in parsed) {
    process.stdout.write([
      "Usage: tsx tools/openclinxr/factory/add-missing-guard-clips.ts \\",
      "  --glb <patient.glb> --out <out.glb> --backup <bak.glb> --report <report.json>",
      "  [--provenance <sidecar.json>] [--exclude region_a,region_b] [--regions region_a,...] [--replace region_a,...]",
      "",
    ].join("\n"));
    return;
  }
  const glbPath = parsed["--glb"] ?? parsed["--input"];
  const outPath = parsed["--out"] ?? parsed["--output"];
  const backupPath = parsed["--backup"];
  const reportPath = parsed["--report"];
  if (!glbPath || !outPath || !backupPath || !reportPath) {
    throw new Error("add-missing-guard-clips: --glb, --out, --backup and --report are required");
  }
  const inputBytes = readFileSync(glbPath);
  const { json, bin } = parseGlb(inputBytes);
  const ctx = buildContext(json, bin, await lyingSpineLocals(resolve(glbPath)));
  const bindCtx = buildContext(json, bin);
  const { profile, rig } = buildProfile(resolve(glbPath));

  const existing = new Set((json.animations ?? []).map((a) => String(a.name)));
  const exclude = new Set((parsed["--exclude"] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const only = parsed["--regions"] ? new Set(parsed["--regions"].split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const replaceRegions = new Set((parsed["--replace"] ?? "").split(",").map((s) => s.trim()).filter(Boolean));

  const measurements: ClipMeasurement[] = [];
  const toAppend: GuardClipToAppend[] = [];
  const replacedClipNames: string[] = [];
  const removedClipNames: string[] = [];
  for (const { region, bankRow } of requestedRegions()) {
    if (only && !only.has(region)) continue;
    const clipName = responseClipForBodyRegion(region);
    if (exclude.has(region)) {
      measurements.push({ region, clipName, status: "excluded", reasons: [`excluded by --exclude`] });
      continue;
    }
    const replacing = existing.has(clipName) && replaceRegions.has(region);
    if (existing.has(clipName) && !replacing) {
      measurements.push({ region, clipName, status: "skipped_existing" });
      continue;
    }
    try {
      // Bent-torso patches meet at angles: try each posed surface candidate in order and
      // keep the first whose compiled clip passes every gate. A region whose bent patches
      // no flat hand can rest on within tolerance falls back to the bind solve, whose
      // clip the runtime blends in from the lying arm all the same.
      let clipToAppend: GuardClipToAppend | null = null;
      let measurement: ClipMeasurement | null = null;
      const attempts = surfaceCandidatesForRegion(ctx, region).map((surface) => ({ ctx, surface }));
      attempts.push({ ctx: bindCtx, surface: surfaceCandidatesForRegion(bindCtx, region)[0]! });
      for (const attempt of attempts) {
        const compiled = compileRegionClip({ ctx: attempt.ctx, profile, rig, region, bankRow, surface: attempt.surface });
        measurement ??= { ...compiled.measurement, solvePose: attempt.ctx.baseOverrides.size > 0 ? "lying" : "bind" };
        if (compiled.measurement.status === "added") {
          clipToAppend = compiled.clipToAppend;
          measurement = { ...compiled.measurement, solvePose: attempt.ctx.baseOverrides.size > 0 ? "lying" : "bind" };
          break;
        }
      }
      if (measurement === null) throw new Error(`add-missing-guard-clips: no surface candidate for "${region}"`);
      if (measurement.status === "added" && clipToAppend !== null) {
        const status = replacing ? "replaced" : "added";
        measurements.push({ ...measurement, status });
        toAppend.push(clipToAppend);
        if (replacing) replacedClipNames.push(clipName);
      } else if (replacing) {
        // A replacement that fails the gates leaves no clip under this name: the stale
        // clip is removed and reported, never shipped.
        removedClipNames.push(clipName);
        measurements.push({
          ...measurement,
          existingClipRemoved: true,
          reasons: [...(measurement.reasons ?? []), "existing clip removed: replacement failed the gates"],
        });
      } else {
        measurements.push(measurement);
      }
    } catch (err) {
      const base: ClipMeasurement = { region, clipName, status: "excluded", reasons: [String((err as Error).message ?? err)] };
      if (replacing) {
        removedClipNames.push(clipName);
        measurements.push({ ...base, existingClipRemoved: true, reasons: [...(base.reasons ?? []), "existing clip removed: replacement failed the gates"] });
      } else {
        measurements.push(base);
      }
    }
  }

  // Deterministic clip order by clip name (localeCompare — never a bare sort on text).
  toAppend.sort((a, b) => a.clipName.localeCompare(b.clipName));
  replacedClipNames.sort((a, b) => a.localeCompare(b));
  removedClipNames.sort((a, b) => a.localeCompare(b));
  const replacedSet = new Set(replacedClipNames);
  const removedSet = new Set(removedClipNames);
  const outputBytes = graftAnimationsToGlbBytes(inputBytes, toAppend, replacedSet, removedSet);
  const proof = preservationProof(inputBytes, outputBytes, replacedSet, removedSet);
  if (proof["binPrefixBytesIdentical"] !== true) throw new Error("add-missing-guard-clips: BIN prefix preservation proof failed — refusing to write");

  mkdirSync(dirname(resolve(backupPath)), { recursive: true });
  copyFileSync(glbPath, backupPath);
  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  writeFileSync(outPath, outputBytes);

  const report: Record<string, unknown> = {
    schemaVersion: "openclinxr.add-missing-guard-clips.v1",
    generatedAt: new Date().toISOString(),
    patient: {
      path: glbPath,
      sha256Before: sha256Hex(inputBytes),
      bytesBefore: inputBytes.byteLength,
      sha256After: sha256Hex(outputBytes),
      bytesAfter: outputBytes.byteLength,
    },
    clips: measurements,
    preservation: proof,
    notEvidenceFor: ["clinical_validity", "biomechanical_validity", "production_animation_quality", "exam_equivalence", "scoring", "learner_readiness"],
  };
  mkdirSync(dirname(resolve(reportPath)), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  if (parsed["--provenance"]) {
    syncProvenance({ provenancePath: parsed["--provenance"], outputPath: outPath, inputBytes, outputBytes, report });
  }
  const added = measurements.filter((m) => m.status === "added").map((m) => m.clipName);
  const replaced = measurements.filter((m) => m.status === "replaced").map((m) => m.clipName);
  const excluded = measurements.filter((m) => m.status === "excluded");
  process.stdout.write(`added ${added.length} guard clip(s)${added.length > 0 ? `: ${added.join(", ")}` : ""}; replaced ${replaced.length} guard clip(s)${replaced.length > 0 ? `: ${replaced.join(", ")}` : ""}; removed ${removedClipNames.length} stale clip(s)${removedClipNames.length > 0 ? `: ${removedClipNames.join(", ")}` : ""}; excluded ${excluded.length}; skipped ${measurements.filter((m) => m.status === "skipped_existing").length}\n`);
  process.stdout.write(`report: ${reportPath}\n`);
}

if (process.argv[1]?.endsWith("add-missing-guard-clips.ts")) {
  await main();
}
