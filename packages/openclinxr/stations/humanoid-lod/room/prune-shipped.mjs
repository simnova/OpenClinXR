// Removes what no material uses from a shipped person, and records it in the provenance sidecar.
// A stage that swaps a texture leaves the old image in the file, and the app downloads the full
// file for a person close to the learner. lod:rebuild runs this before it builds the tiers.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { glbFromBytes, pruneUnusedResources, serialize, verifyRepack } from "@station-humanoid-lod-lib/glb";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Sets top-level fields in the sidecar's text; the sidecars have mixed layouts, so writing them anew would change every line. */
function withRecord(text, fields) {
  let out = text;
  for (const [key, value] of Object.entries(fields)) {
    const old = JSON.parse(out)[key];
    const wanted = JSON.stringify({ ...JSON.parse(out), [key]: value });
    const line = `"${key}": ${JSON.stringify(value, null, 2).replaceAll("\n", "\n  ")}`;
    const candidates = [];
    if (old === undefined) candidates.push(out.replace(/\s*\}\s*$/u, () => `,\n  ${line}\n}\n`));
    // An earlier step in the file can carry the same field and value; only the top-level one gives the wanted record.
    else for (let at = out.indexOf(`"${key}"`); at >= 0; at = out.indexOf(`"${key}"`, at + 1)) {
      const rest = out.slice(at).replace(/^"[^"]+"\s*:\s*(?:"[^"]*"|\d+)/u, () => line);
      candidates.push(out.slice(0, at) + rest);
    }
    const match = candidates.find((candidate) => sameRecord(candidate, wanted));
    if (match === undefined) throw new Error(`could not set ${key} in the provenance sidecar`);
    out = match;
  }
  return out;
}

function sameRecord(text, wanted) {
  try {
    return JSON.stringify(JSON.parse(text)) === wanted;
  } catch {
    return false;
  }
}

/** Returns the removed images; writes nothing when every image is used. The smaller copies already leave unused images out, so the catalog only gets the new full file. */
export function pruneShipped(humanoids, stem) {
  const glbPath = join(humanoids, `${stem}.glb`);
  const sidecarPath = join(humanoids, `${stem}.provenance.json`);
  const catalogPath = join(humanoids, "lod", stem, "manifest.json");
  const before = readFileSync(glbPath);
  const source = glbFromBytes(before);
  const doc = structuredClone(source.doc);
  const { replacements, sourceViewIds, prunedImages } = pruneUnusedResources(source, doc, new Map());
  if (!prunedImages.length) return [];
  const after = serialize(source, doc, replacements, sourceViewIds);
  verifyRepack(source, glbFromBytes(after), replacements, sourceViewIds);
  const text = readFileSync(sidecarPath, "utf8");
  const input = sha256(before);
  if (JSON.parse(text).outputSha256 !== input) throw new Error(`${sidecarPath} describes another file; record the new model there first`);
  const recorded = withRecord(text, {
    outputSha256: sha256(after),
    outputBytes: after.length,
    unusedImagesRemoved: { inputSha256: input, images: prunedImages.map(({ name, bytes }) => ({ name, bytes })) },
  });
  // A checkout may share the old file with the asset store, so replace the file and never write into it.
  writeFileSync(`${glbPath}.new`, after);
  renameSync(`${glbPath}.new`, glbPath);
  writeFileSync(sidecarPath, recorded);
  if (existsSync(catalogPath)) {
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
    for (const entry of [catalog.source, catalog.tiers.full]) Object.assign(entry, { bytes: after.length, sha256: sha256(after) });
    writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
  }
  return prunedImages;
}
