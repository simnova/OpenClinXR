import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

interface Doc { images: { name: string }[]; materials: { extensions: Record<string, { detail: { index: number } }> }[] }
interface GlbPart {
  glbFromBytes(bytes: Buffer): { doc: Doc };
  pruneUnusedResources(glb: { doc: Doc }, doc: Doc, replacements: Map<number, unknown>): { prunedImages: { name?: string }[] };
}
// The station's part is plain ESM without declarations.
const part: string = "@station-humanoid-lod-lib/glb";
const { glbFromBytes, pruneUnusedResources } = (await import(part)) as GlbPart;

// The app downloads the full file for a person close to the learner. Twice a stage that swapped a
// texture left the old image behind, and nobody saw it: the picture is right, the file is larger.
const PEOPLE = join(import.meta.dirname, "../../../../../apps/ui-xr/public/generated-humanoids");
const people = readdirSync(PEOPLE).filter((name) => /^mpfb-.*\.glb$/u.test(name));

function unusedImages(bytes: Buffer): string[] {
  const glb = glbFromBytes(bytes);
  return pruneUnusedResources(glb, structuredClone(glb.doc), new Map()).prunedImages.map(({ name }) => name ?? "unnamed");
}

describe("a shipped person holds only images that are used", () => {
  it("finds the shipped people", () => {
    expect(people.length).toBeGreaterThan(0);
  });

  it.each(people)("%s", (name) => {
    expect(unusedImages(readFileSync(join(PEOPLE, name))), "run pnpm lod:rebuild -- --source-only for this person").toEqual([]);
  });
});

/** A model whose shader extension uses image 1 and nothing uses image 0. */
function modelWithUnusedImage(): Buffer {
  const text = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: 44 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }, { buffer: 0, byteOffset: 4, byteLength: 4 }, { buffer: 0, byteOffset: 8, byteLength: 36 }],
    accessors: [{ bufferView: 2, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    nodes: [{ mesh: 0, skin: 0 }, { name: "hip" }],
    skins: [{ joints: [1] }],
    images: [{ name: "old shirt", mimeType: "image/png", bufferView: 0 }, { name: "pores", mimeType: "image/png", bufferView: 1 }],
    textures: [{ source: 0 }, { source: 1 }],
    materials: [{ name: "skin", extensions: { OPENCLINXR_skin_shade: { detail: { index: 1 } } } }],
  });
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, " "));
  const head = Buffer.alloc(20);
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(72 + json.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.write("JSON", 16, "latin1");
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(44, 0);
  chunk.write("BIN\0", 4, "latin1");
  return Buffer.concat([head, json, chunk, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)]);
}

describe("removing unused images from a shipped person", () => {
  let dir = "";
  let glb = "";
  let sidecar = "";
  let catalog = "";
  let pruneShipped: (humanoids: string, stem: string) => { name: string }[];
  const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
  const model = modelWithUnusedImage();
  // An earlier step recorded the same output, in the same words, before the top-level fields.
  const record = `{\n "steps": [{ "outputSha256": "${sha256(model)}", "outputBytes": ${model.length} }],\n "outputBytes": ${model.length},\n "outputSha256": "${sha256(model)}"\n}\n`;

  beforeEach(async () => {
    ({ pruneShipped } = await import(new URL("../room/prune-shipped.mjs", import.meta.url).href));
    dir = mkdtempSync(join(tmpdir(), "prune-shipped-"));
    glb = join(dir, "person.glb");
    sidecar = join(dir, "person.provenance.json");
    catalog = join(dir, "lod/person/manifest.json");
    mkdirSync(join(dir, "lod/person"), { recursive: true });
    writeFileSync(glb, model);
    writeFileSync(catalog, JSON.stringify({ source: { bytes: 1 }, tiers: { room: { bytes: 2 }, full: { bytes: 1, triangles: 1 } } }));
    writeFileSync(sidecar, record);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps an image only the skin shader uses, and records what went in the file's own layout", () => {
    expect(pruneShipped(dir, "person").map(({ name }) => name)).toEqual(["old shirt"]);
    const after = readFileSync(glb);
    expect(unusedImages(after)).toEqual([]);
    const { doc } = glbFromBytes(after);
    expect(doc.images.map(({ name }) => name)).toEqual(["pores"]);
    expect(doc.materials[0]?.extensions["OPENCLINXR_skin_shade"]?.detail.index).toBe(0);
    const text = readFileSync(sidecar, "utf8");
    expect(text.startsWith(record.split(",\n")[0] ?? "")).toBe(true);
    expect(JSON.parse(text)).toEqual({
      steps: [{ outputSha256: sha256(model), outputBytes: model.length }],
      outputBytes: after.length,
      outputSha256: sha256(after),
      unusedImagesRemoved: { inputSha256: sha256(model), images: [{ name: "old shirt", bytes: 4 }] },
    });
    const file = { bytes: after.length, sha256: sha256(after) };
    expect(JSON.parse(readFileSync(catalog, "utf8"))).toEqual({ source: file, tiers: { room: { bytes: 2 }, full: { ...file, triangles: 1 } } });
  });

  it("works for a person who has no smaller copies", () => {
    rmSync(catalog);
    expect(pruneShipped(dir, "person")).toHaveLength(1);
    expect(existsSync(catalog)).toBe(false);
  });

  it("changes nothing the second time", () => {
    pruneShipped(dir, "person");
    const files = [glb, sidecar].map((file) => readFileSync(file));
    expect(pruneShipped(dir, "person")).toEqual([]);
    expect([glb, sidecar].map((file) => readFileSync(file))).toEqual(files);
  });

  it("refuses a record that describes another file, and leaves the model alone", () => {
    writeFileSync(sidecar, record.replaceAll(sha256(model), "0".repeat(64)));
    expect(() => pruneShipped(dir, "person")).toThrow("describes another file");
    expect(readFileSync(glb)).toEqual(model);
  });
});
