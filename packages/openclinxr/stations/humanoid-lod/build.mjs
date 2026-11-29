#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const station = dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);
const usage = `Build an OpenClinXR humanoid LOD catalog from a standalone glTF 2.0 binary.

  pnpm --filter @openclinxr/station-humanoid-lod build:asset \\
    --source <actor.glb> --out <new-directory> [--profile w2|tara|<profile.json>]

Anatomy-free builds preserve geometry and generate texture-only tiers.
The native GLB is preserved byte for byte in every catalog.`;

async function json(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function fileDigest(file) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  return { bytes: (await stat(file)).size, sha256: hash.digest("hex") };
}

async function readSource(path) {
  const file = await open(path, "r");
  try {
    const status = await file.stat();
    const header = Buffer.alloc(20);
    const read = await file.read(header, 0, header.length, 0);
    if (!status.isFile() || read.bytesRead !== header.length || header.toString("ascii", 0, 4) !== "glTF" ||
      header.readUInt32LE(4) !== 2 || header.readUInt32LE(8) !== status.size ||
      header.toString("ascii", 16, 20) !== "JSON") {
      throw new Error("Expected a valid standalone glTF 2.0 binary");
    }
    const length = header.readUInt32LE(12);
    if (length < 2 || length > status.size - header.length || length > 64 * 1024 * 1024) {
      throw new Error("Invalid glTF document length");
    }
    const bytes = Buffer.alloc(length);
    const chunk = await file.read(bytes, 0, length, header.length);
    if (chunk.bytesRead !== bytes.length) throw new Error("Truncated glTF document");
    const document = JSON.parse(bytes.toString("utf8"));
    if (document.asset?.version !== "2.0" || !document.meshes?.length ||
      document.buffers?.some(({ uri }) => uri !== undefined) ||
      document.images?.some(({ uri }) => uri !== undefined)) {
      throw new Error("Expected a glTF 2.0 mesh asset with embedded buffers and images");
    }
    return document;
  } finally {
    await file.close();
  }
}

const regionId = /^[a-z][a-z0-9-]{0,63}$/;
async function effectiveProfile(profile, document) {
  if (!profile) return { name: null, settings: { regions: [], tiers: {
    room: { textureMax: 512, retainRatio: 1, errorLimit: .001 },
    approach: { textureMax: 2048, retainRatio: 1, errorLimit: .001 },
  } } };
  const isFile = profile.endsWith(".json");
  if (!isFile && !regionId.test(profile)) throw new Error("Expected a built-in profile name or a JSON filename");
  const path = isFile ? resolve(profile) : join(station, "asset/profiles", profile + ".json");
  const settings = await json(path);
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Expected an anatomy profile object");
  const regions = settings.regions ?? [];
  if (!Array.isArray(regions) || regions.length > 32) throw new Error("Expected up to 32 anatomy regions");
  const names = new Set();
  for (const region of regions) {
    const { name, min, max, feather, meshNames, materialNames, fullMaterialNames } = region;
    if (typeof name !== "string" || !regionId.test(name) || names.has(name) || !validVec(min) || !validVec(max) ||
      min.some((low, index) => low >= max[index]) ||
      (feather !== undefined && (!validVec(feather) || feather.some((size, index) => size < 0 || size * 2 > max[index] - min[index])))) {
      throw new Error("Invalid or duplicate anatomy region " + String(name));
    }
    for (const selectors of [meshNames, materialNames, fullMaterialNames]) {
      if (selectors !== undefined && (!Array.isArray(selectors) || !selectors.length ||
        selectors.some((selector) => typeof selector !== "string" || !selector) ||
        new Set(selectors).size !== selectors.length)) throw new Error("Invalid target selectors for anatomy region " + name);
    }
    names.add(name);
  }
  const materialNames = new Set((document.materials ?? []).map(({ name }) => name));
  const meshNames = new Set(document.meshes.map(({ name }) => name));
  const unsupported = regions.filter((region) =>
    region.meshNames?.some((name) => !meshNames.has(name)) ||
    region.materialNames?.some((name) => !materialNames.has(name)) ||
    region.fullMaterialNames?.some((name) => !materialNames.has(name)));
  if (unsupported.length) throw new Error("Anatomy profile does not match source targets for " + unsupported.map(({ name }) => name).join(", "));
  return { name: isFile ? basename(path, ".json") : profile, settings: { ...settings, regions } };
}

function validVec(vector) {
  return Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite);
}

async function run(component, args) {
  try {
    const result = await exec(process.execPath, [join(station, component, "build.mjs"), ...args], { maxBuffer: 4 * 1024 * 1024 });
    if (result.stderr.trim()) process.stderr.write(result.stderr);
  } catch (error) {
    const message = error.stderr?.trim() || error.stdout?.trim() || String(error);
    throw new Error(component + " builder failed\n" + message);
  }
}

async function verifiedRecord(path, receipt, extra) {
  const record = await fileDigest(path);
  if (record.bytes !== receipt.bytes || record.sha256 !== receipt.sha256) throw new Error("Artifact digest disagrees with its builder receipt");
  return { ...extra, ...record };
}

async function build(source, output, profileValue) {
  const document = await readSource(source);
  const profile = await effectiveProfile(profileValue, document);
  const sourceRecord = { file: basename(source), ...await fileDigest(source) };
  try {
    await access(output);
    throw new Error("Output directory already exists " + output);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(dirname(output), { recursive: true });
  const pending = await mkdtemp(join(dirname(output), "." + basename(output) + "-build-"));
  try {
    const tiersDir = join(pending, "tiers");
    const regionsDir = join(pending, "regions");
    const profilePath = join(pending, "profile.json");
    await mkdir(tiersDir);
    await mkdir(regionsDir);
    await writeFile(profilePath, JSON.stringify(profile.settings, null, 2) + "\n");
    await run("room", ["--source", source, "--profile", profilePath, "--output", tiersDir]);
    const roomReceiptPath = join(tiersDir, "room-receipt.json");
    const roomReceipt = await json(roomReceiptPath);
    if (sourceRecord.sha256 !== roomReceipt.source.sha256) throw new Error("Room build used a different source actor");
    roomReceipt.source.file = sourceRecord.file;
    await writeFile(roomReceiptPath, JSON.stringify(roomReceipt, null, 2) + "\n");
    const tiers = {};
    for (const id of ["room", "approach"]) {
      const receipt = roomReceipt.tiers[id];
      if (receipt.file !== id + ".glb") throw new Error("Room artifact name disagrees with the station contract");
      tiers[id] = await verifiedRecord(join(tiersDir, receipt.file), receipt, {
        url: "tiers/" + receipt.file, triangles: receipt.triangles, mode: receipt.mode,
      });
    }
    const native = join(tiersDir, "full.glb");
    await copyFile(source, native);
    tiers.full = await verifiedRecord(native, sourceRecord, {
      url: "tiers/full.glb", triangles: roomReceipt.source.triangles, mode: "source",
    });
    const regions = {};
    const unavailableRegions = [];
    const roomSatisfiedRegions = [];
    for (const region of profile.settings.regions) {
      const part = join(regionsDir, "." + region.name + "-build");
      try {
        await run("asset", ["--source", source, "--room", join(tiersDir, "room.glb"),
          "--profile", profilePath, "--region", region.name, "--out", part]);
      } catch (error) {
        process.stderr.write(error.message + "\n");
        unavailableRegions.push({ name: region.name, fallbackTier: "full", reason: "regional-build-unavailable" });
        await rm(part, { recursive: true, force: true });
        continue;
      }
      const receipt = await json(join(part, "receipt.json"));
      if (receipt.room?.sha256 !== tiers.room.sha256 || receipt.source?.sha256 !== sourceRecord.sha256) {
        throw new Error("Regional upgrade was built for a different source or room tier");
      }
      if (receipt.bundle === null) {
        roomSatisfiedRegions.push(region.name);
      } else {
        const binary = join(part, "regional-detail.bin");
        regions[region.name] = await verifiedRecord(binary, receipt.bundle, {
          url: "regions/" + region.name + ".bin", baseTier: "room",
        });
        await rename(binary, join(regionsDir, region.name + ".bin"));
      }
      await rename(join(part, "manifest.json"), join(regionsDir, region.name + ".payload.json"));
      const portable = {
        ...receipt,
        source: { ...receipt.source, path: sourceRecord.file },
        room: { ...receipt.room, path: "tiers/room.glb" },
        bundle: receipt.bundle && { ...receipt.bundle, path: "regions/" + region.name + ".bin" },
      };
      await writeFile(join(regionsDir, region.name + ".receipt.json"), JSON.stringify(portable, null, 2) + "\n");
      await rm(part, { recursive: true, force: true });
    }
    const catalog = {
      schemaVersion: 1,
      source: sourceRecord,
      anatomyProfile: profile.name,
      tiers,
      regions,
      unavailableRegions,
      roomSatisfiedRegions,
      initialTier: "room",
      inspectionFallbackTier: "full",
    };
    await writeFile(join(pending, "manifest.json"), JSON.stringify(catalog, null, 2) + "\n");
    await rename(pending, output);
    console.log(join(output, "manifest.json"));
  } catch (error) {
    await rm(pending, { recursive: true, force: true });
    throw error;
  }
}

const { values } = parseArgs({ options: {
  source: { type: "string" }, out: { type: "string" }, profile: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log(usage);
} else {
  try {
    if (!values.source || !values.out) throw new Error(usage);
    await build(resolve(values.source), resolve(values.out), values.profile);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
