import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../../..");
const out = join(root, ".openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station/preview");
const url = process.argv[2] ?? JSON.parse(await readFile(join(out, "server-test.json"), "utf8")).url;
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
const deps = process.env.OPENCLINXR_STUDY_DEPENDENCIES ??
  (existsSync(join(root, "node_modules/.pnpm")) ? join(root, "node_modules") : resolve(root, "../../../node_modules"));
const require = createRequire(join(deps, "humanoid-lod-xr-smoke.cjs"));
const { chromium } = require("playwright");
const pnpm = join(deps, ".pnpm");
const modules = await readdir(pnpm);
const { build } = require(join(pnpm, modules.find(name => name.startsWith("esbuild@")), "node_modules/esbuild"));
const iwer = join(pnpm, modules.find(name => name.startsWith("iwer@")), "node_modules/iwer/build/iwer.module.js");
const init = (await build({ stdin: { resolveDir: here, contents:
  `import { XRDevice, metaQuest3 } from ${JSON.stringify(iwer)};
  const device = new XRDevice(metaQuest3);
  device.position.set(.22, 1.74, .15);
  device.installRuntime({ forceInstall: true });
  globalThis.previewHeadset = device;
  const request = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (mode, options) => {
    const session = await request(mode, options);
    globalThis.previewHeadsetSessionMode = mode;
    return session;
  };` }, bundle: true, write: false, platform: "browser" })).outputFiles[0].text;
const browser = await chromium.launch({ headless: true, args: ["--use-gl=angle", "--use-angle=metal"] });
try {
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 } });
  const errors = [];
  const network = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/\.(?:glb|bin|json)$/.test(path)) network.push(path);
  });
  await page.addInitScript({ content: init });
  await page.goto(url);
  const state = () => page.evaluate(() => window.previewReceipt());
  async function waitFor(band, tier, face, immersive = true) {
    await page.waitForFunction(({ band, tier, face, immersive }) => {
      const info = window.previewReceipt?.();
      return info?.immersive === immersive && (!immersive || info.xrSpawned && info.xrBand === band && Boolean(info.xrPose)) &&
        info.active === tier && info.face === face && info.triangles > 0 && !info.status.startsWith("Loading") && !info.shaderError;
    }, { band, tier, face, immersive }, { timeout: 30_000 });
    return state();
  }
  await waitFor("room", "room", false, false);
  await page.getByRole("button", { name: "ENTER VR", exact: true }).click();
  const spawn = await waitFor("room", "room", false);
  assert.ok(Math.abs(spawn.xrPose.horizontal - 3.048) < .02);
  assert.ok(Math.abs(spawn.xrPose.eye[1] - 1.74) < .02);
  assert.deepEqual(network, ["/w2/manifest.json", "/w2/tiers/room.glb"]);
  const move = z => page.evaluate(z => window.previewHeadset.position.set(.22, 1.74, .15 + z), z);
  await move(-2);
  const approach = await waitFor("approach", "approach", false);
  assert.ok(Math.abs(approach.xrPose.horizontal - 1.048) < .025);
  await move(-2.67);
  const face = await waitFor("face", "room", true);
  assert.ok(Math.abs(face.xrPose.horizontal - .378) < .025);
  assert.ok(face.xrPose.heightDifference > .20, "Standing-height gap must not block face upgrade");
  await move(-2.48);
  await page.waitForFunction(() => window.previewReceipt().xrPose.horizontal > .55);
  assert.equal((await state()).xrBand, "face");
  const faceHeld = await state();
  await move(-2.26);
  const faceRetreat = await waitFor("approach", "approach", false);
  await move(-1.85);
  await page.waitForFunction(() => window.previewReceipt().xrPose.horizontal > 1.18);
  assert.equal((await state()).xrBand, "approach");
  const approachHeld = await state();
  await move(-1.5);
  const roomRetreat = await waitFor("room", "room", false);
  assert.deepEqual(network, ["/w2/manifest.json", "/w2/tiers/room.glb", "/w2/tiers/approach.glb", "/w2/regions/face.bin"]);
  const axis = (hand, coordinate, value) => page.evaluate(({ hand, coordinate, value }) =>
    window.previewHeadset.controllers[hand].updateAxis("thumbstick", coordinate + "-axis", value), { hand, coordinate, value });
  const button = (name, value) => page.evaluate(({ name, value }) =>
    window.previewHeadset.controllers.right.updateButtonValue(name, value), { name, value });
  async function travel(coordinate, value, dimension, sign) {
    const origin = (await state()).xrPose.eye[dimension];
    await axis("left", coordinate, value);
    await page.waitForFunction(({ origin, dimension, sign }) =>
      (window.previewReceipt().xrPose.eye[dimension] - origin) * sign > .085, { origin, dimension, sign });
    await axis("left", coordinate, 0);
    return state();
  }
  const forward = await travel("y", -.8, 2, -1);
  const backward = await travel("y", .8, 2, 1);
  const strafe = await travel("x", .8, 0, 1);
  const beforeSnap = await state();
  await axis("right", "x", .9);
  await page.waitForFunction(() => window.previewReceipt().controls.rightTurns === 1);
  await page.waitForTimeout(280);
  const rightSnap = await state();
  assert.equal(rightSnap.controls.rightTurns, 1);
  assert.ok(Math.hypot(...rightSnap.xrPose.eye.map((value, axis) => value - beforeSnap.xrPose.eye[axis])) < .015);
  await axis("right", "x", 0);
  await page.waitForTimeout(75);
  await axis("right", "x", -.9);
  await page.waitForFunction(() => window.previewReceipt().controls.leftTurns === 1);
  await axis("right", "x", 0);
  const leftSnap = await state();
  assert.equal(leftSnap.controls.exitVisible, true);
  const pinnedSession = await page.evaluate(() => window.previewHeadsetSessionMode);
  assert.equal(pinnedSession, "immersive-vr");

  await button("b-button", 1);
  const bExit = await waitFor("room", "room", false, false);
  assert.equal(bExit.controls.lastExit, "b-button");
  assert.equal(bExit.controls.exitVisible, false);
  await button("b-button", 0);
  assert.equal(await page.getByRole("button", { name: "10 ft", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "ENTER VR", exact: true }).click();
  const reentry = await waitFor("room", "room", false);
  assert.ok(Math.abs(reentry.xrPose.horizontal - 3.048) < .02);
  assert.equal(reentry.controls.exitVisible, true);

  await page.evaluate(() => {
    const device = window.previewHeadset;
    const target = window.previewReceipt().controls.exitTargetLocal;
    const right = device.controllers.right;
    right.position.set(device.position.x + .22, device.position.y - .28, device.position.z - .14);
    const d = target.map((value, axis) => value - [right.position.x, right.position.y, right.position.z][axis]);
    const length = Math.hypot(...d);
    const x = d[1] / length, y = -d[0] / length, w = 1 - d[2] / length;
    const q = Math.hypot(x, y, w);
    right.quaternion.set(x / q, y / q, 0, w / q);
  });
  await page.waitForFunction(() => window.previewReceipt().controls.exitHovered);
  await button("trigger", 1);
  await page.waitForTimeout(100);
  await button("trigger", 0);
  const rayExit = await waitFor("room", "room", false, false);
  assert.equal(rayExit.controls.lastExit, "ray");
  assert.equal(rayExit.controls.exitVisible, false);
  assert.deepEqual(network, ["/w2/manifest.json", "/w2/tiers/room.glb", "/w2/tiers/approach.glb", "/w2/regions/face.bin"]);
  assert.deepEqual(errors, []);
  const receipt = { url, browser: browser.version(), runtime: "IWER 2.3.0 Quest 3 emulation", pinnedSession,
    spawn, approach, face, faceHeld, faceRetreat, approachHeld, roomRetreat, locomotion: { forward, backward, strafe, rightSnap, leftSnap },
    exits: { bExit, reentry, rayExit }, network, errors,
    scope: "Emulated headset pose and controller input. Physical headset rendering and comfort are unverified." };
  await writeFile(join(out, "xr-smoke.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify({ url, network, thresholds: spawn.walkingThresholds,
    bands: [spawn, approach, face, faceHeld, faceRetreat, approachHeld, roomRetreat, forward, backward, strafe]
      .map(item => [item.xrBand, item.xrPose.horizontal, item.xrPose.eye[1]]),
    exits: [bExit.controls.lastExit, rayExit.controls.lastExit] }));
} finally { await browser.close(); }
