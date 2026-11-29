import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { viewer } from "./viewer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../../..");
const evidence = join(root, ".openclinxr/evidence/humanoid-lod");
const label = process.argv.slice(2).find(arg => arg.startsWith("--run-id="))?.slice("--run-id=".length);
assert.ok(label === undefined || /^[a-z][a-z0-9-]{0,55}$/.test(label), "Invalid verification run label");
const isolated = label ? ["runs", label] : process.argv.includes("--tara-three-shadows") ? ["three-shadow-diagnostic"] : [];
const output = join(evidence, "verification", ...isolated);
const study = join(root, ".openclinxr/evidence/makehuman-meshopt-study");
const sourceAssets = {
  w2: { path: join(study, "station-parity/animation/next-opt/png/png-delivery.glb"),
    sha: "45ba1960e949bb9dd83c6178087c94d7eeced04b462edc6b945070c2a7c058b0" },
  tara: { path: join(study, "transfer-bake/normal-half.glb"),
    sha: "a37d481cc17056fc03ad006c78db0ccce343f3faa0e43ab0ec7f84cfd08e0c0b" },
};
const viewIds = ["front", "oblique"];
const lights = ["studio", "mirrored"];
const ranges = ["3in", "1ft", "3ft", "10ft"];
const deps = process.env.OPENCLINXR_STUDY_DEPENDENCIES ?? (existsSync(join(root, "node_modules")) ? join(root, "node_modules") : resolve(root, "../../../node_modules"));
const require = createRequire(join(deps, "humanoid-lod-verification.cjs"));
const { chromium } = require("playwright");
const esbuild = (await readdir(join(deps, ".pnpm"))).find(name => /^esbuild@/.test(name));
assert.ok(esbuild, "Missing esbuild");
const { build } = require(join(deps, ".pnpm", esbuild, "node_modules/esbuild"));
const bundle = (await build({ entryPoints: [join(here, "browser.ts")], bundle: true, platform: "browser",
  write: false, nodePaths: [deps],
  alias: { "@openclinxr/xr-scene/skin-shade-loader": join(root, "packages", "openclinxr", "xr-scene", "src",
    "skin-shader", "skin-shade-loader.ts") },
})).outputFiles[0].text;

const args = process.argv.slice(2);
const options = new Set(args.filter(x => x.startsWith("--") && !x.startsWith("--run-id=")));
assert.ok([...options].every(x => ["--bundle", "--w2", "--tara", "--control-only", "--tara-three-shadows"].includes(x)));
assert.ok(!(options.has("--w2") && options.has("--tara")));
if (options.has("--bundle")) {
  console.log("Humanoid LOD verification browser bundle ready");
  process.exit(0);
}
const actorIds = options.has("--w2") ? ["w2"] : options.has("--tara") ? ["tara"] : ["w2", "tara"];
const paths = args.filter(x => !x.startsWith("--"));
const controlOnly = options.has("--control-only");
assert.equal(paths.length, controlOnly ? 0 : actorIds.length, "Supply one station manifest per requested actor in order");
const taraThreeShadows = options.has("--tara-three-shadows");
assert.ok(!taraThreeShadows || actorIds.length === 1 && actorIds[0] === "tara");
const sha = buffer => createHash("sha256").update(buffer).digest("hex");
const routes = new Map();
const requestLog = [];

function route(path, mime, buffer, count = true) {
  assert.ok(!routes.has(path), "Duplicate verification route " + path);
  const bytes = buffer.byteLength;
  const hash = sha(buffer);
  routes.set(path, { mime, buffer, count, bytes, sha256: hash });
  return { route: path, bytes, sha256: hash };
}

async function setupRoutes(actor, index) {
  const source = await readFile(sourceAssets[actor].path);
  assert.equal(sha(source), sourceAssets[actor].sha);
  const full = route("/control/" + actor + ".glb", "model/gltf-binary", source);
  if (controlOnly) return { full };
  const manifestPath = resolve(paths[index]);
  const base = dirname(manifestPath);
  const manifestBytes = await readFile(manifestPath);
  const catalog = JSON.parse(manifestBytes.toString());
  const manifest = route("/" + actor + "/manifest.json", "application/json", manifestBytes);
  async function asset(entry, mime) {
    assert.match(entry.url, /^(?:tiers|regions)\/[a-z][a-z0-9-]*\.(?:glb|bin)$/);
    const payload = await readFile(join(base, entry.url));
    const actual = route("/" + actor + "/" + entry.url, mime, payload);
    assert.equal(actual.sha256, entry.sha256);
    assert.equal(actual.bytes, entry.bytes);
    return actual;
  }
  const stationFull = await asset(catalog.tiers.full, "model/gltf-binary");
  assert.equal(stationFull.sha256, full.sha256, actor + " station altered the full-detail control");
  const room = await asset(catalog.tiers.room, "model/gltf-binary");
  const approach = catalog.tiers.approach ? await asset(catalog.tiers.approach, "model/gltf-binary") : null;
  const named = Object.entries(catalog.regions);
  const regionEntry = named.find(([id]) => id === "face") ?? named[0];
  assert.ok(regionEntry, actor + " station output lacks a regional patch");
  const [regionId, patch] = regionEntry;
  assert.equal(patch.baseTier, "room");
  const region = await asset(patch, "application/octet-stream");
  return { full, stationFull, manifest, room, approach, region, regionId, manifestPath: relative(root, manifestPath) };
}

const definitions = Object.fromEntries(await Promise.all(actorIds.map(async (name, index) =>
  [name, await setupRoutes(name, index)])));
route("/", "text/html", Buffer.from('<!doctype html><html lang="en"><meta charset="utf-8"><script src="/verification.js"></script>'), false);
route("/verification.js", "text/javascript", Buffer.from(bundle), false);
await mkdir(output, { recursive: true });
const server = createServer((request, response) => {
  const assets = routes.get(request.url);
  if (assets) {
    if (assets.count) requestLog.push({ path: request.url, bytes: assets.bytes, sha256: assets.sha256 });
    return response.writeHead(200, { "Content-Type": assets.mime, "Content-Length": assets.bytes, "Cache-Control": "no-store" }).end(assets.buffer);
  }
  if (request.url === "/favicon.ico") return response.writeHead(204).end();
  if (/^\/(w2|tara)\/(full|room|regional|approach)-(3in|1ft|3ft|10ft)-(front|oblique)-(studio|mirrored)-(neutral|aa|oo|blink)\.png$/.test(request.url ?? "")) {
    readFile(join(output, request.url.slice(1))).then(file =>
      response.writeHead(200, { "Content-Type": "image/png" }).end(file), () => response.writeHead(404).end());
    return;
  }
  return response.writeHead(404).end();
});
await new Promise((ready, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", ready);
});
const url = "http://127.0.0.1:" + server.address().port;
function summarize(rows, thresholds, baseline = "frameMetrics") {
  const groups = {};
  for (const radius of ranges) {
    const subset = Object.entries(rows).filter(([key]) => key.split("/")[0] === radius);
    if (!subset.length) continue;
    const labels = Object.keys(subset[0][1][baseline]);
    groups[radius] = Object.fromEntries(labels.map(label => {
      function extreme(metric, choose) {
        const eligible = subset.map(([key, row]) => ({ key, value: row[baseline][label][metric] }))
          .filter(row => typeof row.value === "number");
        return eligible.reduce((worst, next) => !worst || choose(next.value, worst.value) ? next : worst, null);
      }
      const meanRgb = extreme("meanRgb", (a,b) => a > b);
      const above8Pct = extreme("above8Pct", (a,b) => a > b);
      const silhouetteIoU = extreme("silhouetteIoU", (a,b) => a < b);
      const pixelsChanged = extreme("changed", (a,b) => a > b);
      return [label, { meanRgb, above8Pct, silhouetteIoU, pixelsChanged,
        pass: Boolean(meanRgb && above8Pct && meanRgb.value <= thresholds.meanRgbMax && above8Pct.value <= thresholds.above8PctMax) }];
    }));
  }
  return groups;
}

let browser;
try {
  browser = await chromium.launch({ headless: true, args: ["--use-gl=angle", "--use-angle=metal"] });
  const results = {
    browserBundleSha256: sha(Buffer.from(bundle)),
    sourceSha256: Object.fromEntries(await Promise.all(["../src/index.ts", "../src/catalog.ts", "../src/upgrade.ts", "browser.ts"]
      .map(async name => [name, sha(await readFile(join(here, name)))]))),
    schema: "openclinxr.humanoid-lod.verification.v1", chromium: browser.version(),
    method: "Pinned per-actor sources; same studio geometry within each actor (W2 casts all three studio shadows; Tara casts only the key per its existing shader fixture); 1024px square raster and 72° vertical FOV. Physical radius from a ray-tested neutral skin point, two yaw angles and two key states. Direct pre-encode RGBA. Error denominator is the reference/candidate alpha>=128 foreground union per bounding box. Close face clips at 3in by design. W2 speech and blink use source clip; Tara samples authored idle with the previously verified tongue rest correction and posed facial and lash cues. No headset or network cadence measurements.",
    actors: {},
  };
  for (const actor of actorIds) {
    const paths = definitions[actor];
    const startLog = requestLog.length;
    const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
    const errors = [];
    try {
      await page.goto(url);
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", event => { if (event.type() === "error") { errors.push(event.text()); console.error(event.text()); } });
      const info = await page.evaluate(({ actor, taraThreeShadows }) => window.setupHumanoidVerification(actor, { taraThreeShadows }),
        { actor, taraThreeShadows });
      assert.match(info.gpu, /Metal/);
      assert.equal(info.three, "184");
      const state = { assets: paths, info, loaded: {}, requests: [], rows: {}, cameras: {}, summary: {} };
      await mkdir(join(output, actor), { recursive: true });
      async function load(arm) {
        const file = paths[arm];
        const detail = await page.evaluate(({ file, arm }) => window.humanoidVerification.load(file.route, file, arm === "full"), { file, arm });
        assert.equal(detail.wire.encoded, file.bytes);
        assert.ok(detail.skinned > 0);
        if (actor === "tara") assert.ok(detail.skinHooks > 0, arm + " lost the application skin shader");
        state.loaded[arm] = detail;
      }
      async function capture(arm, samples) {
        const rows = state.rows[arm] = {};
        for (const radius of samples) for (const view of viewIds) for (const light of lights) {
          const frame = await page.evaluate(({ arm, radius, view, light }) =>
            window.humanoidVerification.capture(arm, radius, view, light), { arm, radius, view, light });
          const key = radius + "/" + view;
          if (arm === "full") state.cameras[key] = { ...frame.camera, roi: frame.roi };
          else assert.deepEqual({ ...frame.camera, roi: frame.roi }, state.cameras[key]);
          assert.ok(Math.abs(frame.camera.distanceM - info.radii[radius]) < 1e-9);
          for (const [key, { png, ...row }] of Object.entries(frame.rows)) {
            assert.ok(row.frameMetrics.foreground.foreground > 0);
            if (arm === "full" || arm === "rollback") assert.equal(row.repeatRgbaChanges, 0, key + " " + arm);
            if (arm !== "full") assert.deepEqual(row.cues, state.rows.full[key].cues, actor + " motion changed " + key);
            if (arm === "regional") assert.deepEqual(row.beauty, state.rows.room[key].beauty, "Region changed geometry draw");
            const filename = actor + "/" + arm + "-" + key.replaceAll("/", "-") + ".png";
            if (arm !== "rollback") await writeFile(join(output, filename), Buffer.from(png.split(",")[1], "base64"));
            rows[key] = { ...row, ...(arm !== "rollback" ? { filename } : {}) };
          }
        }
        state.summary[arm] = summarize(rows, info.thresholds);
        console.log(actor, arm, Object.keys(rows).length);
      }
      await load("full");
      await capture("full", controlOnly ? ["3in", "1ft"] : ranges);
      const neutralCheek = state.rows.full["1ft/front/studio/neutral"].frameMetrics.cheek;
      assert.ok(neutralCheek.foreground > 100 && neutralCheek.clippedRgb / neutralCheek.foreground < .05,
        actor + " reference cheek is outside the expected exposure");
      if (!controlOnly) {
        // The staged sequence begins after the separately named full-control request.
        const stageStart = requestLog.length;
        state.selection = await page.evaluate(({ route, name }) => window.humanoidVerification.catalog(route, name),
          { route: paths.manifest.route, name: paths.regionId });
        assert.equal(state.selection.initial.tier, "room");
        assert.equal(state.selection.initial.asset.sha256, paths.room.sha256);
        assert.equal(state.selection.initial.asset.url, paths.room.route);
        assert.equal(state.selection.face.tier, "room");
        assert.equal(state.selection.face.regional.sha256, paths.region.sha256);
        assert.equal(state.selection.face.regional.url, paths.region.route);
        assert.equal(state.selection.unsupported.tier, "full");
        assert.equal(state.selection.unsupported.usedInspectionFallback, true);
        await load("room");
        await capture("room", ranges);
        assert.deepEqual(requestLog.slice(stageStart).map(x => x.path), [paths.manifest.route, paths.room.route]);
        state.regionApplication = await page.evaluate(({ route, sha256 }) => window.humanoidVerification.apply(route, sha256), paths.region);
        assert.equal(state.regionApplication.transferBytes, paths.region.bytes);
        assert.equal(state.regionApplication.details.bytes, paths.region.bytes);
        await capture("regional", ["3in", "1ft"]);
        state.regionalActivation = summarize(state.rows.regional, info.thresholds, "roomMetrics");
        assert.ok(state.regionalActivation["3in"].face.pixelsChanged.value > 100, actor + " region made no meaningful pixel change");
        assert.deepEqual(requestLog.slice(stageStart).map(x => x.path), [paths.manifest.route, paths.room.route, paths.region.route]);
        await page.evaluate(() => window.humanoidVerification.rollback());
        await capture("rollback", ["3in", "1ft"]);
        if (paths.approach) {
          assert.equal(state.selection.approach.asset.url, paths.approach.route);
          assert.equal(state.selection.approach.asset.sha256, paths.approach.sha256);
          await load("approach");
          await capture("approach", ["3ft", "10ft"]);
        }
        assert.deepEqual(requestLog.slice(stageStart).map(x => x.path), [paths.manifest.route, paths.room.route,
          paths.region.route, ...(paths.approach ? [paths.approach.route] : [])]);
      }
      state.requests = requestLog.slice(startLog);
      assert.deepEqual(errors, []);
      results.actors[actor] = state;
    } finally {
      await page.close();
    }
  }
  const suffix = controlOnly ? "-controls" : actorIds.length === 1 ? "-" + actorIds[0] : "";
  const reportName = "results" + suffix + ".json";
  await writeFile(join(output, reportName), JSON.stringify(results, null, 2) + "\n");
  if (!controlOnly) {
    const inspect = viewer(results, reportName);
    await writeFile(join(output, "inspect" + suffix + ".html"), inspect);
    const sheet = viewer(results, reportName, true);
    route("/sheet", "text/html", Buffer.from(sheet), false);
    const review = await browser.newPage({ viewport: { width: 1440, height: 1400 }, deviceScaleFactor: 1 });
    await review.goto(url + "/sheet");
    await review.evaluate(async () => { await Promise.all(Array.from(document.images, image => image.decode())); });
    await review.screenshot({ path: join(output, "contact-sheet" + suffix + ".png"), fullPage: true });
  }
} finally {
  await browser?.close();
  await new Promise(ready => server.close(ready));
}
