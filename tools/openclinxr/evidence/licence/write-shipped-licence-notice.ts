/**
 * Write the derived `asset.copyright` into each shipped humanoid, library candidate and CC-BY
 * equipment GLB. `deriveCopyrightNotice` decides the string from the mesh names in the file; this
 * CLI only persists it. The JSON chunk's `asset` block is rewritten and the binary chunk is copied
 * byte-for-byte, so no re-bake. Run it last: a later optimise may drop the field. `--check` reports.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bodyIdFromAssetPath, deriveCopyrightNotice, NOTICES_BASE_URL } from "./shipped-licence-notice.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const HUMANOIDS = path.join(REPO_ROOT, "apps/ui-xr/public/generated-humanoids");
/** Library and fit-station bodies served beside the cast; the same mesh table applies. */
const CANDIDATES = path.join(REPO_ROOT, "apps/ui-xr/public/xr-assets/humanoids/candidates");
const EQUIPMENT = path.join(REPO_ROOT, "apps/ui-xr/public/xr-assets/medical-equipment");

type Glb = { json: Record<string, unknown>; jsonStart: number; jsonLength: number; bytes: Buffer };

function readGlb(file: string): Glb {
  const bytes = readFileSync(file);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
  return { json, jsonStart: 20, jsonLength, bytes };
}

/** Re-emit the container with a new JSON chunk, padded to the 4-byte alignment glTF requires. */
function writeGlb(file: string, glb: Glb, json: Record<string, unknown>): void {
  const encoded = Buffer.from(JSON.stringify(json), "utf8");
  const padding = (4 - (encoded.length % 4)) % 4;
  const chunk = Buffer.concat([encoded, Buffer.alloc(padding, 0x20)]);
  const tail = glb.bytes.subarray(glb.jsonStart + glb.jsonLength);
  const header = Buffer.alloc(20);
  glb.bytes.copy(header, 0, 0, 20);
  header.writeUInt32LE(chunk.length, 12);
  const total = header.length + chunk.length + tail.length;
  header.writeUInt32LE(total, 8);
  writeFileSync(file, Buffer.concat([header, chunk, tail]));
}


/** Re-record the sidecar's byte identity: only the asset block moved, so the hash is re-recorded. */
function rerecordProvenance(glbPath: string): void {
  const sidecar = glbPath.replace(/\.glb$/u, ".provenance.json");
  if (!existsSync(sidecar)) return;
  const bytes = readFileSync(glbPath);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const text = readFileSync(sidecar, "utf8");
  const record = JSON.parse(text) as Record<string, unknown>;
  const fields: Record<string, unknown> = { outputSha256: sha, outputBytes: bytes.byteLength };
  // Equipment sidecars pin the same identity under legacy `sha256`/`bytes` keys.
  if (typeof record["sha256"] === "string") fields["sha256"] = sha;
  if (typeof record["bytes"] === "number") fields["bytes"] = bytes.byteLength;
  fields["licenceNoticeWrittenAt"] = new Date().toISOString();
  fields["licenceNoticeNote"] =
    "asset.copyright written by tools/openclinxr/evidence/licence/write-shipped-licence-notice.ts from the "
    + "components actually present in this file. Geometry, materials and animations are unchanged; only the "
    + "glTF asset block moved, which is why outputSha256 and outputBytes are re-recorded here.";
  writeFileSync(sidecar, setTopLevelFields(text, fields), "utf8");
}

/** Set top-level scalar fields in the sidecar's own text, keeping its serializer's formatting. */
export function setTopLevelFields(text: string, fields: Record<string, unknown>): string {
  const indent = /^\{\n( +)"/u.exec(text)?.[1] ?? "  ";
  let out = text;
  for (const [key, value] of Object.entries(fields)) {
    const line = new RegExp(`^${indent}"${key}": [^\\n]*?(,?)$`, "mu");
    if (line.test(out)) {
      out = out.replace(line, (_all, comma: string) => `${indent}"${key}": ${JSON.stringify(value)}${comma}`);
    } else {
      out = out.replace(/\n\}\s*$/u, `,\n${indent}"${key}": ${JSON.stringify(value)}\n}\n`);
    }
  }
  return out;
}

/**
 * The licence notice for a shipped medical-equipment GLB, DERIVED from its own sidecar rather
 * than pasted: the `licenseChain.attribution` string the download-time record carries (title,
 * author and licence verbatim from the repo's own record), plus a pointer at this page's anchor
 * for the file. A sidecar that requires no attribution (CC0, first-party, generated) yields
 * `undefined`, so a no-obligation fixture carries no notice rather than a decorative one.
 * A GLB with no sidecar yields `undefined`: without a record there is nothing to derive from,
 * and inventing a credit is worse than leaving the gap listed.
 */
function equipmentCopyrightFor(bodyId: string, sidecarPath: string): string | undefined {
  if (!existsSync(sidecarPath)) return undefined;
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(readFileSync(sidecarPath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const chain = record["licenseChain"] as Record<string, unknown> | undefined;
  const attribution =
    typeof chain?.["attribution"] === "string" ? (chain["attribution"] as string).trim() : "";
  if (chain?.["attributionRequired"] !== true || attribution.length === 0) return undefined;
  return `Contains ${attribution}. Notices: ${NOTICES_BASE_URL}#${bodyId}`;
}

function main(): void {
  const check = process.argv.includes("--check");
  const wrong: string[] = [];
  let written = 0;
  let owedNothing = 0;

  const bodies = [HUMANOIDS, CANDIDATES].flatMap((dir) =>
    readdirSync(dir).filter((name) => name.endsWith(".glb")).sort().map((name) => path.join(dir, name)));
  for (const full of bodies) {
    const file = path.relative(path.join(REPO_ROOT, "apps/ui-xr/public"), full);
    const glb = readGlb(full);
    const meshNames = ((glb.json["meshes"] as { name?: string }[] | undefined) ?? []).map(
      (mesh) => mesh.name ?? "",
    );
    const expected = deriveCopyrightNotice({ meshNames, bodyId: bodyIdFromAssetPath(file) });
    const asset = { ...((glb.json["asset"] as Record<string, unknown> | undefined) ?? {}) };
    const actual = asset["copyright"];

    if (expected === undefined) {
      owedNothing += 1;
      // A body that owes nothing must carry nothing: a stale notice is a claim about a component
      // that is no longer in the file.
      if (actual === undefined) continue;
      if (check) { wrong.push(`${file}: owes no attribution but carries "${String(actual)}"`); continue; }
      delete asset["copyright"];
    } else {
      if (actual === expected) continue;
      if (check) { wrong.push(`${file}: expected "${expected}", found ${JSON.stringify(actual)}`); continue; }
      asset["copyright"] = expected;
    }
    writeGlb(full, glb, { ...glb.json, asset });
    rerecordProvenance(full);
    written += 1;
    process.stdout.write(`  wrote ${file}\n`);
  }

  if (check && wrong.length > 0) {
    process.stdout.write(`shipped licence notice: ${wrong.length} file(s) wrong\n`);
    for (const line of wrong) process.stdout.write(`  - ${line}\n`);
    process.exitCode = 1;
    return;
  }

  if (existsSync(EQUIPMENT)) {
    for (const file of readdirSync(EQUIPMENT).filter((name) => name.endsWith(".glb")).sort()) {
      const full = path.join(EQUIPMENT, file);
      const bodyId = bodyIdFromAssetPath(file);
      const glb = readGlb(full);
      const expected = equipmentCopyrightFor(bodyId, full.replace(/\.glb$/u, ".provenance.json"));
      const asset = { ...((glb.json["asset"] as Record<string, unknown> | undefined) ?? {}) };
      const actual = asset["copyright"];

      if (expected === undefined) {
        // No sidecar or no attribution obligation: only a stale notice is a defect.
        if (actual === undefined) {
          owedNothing += 1;
          continue;
        }
        if (check) {
          wrong.push(`medical-equipment/${file}: owes no attribution but carries "${String(actual)}"`);
          continue;
        }
        delete asset["copyright"];
      } else {
        if (actual === expected) continue;
        if (check) {
          wrong.push(`medical-equipment/${file}: expected "${expected}", found ${JSON.stringify(actual)}`);
          continue;
        }
        asset["copyright"] = expected;
      }
      writeGlb(full, glb, { ...glb.json, asset });
      rerecordProvenance(full);
      written += 1;
      process.stdout.write(`  wrote medical-equipment/${file}\n`);
    }
  }

  if (check && wrong.length > 0) {
    process.stdout.write(`shipped licence notice: ${wrong.length} file(s) wrong\n`);
    for (const line of wrong) process.stdout.write(`  - ${line}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    check
      ? "shipped licence notice: every shipped humanoid and equipment file carries the notice its components oblige.\n"
      : `shipped licence notice: ${written} written, ${owedNothing} owe nothing.\n`,
  );
}

if (process.argv[1]?.endsWith("write-shipped-licence-notice.ts")) main();
