/**
 * Live UI-XR body-LOD visual and frame-time gate capture.
 *
 * The tool deliberately reads the tier back from the running page and refuses a
 * screenshot or timing sample unless the catalog-backed tier matches the request.
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import {
  type PortlessDevServer,
  spawnPortlessDevServer,
  stopPortlessDevServer,
} from "./lib/portless-server.js";
import { type Browser, type BrowserContext, chromium, type Page } from "./lib/slotted-playwright.js";
import {
  buildRoomCaptureUrl,
  waitForHumanoidAssetsLoaded,
  waitForStaticScenarioBundle,
} from "./ui-xr-environment-room-capture.js";

type Tier = 0 | 1 | 2;
type CaptureRequest = { distance: number; tier: Tier };
type BodyLodReadback = { stem: string; tier: Tier; distanceM: number; catalog: boolean };
type PixelDiff = {
  width: number;
  height: number;
  meanAbsoluteRgbDiff: number;
  percentPixelsOver8Of255: number;
  comparison: "centered-common-intersection";
};

type CliOptions = {
  scenarioId: string;
  actorId: string;
  requests: CaptureRequest[];
  width: number;
  height: number;
  deviceScaleFactor: number;
  outDir: string;
  baseUrl?: string;
};

type RawPng = { width: number; height: number; channels: 3 | 4; data: Uint8Array };

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_SCENARIO_ID = "ed_chest_pain_priority_v1";
const DEFAULT_ACTOR_ID = "spouse_anna_hayes_v1";
const DEFAULT_REQUESTS: CaptureRequest[] = [
  { distance: 1, tier: 0 },
  ...[2.7, 3, 3.3].flatMap((distance) => [{ distance, tier: 0 as const }, { distance, tier: 1 as const }]),
  ...[6.3, 7, 7.7].flatMap((distance) => [{ distance, tier: 1 as const }, { distance, tier: 2 as const }]),
];

function parseTier(value: string): Tier {
  const parsed = Number(value);
  if (parsed !== 0 && parsed !== 1 && parsed !== 2) throw new Error(`invalid tier ${value}; expected 0, 1, or 2`);
  return parsed as Tier;
}

function parsePositive(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`invalid ${label}: ${value}`);
  return parsed;
}

function parseCsvNumbers(value: string, label: string): number[] {
  const values = value.split(",").map((entry) => parsePositive(entry.trim(), label));
  if (values.length === 0) throw new Error(`${label} list is empty`);
  return values;
}

function parseArgs(args: string[]): CliOptions {
  let scenarioId = DEFAULT_SCENARIO_ID;
  let actorId = DEFAULT_ACTOR_ID;
  let width = 1920;
  let height = 1080;
  let deviceScaleFactor = 1;
  let outDir = path.join(REPO_ROOT, ".openclinxr/evidence/body-lod-gate/latest");
  let baseUrl: string | undefined;
  let distances: number[] | undefined;
  let tiers: Tier[] | undefined;
  const explicitRequests: CaptureRequest[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = (): string => {
      const value = args[i + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      i += 1;
      return value;
    };
    if (arg === "--scenario-id" || arg === "--scenario") scenarioId = next();
    else if (arg === "--actor-id" || arg === "--actor") actorId = next();
    else if (arg === "--out" || arg === "--output-dir") outDir = path.resolve(next());
    else if (arg === "--base-url") baseUrl = next();
    else if (arg === "--device-scale-factor") deviceScaleFactor = parsePositive(next(), "device scale factor");
    else if (arg === "--viewport") {
      const match = /^(\d+)x(\d+)$/u.exec(next());
      if (!match) throw new Error("--viewport must be WIDTHxHEIGHT");
      width = parsePositive(match[1] ?? "", "viewport width");
      height = parsePositive(match[2] ?? "", "viewport height");
    } else if (arg === "--distances") distances = parseCsvNumbers(next(), "distance");
    else if (arg === "--tiers") tiers = next().split(",").map((entry) => parseTier(entry.trim()));
    else if (arg === "--pair") {
      const match = /^([^:]+):([012])$/u.exec(next());
      if (!match) throw new Error("--pair must be DISTANCE:TIER");
      explicitRequests.push({
        distance: parsePositive(match[1] ?? "", "distance"),
        tier: parseTier(match[2] ?? ""),
      });
    } else if (arg === "--help") {
      process.stdout.write(
        "body-lod-gate-capture [--scenario-id ID] [--actor-id ID] [--out DIR] "
        + "[--viewport 1920x1080] [--device-scale-factor 1] "
        + "[--distances 2.7,3,3.3 --tiers 0,1] [--pair DISTANCE:TIER] [--base-url URL]\n",
      );
      process.exit(0);
    } else throw new Error(`unknown argument: ${String(arg)}`);
  }

  if ((distances === undefined) !== (tiers === undefined)) {
    throw new Error("--distances and --tiers must be supplied together");
  }
  const cartesian = distances && tiers ? distances.flatMap((distance) => tiers.map((tier) => ({ distance, tier }))) : [];
  const requests = [...explicitRequests, ...cartesian];
  return {
    scenarioId,
    actorId,
    requests: requests.length > 0 ? requests : DEFAULT_REQUESTS,
    width,
    height,
    deviceScaleFactor,
    outDir,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function captureUrl(baseUrl: string, scenarioId: string, tier: Tier, deterministicCapture: boolean): string {
  const url = new URL(buildRoomCaptureUrl(baseUrl, scenarioId, "scene-overview"));
  url.searchParams.set("openclinxrBodyLodForceTier", String(tier));
  if (deterministicCapture) url.searchParams.set("openclinxrDeterministicCapture", "1");
  return url.href;
}

async function waitForRequestedTier(page: Page, scenarioId: string, actorId: string, tier: Tier): Promise<BodyLodReadback> {
  await waitForStaticScenarioBundle(page, scenarioId, 180_000);
  await waitForHumanoidAssetsLoaded(page, 180_000);
  try {
    await page.waitForFunction(
      ([id, requested]) => {
        const scope = globalThis as unknown as {
          __openClinXrBodyLod?: Record<string, BodyLodReadback>;
        };
        const reading = scope.__openClinXrBodyLod?.[id as string];
        return reading?.catalog === true && reading.tier === requested;
      },
      [actorId, tier] as const,
      { timeout: 180_000 },
    );
  } catch (error) {
    const actual = await page.evaluate((id) => {
      const scope = globalThis as unknown as { __openClinXrBodyLod?: Record<string, BodyLodReadback> };
      return scope.__openClinXrBodyLod?.[id] ?? null;
    }, actorId).catch(() => null);
    throw new Error(
      `body-LOD tier wait failed for ${actorId}: requested=${tier} actual=${JSON.stringify(actual)}`,
      { cause: error },
    );
  }
  const reading = await page.evaluate((id) => {
    const scope = globalThis as unknown as { __openClinXrBodyLod?: Record<string, BodyLodReadback> };
    return scope.__openClinXrBodyLod?.[id] ?? null;
  }, actorId);
  if (reading?.catalog !== true || reading.tier !== tier) {
    throw new Error(`invalid body-LOD readback for ${actorId}: requested=${tier} actual=${JSON.stringify(reading)}`);
  }
  return reading;
}

type CameraPlacement = {
  cameraPosition: [number, number, number];
  headPosition: [number, number, number];
  headBox: { x: number; y: number; width: number; height: number };
  headBoxMethod: string;
  hiddenNonSubjectMeshes: number;
};

async function installHeadCamera(page: Page, actorId: string, distance: number): Promise<CameraPlacement> {
  const script = `(() => {
    const actorId = ${JSON.stringify(actorId)};
    const requestedDistance = ${JSON.stringify(distance)};
    const win = globalThis;
    const scene = win.__openClinXrDebugScene;
    if (!scene || typeof scene.traverse !== "function") throw new Error("window.__openClinXrDebugScene is missing");
    let runtimeCamera = null;
    scene.traverse(function (object) {
      if (!runtimeCamera && (object.isPerspectiveCamera === true || object.type === "PerspectiveCamera")) runtimeCamera = object;
    });
    if (!runtimeCamera) throw new Error("runtime PerspectiveCamera is missing");
    const candidates = [];
    scene.traverse(function (object) {
      if (object.userData && object.userData.openClinXrActorId === actorId) candidates.push(object);
    });
    let actorRoot = null, head = null;
    for (let i = 0; i < candidates.length && !head; i += 1) {
      let found = null;
      candidates[i].traverse(function (object) {
        if (!found && /^head$/i.test(object.name || "")) found = object;
      });
      if (found) { actorRoot = candidates[i]; head = found; }
    }
    if (!actorRoot || !head) throw new Error("actor root or Head bone missing for " + actorId);
    // D3 isolate the subject: hide every mesh outside the actor (walls occlude a camera placed
    // 3-8 m out of a small bay). Lights, renderer and tone mapping stay the runtime's.
    const actorMeshes = new Set();
    actorRoot.traverse(function (object) { actorMeshes.add(object); });
    let hiddenMeshes = 0;
    scene.traverse(function (object) {
      if ((object.isMesh || object.isPoints || object.isLine || object.isSprite) && !actorMeshes.has(object) && object.visible) {
        object.visible = false;
        hiddenMeshes += 1;
      }
    });
    scene.updateMatrixWorld(true);
    const Vector = runtimeCamera.position.constructor;
    const headWorld = head.getWorldPosition(new Vector());
    const facing = head.getWorldDirection(new Vector());
    facing.y = 0;
    if (facing.lengthSq() < 1e-8) facing.set(0, 0, 1);
    facing.normalize();
    const Camera = runtimeCamera.constructor;
    const hold = new Camera(runtimeCamera.fov, runtimeCamera.aspect, runtimeCamera.near, runtimeCamera.far);
    hold.position.copy(headWorld).addScaledVector(facing, requestedDistance);
    hold.position.y = headWorld.y;
    hold.lookAt(headWorld);
    hold.updateProjectionMatrix();
    hold.updateMatrixWorld(true);
    win.__openClinXrDebugHoldCamera = hold;

    const rootWorld = actorRoot.getWorldPosition(new Vector());
    const estimatedHeight = Math.max(1.2, Math.abs(headWorld.y - rootWorld.y) / 0.88);
    const radius = Math.min(0.24, Math.max(0.13, estimatedHeight * 0.105));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const canvas = document.querySelector("#station-canvas") || document.querySelector("canvas");
    if (!canvas) throw new Error("station canvas is missing");
    const rect = canvas.getBoundingClientRect();
    for (const dx of [-radius, radius]) for (const dy of [-radius * 1.18, radius * 1.18]) for (const dz of [-radius, radius]) {
      const projected = new Vector(headWorld.x + dx, headWorld.y + dy, headWorld.z + dz).project(hold);
      const px = rect.left + (projected.x + 1) * 0.5 * rect.width;
      const py = rect.top + (1 - projected.y) * 0.5 * rect.height;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    }
    const rawSide = Math.ceil(Math.max(maxX - minX, maxY - minY));
    const side = Math.max(2, Math.min(rawSide, Math.floor(Math.min(innerWidth, innerHeight))));
    const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
    const x = Math.max(0, Math.min(Math.floor(centerX - side / 2), innerWidth - side));
    const y = Math.max(0, Math.min(Math.floor(centerY - side / 2), innerHeight - side));
    return {
      cameraPosition: [hold.position.x, hold.position.y, hold.position.z],
      headPosition: [headWorld.x, headWorld.y, headWorld.z],
      headBox: { x, y, width: side, height: side },
      headBoxMethod: "projected-head-centered-world-box-from-live-Head-bone",
      hiddenNonSubjectMeshes: hiddenMeshes
    };
  })()`;
  return page.evaluate(script) as Promise<CameraPlacement>;
}

async function releaseHoldCamera(page: Page): Promise<void> {
  await page.evaluate(`(() => { globalThis.__openClinXrDebugHoldCamera = null; })()`);
}

async function newReadyPage(
  context: BrowserContext,
  baseUrl: string,
  options: CliOptions,
  tier: Tier,
  deterministicCapture = true,
): Promise<{ page: Page; readback: BodyLodReadback }> {
  const page = await context.newPage();
  // The runtime fetches catalogs only for stems in lod/index.json; serve every staged catalog directory.
  const lodDir = fileURLToPath(new URL("../../../apps/ui-xr/public/generated-humanoids/lod/", import.meta.url));
  const stems = (await readdir(lodDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  await page.route("**/generated-humanoids/lod/index.json", (route) => route.fulfill({ json: { stems } }));
  const url = captureUrl(baseUrl, options.scenarioId, tier, deterministicCapture);
  await page.goto(url, { waitUntil: "load", timeout: 180_000 });
  const readback = await waitForRequestedTier(page, options.scenarioId, options.actorId, tier);
  await page.waitForTimeout(1500);
  return { page, readback };
}

function distanceLabel(distance: number): string {
  return Number.isInteger(distance) ? distance.toFixed(1) : String(distance);
}

function paeth(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft;
  const dl = Math.abs(estimate - left), du = Math.abs(estimate - up), dul = Math.abs(estimate - upperLeft);
  return dl <= du && dl <= dul ? left : du <= dul ? up : upperLeft;
}

/** Decode Playwright's non-interlaced 8-bit RGB/RGBA screenshots without adding an image dependency. */
function decodePng(bytes: Uint8Array): RawPng {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.from(bytes.subarray(0, 8)).equals(signature)) throw new Error("not a PNG");
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat: Buffer[] = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = Buffer.from(bytes.buffer, bytes.byteOffset + offset, 4).readUInt32BE(0);
    const type = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString("ascii");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      const view = Buffer.from(data);
      width = view.readUInt32BE(0); height = view.readUInt32BE(4);
      bitDepth = view[8] ?? 0; colorType = view[9] ?? 0; interlace = view[12] ?? 0;
    } else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "IEND") break;
    offset += length + 12;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
    throw new Error(`unsupported PNG format depth=${bitDepth} color=${colorType} interlace=${interlace}`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const inflated = inflateSync(Buffer.concat(idat));
  const output = new Uint8Array(stride * height);
  let inputOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inputOffset++] ?? -1;
    for (let x = 0; x < stride; x += 1) {
      const encoded = inflated[inputOffset++] ?? 0;
      const left = x >= channels ? (output[y * stride + x - channels] ?? 0) : 0;
      const up = y > 0 ? (output[(y - 1) * stride + x] ?? 0) : 0;
      const upperLeft = y > 0 && x >= channels ? (output[(y - 1) * stride + x - channels] ?? 0) : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up
        : filter === 3 ? Math.floor((left + up) / 2) : filter === 4 ? paeth(left, up, upperLeft)
          : (() => { throw new Error(`unsupported PNG filter ${filter}`); })();
      output[y * stride + x] = (encoded + predictor) & 0xff;
    }
  }
  return { width, height, channels, data: output };
}

function diffPng(left: RawPng, right: RawPng): PixelDiff {
  const width = Math.min(left.width, right.width);
  const height = Math.min(left.height, right.height);
  const leftX = Math.floor((left.width - width) / 2), rightX = Math.floor((right.width - width) / 2);
  const leftY = Math.floor((left.height - height) / 2), rightY = Math.floor((right.height - height) / 2);
  let absoluteSum = 0, overThreshold = 0;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const li = ((y + leftY) * left.width + x + leftX) * left.channels;
    const ri = ((y + rightY) * right.width + x + rightX) * right.channels;
    let maxChannel = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs((left.data[li + channel] ?? 0) - (right.data[ri + channel] ?? 0));
      absoluteSum += delta;
      maxChannel = Math.max(maxChannel, delta);
    }
    if (maxChannel > 8) overThreshold += 1;
  }
  return {
    width,
    height,
    meanAbsoluteRgbDiff: absoluteSum / (width * height * 3 * 255),
    percentPixelsOver8Of255: (overThreshold / (width * height)) * 100,
    comparison: "centered-common-intersection",
  };
}

async function diffFiles(left: string, right: string): Promise<PixelDiff> {
  return diffPng(decodePng(await readFile(left)), decodePng(await readFile(right)));
}

async function measureFrameStats(page: Page): Promise<{
  durationMs: number;
  sampleCount: number;
  medianFrameDeltaMs: number;
  p95FrameDeltaMs: number;
  longFrameRatio: number;
  longFrameThresholdMs: number;
  runtimeFieldStart: unknown;
  runtimeFieldEnd: unknown;
}> {
  return page.evaluate(`(() => new Promise((resolve) => {
    const durationMs = 10000;
    const runtimeFieldStart = globalThis.__openClinXrFrameStats ? JSON.parse(JSON.stringify(globalThis.__openClinXrFrameStats)) : null;
    const deltas = [];
    const startedAt = performance.now();
    let previous = null;
    function sample(now) {
      if (previous !== null) deltas.push(now - previous);
      previous = now;
      if (now - startedAt < durationMs) { requestAnimationFrame(sample); return; }
      const sorted = deltas.slice().sort((a, b) => a - b);
      const median = sorted.length % 2 === 0
        ? (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
        : sorted[Math.floor(sorted.length / 2)];
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
      const longCount = sorted.filter((delta) => delta > 33).length;
      resolve({
        durationMs: now - startedAt,
        sampleCount: sorted.length,
        medianFrameDeltaMs: median,
        p95FrameDeltaMs: p95,
        longFrameRatio: longCount / sorted.length,
        longFrameThresholdMs: 33,
        runtimeFieldStart,
        runtimeFieldEnd: globalThis.__openClinXrFrameStats ? JSON.parse(JSON.stringify(globalThis.__openClinXrFrameStats)) : null
      });
    }
    requestAnimationFrame(sample);
  }))()`);
}

async function run(options: CliOptions): Promise<void> {
  await mkdir(options.outDir, { recursive: true });
  let server: PortlessDevServer | undefined;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  try {
    const baseUrl = options.baseUrl ?? (await (async () => {
      server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", readyTimeoutMs: 180_000 });
      return server.url;
    })());
    browser = await chromium.launch({ headless: true, args: process.platform === "darwin" ? ["--use-angle=metal"] : [] });
    context = await browser.newContext({
      viewport: { width: options.width, height: options.height },
      deviceScaleFactor: options.deviceScaleFactor,
    });

    const captures: Array<{
      distance: number;
      tier: Tier;
      file: string;
      headCropFile: string;
      readback: BodyLodReadback;
      camera: CameraPlacement;
    }> = [];
    for (const request of options.requests) {
      process.stdout.write(`body-lod-gate: capture distance=${request.distance} tier=${request.tier}\n`);
      const { page } = await newReadyPage(context, baseUrl, options, request.tier);
      try {
        const camera = await installHeadCamera(page, options.actorId, request.distance);
        await page.waitForTimeout(2000);
        const readback = await waitForRequestedTier(page, options.scenarioId, options.actorId, request.tier);
        const stem = `d${distanceLabel(request.distance)}-t${request.tier}`;
        const file = `${stem}.png`, headCropFile = `${stem}-head.png`;
        await page.screenshot({ path: path.join(options.outDir, file), fullPage: false });
        await page.screenshot({ path: path.join(options.outDir, headCropFile), clip: camera.headBox });
        captures.push({ distance: request.distance, tier: request.tier, file, headCropFile, readback, camera });
      } finally {
        await releaseHoldCamera(page).catch(() => undefined);
        await page.close().catch(() => undefined);
      }
    }

    const frameStats: Record<string, unknown> = {};
    const requestedTiers = [...new Set(options.requests.map((request) => request.tier))].sort();
    for (const tier of requestedTiers) {
      process.stdout.write(`body-lod-gate: 10s frame sample tier=${tier}\n`);
      // Performance evidence must use real wall-clock deltas, not the deterministic
      // screenshot clock's fixed 1/60 simulation step.
      const { page, readback } = await newReadyPage(context, baseUrl, options, tier, false);
      try {
        await releaseHoldCamera(page);
        frameStats[String(tier)] = { tier, readback, ...(await measureFrameStats(page)) };
      } finally {
        await page.close().catch(() => undefined);
      }
    }

    const pairs = [];
    const distances = [...new Set(captures.map((capture) => capture.distance))].sort((a, b) => a - b);
    for (const distance of distances) {
      const atDistance = captures.filter((capture) => capture.distance === distance).sort((a, b) => a.tier - b.tier);
      for (let i = 0; i + 1 < atDistance.length; i += 1) {
        const left = atDistance[i], right = atDistance[i + 1];
        if (!left || !right) continue;
        if (right.tier - left.tier !== 1) continue;
        pairs.push({
          distance,
          tiers: [left.tier, right.tier],
          fullFrame: await diffFiles(path.join(options.outDir, left.file), path.join(options.outDir, right.file)),
          headCrop: await diffFiles(path.join(options.outDir, left.headCropFile), path.join(options.outDir, right.headCropFile)),
        });
      }
    }

    const catalogPath = path.join(
      REPO_ROOT,
      "apps/ui-xr/public/generated-humanoids/lod/mpfb-family-partner-adult/manifest.json",
    );
    const catalog = JSON.parse(await readFile(catalogPath, "utf8")) as {
      tiers: Record<"full" | "approach" | "room", { triangles: number }>;
    };
    const gate = {
      schemaVersion: "openclinxr.body-lod-gate.v1",
      generatedAt: new Date().toISOString(),
      scenarioId: options.scenarioId,
      actorId: options.actorId,
      viewport: { width: options.width, height: options.height, deviceScaleFactor: options.deviceScaleFactor },
      captureClock: {
        deterministicCaptureParam: true,
        proceduralTimeFrozen: true,
        fullAnimationPoseFrozen: false,
        frameStatsDeterministicCaptureParam: false,
        note: "Screenshots use openclinxrDeterministicCapture=1, which pins procedural time to t=0. Scene-overview has no full animation-pose freeze flag; GLTF mixer updates can still advance by a fixed 1/60 step per rendered frame. Frame stats use wall-clock mode.",
      },
      tierTriangles: {
        "0": { catalogTier: "full", triangles: catalog.tiers.full.triangles },
        "1": { catalogTier: "approach", triangles: catalog.tiers.approach.triangles },
        "2": { catalogTier: "room", triangles: catalog.tiers.room.triangles },
      },
      diffDefinition: {
        meanAbsoluteRgbDiff: "mean absolute difference over RGB channels divided by 255",
        percentPixelsOver8Of255: "percentage of pixels where max absolute RGB-channel difference is greater than 8",
        differingCropSizes: "centered common intersection at native pixels; no resampling",
      },
      captures,
      pairs,
      frameStats: {
        source: "10-second requestAnimationFrame delta sample, with window.__openClinXrFrameStats snapshots retained",
        tiers: frameStats,
      },
      notEvidenceFor: ["quest_readiness", "clinical_validity", "scoring_validity", "production_readiness"],
    };
    await writeFile(path.join(options.outDir, "gate.json"), `${JSON.stringify(gate, null, 2)}\n`, "utf8");
    process.stdout.write(`body-lod-gate: wrote ${path.join(options.outDir, "gate.json")}\n`);
  } finally {
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    if (server) await stopPortlessDevServer(server.proc).catch(() => undefined);
  }
}

const directRun = typeof process.argv[1] === "string"
  && /body-lod-gate-capture\.(?:ts|js)$/u.test(process.argv[1]);

if (directRun) {
  run(parseArgs(process.argv.slice(2))).catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  });
}

export { decodePng, diffPng, parseArgs, run };
